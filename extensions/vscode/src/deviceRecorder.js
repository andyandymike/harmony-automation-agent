"use strict";

const { execFile, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { existsSync, statSync } = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { promisify } = require("node:util");

const execute = promisify(execFile);
const tapKinds = new Set(["click", "doubleClick", "longClick"]);
const motionKinds = new Set(["swipe", "drag", "fling"]);
const navigationKeys = new Map([["back", "Back"], ["home", "Home"]]);
const lock = "/data/local/tmp/.harmony-agent-recorder";

function recorderError(code, message) {
    return Object.assign(new Error(message), { code });
}

function hdcExecutable(explicit) {
    if (explicit || process.env.HARMONY_HDC) return explicit || process.env.HARMONY_HDC;
    const name = process.platform === "win32" ? "hdc.exe" : "hdc";
    const home = process.env.HDC_HOME;
    if (home && existsSync(home)) return statSync(home).isDirectory() ? path.join(home, name) : home;
    const sdk = process.env.HARMONY_COMMAND_LINE_TOOLS;
    if (sdk) {
        const candidate = path.join(sdk, "sdk", "default", "openharmony", "toolchains", name);
        if (existsSync(candidate)) return candidate;
    }
    return name;
}

function coordinate(value) {
    if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value))) return NaN;
    return Math.round(Number(value));
}

function numericCoordinate(value) {
    return Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
}

function validateGesture(input, bounds) {
    const { kind, velocity, fingers, text } = input || {};
    if (navigationKeys.has(kind)) return;
    if (kind === "typeText") {
        if (typeof text === "string" && text.length > 0 && Buffer.byteLength(text) <= 4096 && !/[\0\r\n]/.test(text)) return;
        throw recorderError("INVALID_DEVICE_TEXT", "Enter one line of text up to 4096 UTF-8 bytes.");
    }
    const tap = tapKinds.has(kind);
    const motion = motionKinds.has(kind) || kind === "recents";
    if (!tap && !motion && kind !== "pinch") {
        throw recorderError("UNSUPPORTED_GESTURE", "This recorded gesture cannot be replayed.");
    }
    const point = (x, y) => numericCoordinate(x) && numericCoordinate(y) &&
        (!bounds || (x < bounds.width && y < bounds.height));
    const path = finger => point(finger?.x, finger?.y) && point(finger.toX, finger.toY);
    const validPoints = tap ? point(input.x, input.y) : motion ? path(input) :
        Array.isArray(fingers) && fingers.length === 2 && path(fingers[0]) && path(fingers[1]) &&
        (fingers[0].x !== fingers[1].x || fingers[0].y !== fingers[1].y);
    if (!validPoints || (velocity !== undefined &&
        (!Number.isInteger(velocity) || velocity < 200 || velocity > 40000))) {
        throw recorderError("INVALID_GESTURE", "The recorded gesture contains invalid coordinates or velocity.");
    }
}

function validateRecording(plan, {invalid="Invalid coordinate recording.",unsupported="This recorded gesture cannot be replayed."}={}) {
    if (plan.version !== 1 || !Array.isArray(plan.steps) || !plan.steps.length ||
        plan.preconditions?.length || plan.goals?.length) throw new Error(invalid);
    for (const step of plan.steps) {
        if (step?.ruleGroup) continue;
        if (step?.command !== "deviceGesture" || !step.input) throw new Error(invalid);
        if (step.input.kind === "unsupported") throw new Error(unsupported);
        validateGesture(step.input);
        if (step.delayMs !== undefined && (!Number.isSafeInteger(step.delayMs) ||
            step.delayMs < 0 || step.delayMs > 2_147_483_647)) throw new Error(invalid);
    }
}

function unsupported(event) {
    const type = typeof event === "string" && /^[a-z][a-zA-Z0-9_-]{0,24}$/.test(event) ? event : "unrecognized";
    return { command: "deviceGesture", input: { kind: "unsupported", event: type }, label: type };
}

function fingerPath(finger) {
    return { x: coordinate(finger?.X_POSI), y: coordinate(finger?.Y_POSI),
        toX: coordinate(finger?.X2_POSI), toY: coordinate(finger?.Y2_POSI) };
}

const boundsEdges = ["left", "top", "right", "bottom"];

function recordedBounds(value) {
    if (typeof value === "string") {
        const rect = /^\s*\[(-?\d+),\s*(-?\d+)\]\[(-?\d+),\s*(-?\d+)\]\s*$/.exec(value);
        if (rect) return Object.fromEntries(boundsEdges.map((edge, index) => [edge, Number(rect[index + 1])]));
        try { value = JSON.parse(value); } catch { return; }
    }
    if (boundsEdges.every(edge => Number.isFinite(value?.[edge]))) {
        return Object.fromEntries(boundsEdges.map(edge => [edge, value[edge]]));
    }
}

function touchStartControl(row, finger) {
    const attributes = {id:finger.W1_ID, text:finger.W1_Text, type:finger.W1_Type, bundleName:row.BUNDLE};
    const control = Object.fromEntries(Object.entries(attributes).filter(([, value]) =>
        typeof value === "string" && value.trim()));
    if (!control.id && !control.text) return;
    if (finger.W1_BOUNDS != null && finger.W1_BOUNDS !== "") {
        control.bounds = recordedBounds(finger.W1_BOUNDS);
        if (!control.bounds) return;
    }
    return control;
}

function parseRecordLine(line, withControls = false) {
    if (!line.trim() || line.startsWith("windowBounds,")) return undefined;
    let row;
    try { row = JSON.parse(line); } catch { return unsupported("unrecognized"); }
    return parseRecord(row, withControls);
}

function parseRecord(row, withControls) {
    const kind = row?.OP_TYPE;
    if (kind === "back" && row.EVENT_TYPE === "pointer" && Number(row.fingerNumber) === 1) {
        return { command: "deviceGesture", input: { kind }, label: "" };
    }
    if (kind === "pinch" && row.EVENT_TYPE === "pointer" && Number(row.fingerNumber) === 2 &&
        Array.isArray(row.fingerList) && row.fingerList.length === 2) {
        const input = { kind, fingers: row.fingerList.map(fingerPath) };
        try { validateGesture(input); } catch { return unsupported(kind); }
        return { command: "deviceGesture", input };
    }
    if (row?.EVENT_TYPE !== "pointer" || (!tapKinds.has(kind) && !motionKinds.has(kind))) return unsupported(kind);
    if (Number(row.fingerNumber) !== 1 || row.fingerList?.length !== 1) return unsupported("multiTouch");
    const finger = row.fingerList[0];
    if (!finger || typeof finger !== "object") return unsupported(kind);
    const input = { kind, x: coordinate(finger.X_POSI), y: coordinate(finger.Y_POSI) };
    let label = input.x + ", " + input.y;
    if (motionKinds.has(kind)) {
        input.toX = coordinate(finger.X2_POSI);
        input.toY = coordinate(finger.Y2_POSI);
        // Recording stores distance per second in VELO (see PointerTracker).
        const velocity = Math.round(Number(finger.VELO || row.VELO));
        if (velocity >= 200 && velocity <= 40000) input.velocity = velocity;
        label += " → " + input.toX + ", " + input.toY;
    }
    try { validateGesture(input); } catch { return unsupported(kind); }
    const control = withControls && kind === "click" && touchStartControl(row, finger);
    return { command: "deviceGesture", input, label, ...(control && {control}) };
}

function shellArgument(value) {
    return "'" + value.replace(/'/g, "'\"'\"'") + "'";
}

function moveArgs({ x, y, toX, toY }) {
    return [x, y, toX, toY];
}

async function touchCommand(target, input) {
    let help = "";
    try { ({ stdout: help } = await deviceShell(target, "uinput -?")); } catch { /* Tool unavailable. */ }
    const touchHelp = /^-T\s+--touch\b([\s\S]*)/m.exec(help)?.[1] || "";
    if (input.kind === "recents" && /-k\s+keep time/i.test(touchHelp)) {
        return ["uinput", "-T", "-m", ...moveArgs(input), "-k", 650, 320].join(" ");
    }
    if (input.kind === "pinch" && /up to\s+(?:two|three|[23])[- ]fingers?\b/i.test(touchHelp)) {
        return ["uinput", "-T", "-m", ...input.fingers.flatMap(moveArgs), 350].join(" ");
    }
    throw recorderError("DEVICE_TOUCH_UNSUPPORTED", "This phone does not expose the required touch input command.");
}

function deviceShell({ device, hdcPath }, command) {
    return execute(hdcExecutable(hdcPath), ["-t", device, "shell", command],
        { encoding: "utf8", windowsHide: true, timeout: 12000 });
}

async function nativeGestureCommand(target, input) {
    if (input.kind === "pinch" || input.kind === "recents") return touchCommand(target, input);
    if (input.kind === "typeText") return "uitest uiInput text " + shellArgument(input.text);
    const key = navigationKeys.get(input.kind);
    if (key) return "uitest uiInput keyEvent " + key;
    const args = motionKinds.has(input.kind) ? moveArgs(input) : [input.x, input.y];
    if (input.velocity !== undefined && motionKinds.has(input.kind)) args.push(input.velocity);
    return ["uitest", "uiInput", input.kind, ...args].join(" ");
}

async function replayGesture(target, input) {
    validateGesture(input);
    if (!target.device) throw recorderError("DEVICE_REQUIRED", "Select a device.");
    const native = await nativeGestureCommand(target, input);
    if (target.isCurrent && !target.isCurrent()) throw recorderError("DEVICE_INPUT_STALE", "The device or screen changed.");
    const command = native + '; rc=$?; printf "\\nHA_RC=%s\\n" "$rc"';
    let reply;
    target.onDispatch?.();
    try {
        reply = await deviceShell(target, command);
    } catch (error) {
        // Node's native-process error includes its command line, which can contain user text.
        if (input.kind === "typeText") throw recorderError("GESTURE_REPLAY_FAILED", "UiTest did not acknowledge the text input.");
        throw error;
    }
    const { stdout, stderr } = reply;
    const receipt = /(?:^|\r?\n)HA_RC=(\d+)\s*$/.exec(stdout);
    const body = receipt ? stdout.slice(0, receipt.index) : stdout;
    const failure = /^\s*(?:\[fail\]|\[error\]|error:|hdc:\s*error|missing parameter\.|(?:invalid|illegal) (?:parameter|argument)\b|failed to\b|usage\s*:|error code\s*[:=]\s*-?0*[1-9]\d*\b)/im;
    if (!receipt || Number(receipt[1]) !== 0 || failure.test(body) || failure.test(stderr)) {
        throw recorderError("GESTURE_REPLAY_FAILED", "UiTest did not acknowledge the gesture.");
    }
}

// Keep the layout and touch together in the recorder stream. Launching another
// UiTest client for dumpLayout during uiRecord can block until the device timeout.
const maxLayoutBytes = 4 * 1024 * 1024;
const layoutPath = /^\/data\/local\/tmp\/layout_(\d{8,22})_([1-9]\d{0,8})\.json$/;
function recordReader(withControls, onStep) {
    let sequence = 0, batch, pending;
    return (line, layouts) => {
        if (line.startsWith("HA_LAYOUT ")) {
            // Only the following touch can claim this compact JSON payload.
            const end = line.indexOf(" ", 10);
            pending = layouts && end > 10 && end < 100 && Buffer.byteLength(line) - end - 1 <= maxLayoutBytes ?
                {file:line.slice(10, end), json:line.slice(end + 1)} : undefined;
            return;
        }
        if (!line.trim()) return;
        const candidate = pending;
        pending = undefined;
        if (line.startsWith("windowBounds,")) return;
        let row;
        try { row = JSON.parse(line); } catch { /* Preserve an unreadable event for review. */ }
        const {control, ...step} = parseRecord(row, withControls);
        const meta = {
            sequence: ++sequence,
            bundleName: typeof row?.BUNDLE === "string" ? row.BUNDLE : undefined,
            abilityName: typeof row?.ABILITY === "string" ? row.ABILITY : undefined,
            issue: layouts ? "recordingLayoutInvalid" : "recordingLayoutUnavailable",
        };
        // UiTest 7.0 spells the field FILEPAHT. A failed dump can leave the
        // previous value in the following event, even when the file is gone.
        const file = row?.FILEPAHT ?? row?.FILEPATH;
        const match = typeof file === "string" && layoutPath.exec(file);
        if (layouts && match && candidate?.file === file && Number(match[2]) === sequence &&
            (!batch || batch === match[1]) && (row.FILEPATH === undefined || row.FILEPATH === file)) {
            batch = match[1];
            try {
                const layout = JSON.parse(candidate.json);
                if (layout && typeof layout === "object" && Object.keys(layout).length) {
                    meta.layout = layout;
                    delete meta.issue;
                }
            } catch { /* A damaged file is not a missing touch. */ }
        }
        onStep(step, control, meta);
    };
}

// Only numeric paths from this session's own output are considered. Protect
// files already present before starting, and never follow a layout symlink.
// One row and at most one layout are piped at a time. No raw tree on host disk.
const layoutPattern = "/data/local/tmp/layout_[0-9]{8,22}_[1-9][0-9]{0,8}\\.json";
const layoutShell = `
if command -v paste >/dev/null && uitest help 2>&1 | grep -Eq '^[[:space:]]*-l[[:space:]]'; then
    printf '%s\\n' /data/local/tmp/layout_*.json > "$own/before" || exit 1
    layouts=-l
    echo HA_LAYOUTS
fi
owned() {
    [ -f "$1" ] && [ ! -L "$1" ] || return 1
    grep -Fxq "$1" "$own/before"
    [ "$?" -eq 1 ] || return 1
    batch=\${batch:-\${1%_*}}
    [ "$batch" = "\${1%_*}" ]
}
send_rows() {
    while IFS= read -r row; do
        f=$(printf '%s\\n' "$row" | sed -En 's#^.*[,{]"FILEPA(HT|TH)":"(${layoutPattern})"[,}].*$#\\2#p')
        if [ -n "$f" ] && owned "$f"; then
            if [ -s "$f" ] && [ "$(wc -c < "$f")" -le ${maxLayoutBytes} ]; then
                printf 'HA_LAYOUT %s ' "$f"
                paste -sd ' ' "$f"
                # Even an empty or partial payload must not swallow the event.
                echo
            fi
            rm -f "$f" || echo HA_INCOMPLETE
        fi
        printf '%s\\n' "$row"
    done < "$own/rows"
}
clear_layouts() {
    [ -n "$layouts" ] && [ -f "$own/log" ] || return 0
    # An interrupted write may log the file before appending its CSV row.
    for f in $(sed -En 's#^Layout saved to *: *(${layoutPattern})$#\\1#p' "$own/log"); do
        if owned "$f"; then rm -f "$f" || echo HA_INCOMPLETE; fi
    done
}`;

// The foreground shell owns its child and the two known native output paths.
// It sends whole JSON rows, then restores any preexisting files before completion.
function recordingShell(token, withControls, withLayouts) {
    return `umask 077
lock=${lock}
own=$lock/${token}
primary=/data/local/tmp/record.csv
legacy=/data/local/tmp/layout/record.csv
mkdir "$lock" 2>/dev/null || { echo HA_BUSY; exit 1; }
mkdir "$own" || { rmdir "$lock"; exit 1; }
native=
saved=
layouts=
batch=
stop_native() {
    # Huawei user builds allow signaling this child with /bin/kill -KILL.
    # The shell builtin and kill -0 can return EPERM for a live UiTest process.
    if [ -n "$native" ]; then
        /bin/kill -KILL "$native" 2>/dev/null
        wait "$native" 2>/dev/null
        native=
    fi
}
cleanup() {
    stop_native
    ${withLayouts ? "if [ -n \"$layouts\" ]; then clear_layouts; fi" : ""}
    if [ -n "$saved" ]; then rm -f "$saved"; fi
    if [ -e "$own/primary" ]; then mv "$own/primary" "$primary" || return 1; fi
    if [ -e "$own/legacy" ]; then mv "$own/legacy" "$legacy" || return 1; fi
    rm -f "$own/log" "$own/stop" "$own/alive" "$own/before" "$own/rows"
    rmdir "$own" && rmdir "$lock"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM PIPE
# The process table is readable even when /proc/<pid>/cmdline is restricted.
if ps -A -o ARGS | grep -Eq '^([^ ]*/)?uitest uiRecord record( |$)'; then echo HA_BUSY; exit 1; fi
if [ -e "$primary" ]; then mv "$primary" "$own/primary" || exit 1; fi
if [ -e "$legacy" ]; then mv "$legacy" "$own/legacy" || exit 1; fi
${withLayouts ? layoutShell : ""}
uitest uiRecord record -W ${withControls ? "true" : "false"} ${withLayouts ? "$layouts " : ""}-c false > "$own/log" 2>&1 &
native=$!
sent=0
bytes=0
drain() {
    [ -f "$saved" ] || return 0
    # Check the file length before counting lines. A partial trailing row
    # must stay buffered until its newline arrives, including at shutdown.
    size=$(wc -c < "$saved") || return 1
    if [ "$size" -eq "$bytes" ]; then return 0; fi
    bytes=$size
    count=$(wc -l < "$saved") || return 1
    if [ "$count" -gt "$sent" ]; then
        if [ -n "$layouts" ]; then
            sed -n "$((sent+1)),$count"p "$saved" > "$own/rows" || return 1
            send_rows || return 1
        else
            sed -n "$((sent+1)),$count"p "$saved" || return 1
        fi
        sent=$count
    fi
}
ready=
missed=0
while [ -d "/proc/$native" ]; do
    if [ -z "$saved" ]; then
        if [ -f "$primary" ]; then saved=$primary; elif [ -f "$legacy" ]; then saved=$legacy; fi
    fi
    if [ -z "$ready" ] && [ -n "$saved" ] && grep -iq 'started recording successfully' "$own/log"; then
        ready=yes
        echo HA_READY
    fi
    if [ -n "$ready" ]; then drain || exit 1; fi
    if [ -e "$own/alive" ]; then rm -f "$own/alive"; missed=0; fi
    missed=$((missed+1))
    # A disconnected HDC client need not terminate the remote shell.
    if [ "$missed" -ge 300 ]; then exit 1; fi
    if [ -e "$own/stop" ]; then
        # Always cover a tap immediately before stop. When the native queue
        # is busy, consecutive rows can arrive ~1.9s apart. Keep reading for
        # 2.2s after each write and never cut off an unfinished row silently.
        # Use elapsed time, not a poll count: shell tools can be slow. Some
        # builds deny /proc/uptime or lack millisecond date formatting. Fall
        # back to the sleep duration for a missing, stalled or jumping clock.
        clock() {
            ms=$(date +%s%3N 2>/dev/null)
            case "$ms" in ''|*[!0-9]*) ms=0;; esac
        }
        elapsed=0
        quiet=0
        clock
        while [ "$elapsed" -lt 8000 ]; do
            sleep 0.25 || exit 1
            last=$ms
            clock
            delta=$((ms-last))
            if [ "$delta" -lt 250 ] || [ "$delta" -gt 1000 ]; then delta=250; fi
            elapsed=$((elapsed+delta))
            was=$bytes
            drain || exit 1
            if [ "$was" != "$bytes" ]; then quiet=$((elapsed+2200)); fi
            if [ "$elapsed" -ge 2500 ] && [ "$elapsed" -ge "$quiet" ] &&
                { [ "$bytes" -eq 0 ] || [ "$(tail -c 1 "$saved" | wc -l)" -gt 0 ]; }; then break; fi
        done
        was=$bytes
        stop_native
        drain || exit 1
        if [ "$elapsed" -ge 8000 ] || [ "$was" != "$bytes" ]; then echo HA_INCOMPLETE; fi
        trap - EXIT
        cleanup || exit 1
        echo HA_DONE
        exit 0
    fi
    sleep 0.1
done
drain
echo HA_EXITED
exit 1`.replace(/^\s*#.*$/gm, "").replace(/^ +/gm, "").replace(/\n+/g, "\n");
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

async function startRecorder({ device, hdcPath, withControls = false, withLayouts = false, onStep, onError }) {
    if (!device) throw recorderError("DEVICE_REQUIRED", "Select a device.");
    const executable = hdcExecutable(hdcPath);
    const token = randomUUID();
    const own = lock + "/" + token;
    const shell = command => ["-t", device, "shell", command];
    const child = spawn(executable, shell(recordingShell(token, withControls, withLayouts)),
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const started = deferred();
    const closed = deferred();
    let ready = false;
    let done = false;
    let layouts = false;
    let incomplete = false;
    let failure;
    let stopping;
    let heartbeat;
    const signal = name => execute(executable, shell("[ -d " + own + " ] && : > " + own + "/" + name),
        { windowsHide: true, timeout: 5000 });
    const unavailable = () => recorderError("DEVICE_RECORDING_UNAVAILABLE", "The device recorder could not start or was disconnected.");
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const consume = recordReader(withControls, onStep);
    lines.on("line", line => {
        if (line === "HA_READY") {
            ready = true;
            started.resolve();
        } else if (line === "HA_LAYOUTS" && withLayouts && !ready) {
            layouts = true;
        } else if (line === "HA_INCOMPLETE") {
            incomplete = true;
        } else if (line === "HA_BUSY") {
            failure = recorderError("DEVICE_RECORDER_BUSY", "Another recording already owns the device recorder.");
        } else if (line === "HA_DONE") {
            done = true;
        } else if (ready && line !== "HA_EXITED") {
            consume(line, layouts);
        }
    });
    child.on("error", error => { failure = error.code === "ENOENT" ?
        recorderError("HDC_NOT_FOUND", "The HDC executable was not found.") : unavailable(); });
    child.once("close", () => {
        clearInterval(heartbeat);
        failure ||= done ? undefined : unavailable();
        started.resolve(failure);
        closed.resolve(failure);
        if (ready && failure && !stopping) onError?.(failure);
    });
    function stop() {
        if (stopping) return stopping;
        stopping = (async () => {
            clearInterval(heartbeat);
            if (child.exitCode === null && child.signalCode === null) {
                await signal("stop").catch(() => {});
            }
            const timer = setTimeout(() => child.kill(), 15000);
            try {
                const error = await closed.promise;
                if (error) throw error;
                if (incomplete) return {incomplete:true};
            } finally {
                clearTimeout(timer);
            }
        })();
        return stopping;
    }
    const startupTimer = setTimeout(() => started.resolve(unavailable()), 12000);
    const startError = await started.promise;
    clearTimeout(startupTimer);
    if (startError) {
        await stop().catch(() => {});
        throw startError;
    }
    if (failure) throw failure;
    heartbeat = setInterval(() => { void signal("alive").catch(() => {}); }, 10000);
    heartbeat.unref();
    return { stop, dispose: stop, layouts };
}

module.exports = { startRecorder, validateGesture, validateRecording, replayGesture, parseRecordLine, hdcExecutable };

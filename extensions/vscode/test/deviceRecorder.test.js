"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { parseRecordLine, validateGesture, replayGesture } = require("../src/deviceRecorder");

const finger = { X_POSI: "310", Y_POSI: "642", X2_POSI: "255", Y2_POSI: "364", VELO: "721.12" };
function pointer(kind, extra = {}) {
    return JSON.stringify({ EVENT_TYPE: "pointer", OP_TYPE: kind, fingerNumber: "1", fingerList: [finger], ...extra });
}

test("UiTest records become replayable device gestures with coordinate-only labels", () => {
    const step = parseRecordLine(pointer("click", { BUNDLE: "sample.private",
        fingerList: [{ ...finger, W1_Text: "private field value" }] }));
    assert.deepEqual(step, { command: "deviceGesture", input: { kind: "click", x: 310, y: 642 }, label: "310, 642" });
    for (const kind of ["swipe", "fling", "drag"]) {
        assert.deepEqual(parseRecordLine(pointer(kind)).input,
            { kind, x: 310, y: 642, toX: 255, toY: 364, velocity: 721 });
    }
    assert.deepEqual(parseRecordLine(pointer("back")).input, { kind: "back" });
    for (const kind of ["doubleClick", "longClick"]) assert.equal(parseRecordLine(pointer(kind)).input.kind, kind);
    const other = { ...finger, X_POSI: "430", X2_POSI: "475" };
    const pinch = parseRecordLine(pointer("pinch", { fingerNumber: "2", fingerList: [finger, other] }));
    assert.deepEqual(pinch.input, { kind: "pinch", fingers: [
        { x: 310, y: 642, toX: 255, toY: 364 }, { x: 430, y: 642, toX: 475, toY: 364 },
    ] });
});

test("opt-in control recording sends only touch-down attributes alongside the gesture", async t => {
    const { adapter, child, calls } = fakeHdc(t);
    const records = [];
    const started = adapter.startRecorder({ device: "phone", hdcPath: "mock", withControls: true,
        onStep: (step, control) => records.push([step, control]) });
    const bounds = {left:300, top:620, right:360, bottom:680};
    const tap = pointer("click", { BUNDLE: "test.phone", fingerList: [{...finger,
        W1_ID: "open", W1_Text: "Open", W1_Type: "Button", W1_BOUNDS: JSON.stringify(bounds),
        W2_ID: "after-navigation", W2_Text: "Other page", W1_HIER: "ROOT,0,1",
    }] });
    const withoutControl = pointer("click", {fingerList:[{...finger,W1_Type:"Image"}]});
    child.stdout.write("HA_READY\n" + tap + "\n" + withoutControl + "\n");
    const handle = await started;
    await handle.stop();

    assert.match(calls[0][3], /uiRecord record -W true -c false/);
    assert.deepEqual(records, [
        [parseRecordLine(tap), {id:"open",text:"Open",type:"Button",bundleName:"test.phone",bounds}],
        [parseRecordLine(withoutControl), undefined],
        [parseRecordLine(pointer("longClick")), undefined],
    ]);
    const malformed = pointer("click", {fingerList:[{...finger,W1_ID:"open",W1_BOUNDS:"?"}]});
    assert.deepEqual(parseRecordLine(malformed,true),parseRecordLine(malformed));
});

test("unsupported or unreadable rows stay visible and never retain raw keys or execute", async () => {
    assert.equal(parseRecordLine("windowBounds,0,0,320,640"), undefined);
    for (const line of [pointer("pinch"), pointer("click", { fingerNumber: "2" }),
        JSON.stringify({ OP_TYPE: "key", KeyCode1: "secret" }), "malformed", "null",
        pointer("drag", { fingerList: [{ ...finger, X2_POSI: "" }] })]) {
        const step = parseRecordLine(line);
        assert.equal(step.input.kind, "unsupported");
        assert.doesNotMatch(JSON.stringify(step), /secret/);
        assert.throws(() => validateGesture(step.input), {code: "UNSUPPORTED_GESTURE"});
    }
    await assert.rejects(replayGesture({ device: "mock", hdcPath: "unused" },
        { kind: "click", x: "12; echo unwanted", y: 2 }), { code: "INVALID_GESTURE" });
    assert.throws(() => validateGesture({ kind: "swipe", x: 1, y: 2, toX: 3, toY: -1 }), {code: "INVALID_GESTURE"});
});

function fakeHdc(t, replayResponse) {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => { throw Error("Unexpected kill"); };
    const calls = [];
    const finish = () => {
        child.stdout.end();
        child.exitCode = 0;
        child.emit("close", 0);
    };
    t.mock.method(childProcess, "spawn", (_exe, args) => { calls.push(args); return child; });
    const originalExecFile = childProcess.execFile;
    childProcess.execFile = (_exe, args, _options, complete) => {
        calls.push(args);
        if (replayResponse) return complete(null, typeof replayResponse === "function" ? replayResponse(args[3]) : replayResponse);
        child.stdout.write(pointer("longClick") + "\nHA_DONE\n");
        complete(null, "", "");
        finish();
    };
    t.after(() => { childProcess.execFile = originalExecFile; });
    // The adapter captures the child_process functions when the extension activates.
    const moduleId = require.resolve("../src/deviceRecorder");
    delete require.cache[moduleId];
    const adapter = require(moduleId);
    t.after(() => { delete require.cache[moduleId]; });
    return { adapter, child, calls, finish };
}

test("replay reads the final remote receipt even when UiTest prints without a trailing newline", async t => {
    const reply = { stdout: "gesture sent (error count: 0, invalid: 0)\r\nHA_RC=0\r\n", stderr: "error code: 0" };
    const { adapter, calls } = fakeHdc(t, reply);
    const replay = () => adapter.replayGesture({ device: "mock", hdcPath: "stub" }, { kind: "click", x: 8, y: 6 });
    await replay();
    assert.equal(calls[0][3], 'uitest uiInput click 8 6; rc=$?; printf "\\nHA_RC=%s\\n" "$rc"');
    for (const [stdout, stderr] of [
        ["HA_RC=3\n", ""], ["gesture sent", ""], ["HA_RC=0\ntrailing output", ""],
        ["Missing parameter.\nHA_RC=0\n", ""], ["Illegal argument: gesture\nHA_RC=0\n", ""],
        ["error code: 9\nHA_RC=0\n", ""], ["HA_RC=0\n", "[Fail] transport closed"],
    ]) {
        Object.assign(reply, { stdout, stderr });
        await assert.rejects(replay(), { code: "GESTURE_REPLAY_FAILED" });
    }
});

test("new phone actions use their native commands and old touch drivers cannot run a partial pinch", async t => {
    let touchHelp = "-T  --touch\n -m <x1> <y1> <x2> <y2> [-k keep time]\n Supports up to three finger movement";
    const { adapter, calls } = fakeHdc(t, command => ({
        stdout: command === "uinput -?" ? touchHelp : "HA_RC=0\n", stderr: "",
    }));
    const dispatchOffsets=[];
    const target = { device: "mock", hdcPath: "stub",onDispatch:()=>dispatchOffsets.push(calls.length) };
    const pinch = { kind: "pinch", fingers: [
        { x: 10, y: 14, toX: 4, toY: 14 }, { x: 20, y: 14, toX: 26, toY: 14 },
    ] };
    await adapter.replayGesture(target, { kind: "home" });
    await adapter.replayGesture(target, { kind: "recents", x: 30, y: 98, toX: 30, toY: 60 });
    await adapter.replayGesture(target, pinch);
    await adapter.replayGesture(target, { kind: "typeText", text: "中文 'quoted' $(literal)" });
    assert.deepEqual(calls.map(args => args[3].split("; rc=")[0]), [
        "uitest uiInput keyEvent Home",
        "uinput -?", "uinput -T -m 30 98 30 60 -k 650 320",
        "uinput -?", "uinput -T -m 10 14 4 14 20 14 26 14 350",
        "uitest uiInput text '中文 '\"'\"'quoted'\"'\"' $(literal)'",
    ]);
    await assert.rejects(adapter.replayGesture({ ...target, isCurrent: () => false }, pinch), { code: "DEVICE_INPUT_STALE" });
    assert.equal(calls.at(-1)[3], "uinput -?");
    touchHelp = "-T  --touch\n -m <x1> <y1> <x2> <y2>";
    await assert.rejects(adapter.replayGesture(target, pinch), { code: "DEVICE_TOUCH_UNSUPPORTED" });
    assert.equal(calls.at(-1)[3], "uinput -?");
    // Only native input commands count as dispatches. A capability query never does.
    assert.deepEqual(dispatchOffsets,[0,2,4,5]);
});

test("start waits for native readiness and stop drains the final step once across dispose", async t => {
    const { adapter, child, calls } = fakeHdc(t);
    const steps = [];
    const unexpected = [];
    const starting = adapter.startRecorder({ device: "target only", hdcPath: "mock",
        onStep: step => steps.push(step), onError: error => unexpected.push(error) });
    child.stdout.write("HA_READY\r\n" + pointer("click") + "\r\n");
    const handle = await starting;
    assert.equal(steps[0].input.kind, "click");
    await Promise.all([handle.stop(), handle.dispose()]);
    assert.deepEqual(steps.map(step => step.input.kind), ["click", "longClick"]);
    assert.deepEqual(unexpected, []);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].slice(0, 3), ["-t", "target only", "shell"]);
    assert.match(calls[0][3], /uiRecord record -W false -c false/);
    assert.match(calls[1][3], /\/[a-f0-9-]{36}\/stop/);
});

test("a busy native recorder fails before readiness without a foreign stop", async t => {
    const { adapter, child, calls, finish } = fakeHdc(t);
    const starting = adapter.startRecorder({ device: "mock", hdcPath: "stub", onStep: assert.fail });
    child.stdout.write("HA_BUSY\n");
    finish();
    await assert.rejects(starting, { code: "DEVICE_RECORDER_BUSY" });
    assert.equal(calls.length, 1);
});

function captureRows(t, layouts = true) {
    const {adapter, child, calls} = fakeHdc(t);
    const rows = [];
    const started = adapter.startRecorder({device:"phone",hdcPath:"mock",withControls:true,withLayouts:true,
        onStep:(step,control,meta)=>rows.push({step,control,meta})});
    const write = line=>child.stdout.write(line+"\r\n");
    if (layouts) write("HA_LAYOUTS");
    write("HA_READY");
    write("windowBounds,0,0,1128,2444");
    return {rows,write,started,calls};
}

const filename = (n, stamp = "1798252277931456")=>"/data/local/tmp/layout_"+stamp+"_"+n+".json";
const clickWithPath = file=>pointer("click",{BUNDLE:"sample.app",ABILITY:"EntryAbility",FILEPAHT:file});
const packet = (file,json)=>"HA_LAYOUT "+file+" "+json;

test("the per-action layout is paired and never serialized in the gesture",async t=>{
    const {rows,write,started,calls}=captureRows(t);
    const tree={attributes:{type:"Text",text:"sensitive 确认"},children:[]};
    const handle=await started;
    assert.equal(handle.layouts,true);
    assert.match(calls[0][3],/uitest help/);
    assert.doesNotMatch(calls[0][3],/dumpLayout/);
    assert.match(calls[0][3],/uiRecord record -W true \$layouts -c false/);
    write(packet(filename(1),JSON.stringify(tree)));
    write("");
    write(clickWithPath(filename(1)));
    write(packet(filename(2),JSON.stringify([tree])));
    write(pointer("back",{FILEPATH:filename(2)}));
    write("HA_INCOMPLETE");
    assert.deepEqual(await handle.stop(),{incomplete:true});
    assert.equal(rows.length,3); // includes fakeHdc's queued final touch
    assert.deepEqual(rows[0].meta,{sequence:1,bundleName:"sample.app",abilityName:"EntryAbility",layout:tree});
    assert.deepEqual(rows[1].meta.layout,[tree]);
    assert.equal(rows[2].meta.issue,"recordingLayoutInvalid");
    assert.deepEqual(rows.map(r=>r.meta.sequence),[1,2,3]);
    assert.doesNotMatch(JSON.stringify(rows.map(r=>r.step)),/sensitive|FILEPAHT|layout_|sample\.app/);
    assert.equal(calls.length,2);
});

test("unsupported layout capture falls back without trusting row paths",async t=>{
    const {rows,write,started}=captureRows(t,false);
    const handle=await started;
    assert.equal(handle.layouts,false);
    write(packet(filename(1),'{"private":1}'));
    write(clickWithPath(filename(1)));
    write(pointer("click",{fingerList:[null]}));
    write("not-json");
    await handle.stop();
    assert.deepEqual(rows.map(r=>r.step.input.kind),["click","unsupported","unsupported","longClick"]);
    assert(rows.every(r=>!r.meta.layout && r.meta.issue==="recordingLayoutUnavailable"));
});

test("bad layout files cannot shift, cross sessions, or replace a pending gesture",async t=>{
    const {rows,write,started}=captureRows(t);
    const handle=await started;
    const json='{"attributes":{"type":"Column"}}';
    const send=(file,data=json,at=file)=>{write(packet(file,data));write(clickWithPath(at));};
    send(filename(1));
    send(filename(1)); // repeated path after a failed dump
    send(filename(3,"1798252277931457")); // different recording
    send(filename(4),"not-json");
    send(filename(5),json,filename(6)); // row refers to another file
    send(filename(7)); // skipped number
    send("/data/local/tmp/../layout_1798252277931456_7.json");
    send(filename(8),"null");
    send(filename(9),'{"value":"'+"x".repeat(4*1024*1024)+'"}');
    write(clickWithPath(filename(10))); // no data for this one
    send(filename(11));
    await handle.stop();
    assert.equal(rows.length,12);
    assert.deepEqual(rows.filter(r=>r.meta.layout).map(r=>r.meta.sequence),[1,11]);
    assert(rows.slice(1,10).every(r=>r.meta.issue==="recordingLayoutInvalid"));
    assert.deepEqual(rows.map(r=>r.meta.sequence),Array.from({length:12},(_,i)=>i+1));
});

async function runRecorderShell(t,events,{interval=250,clock='echo "$((1798252000000+time))"'}={}) {
    const fs=require("node:fs"), path=require("node:path"), os=require("node:os");
    let sh="/bin/sh";
    if(process.platform==="win32") {
        const git=childProcess.spawnSync("git",["--exec-path"],{windowsHide:true,encoding:"utf8"});
        if(git.status!==0) return t.skip("No Git shell");
        sh=path.resolve(git.stdout.trim(),"../../../bin/sh.exe");
    }
    if(!fs.existsSync(sh)) return t.skip("No POSIX shell");
    const {calls,started}=captureRows(t);
    await (await started).stop();
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"ha-recorder-shell-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    // Exercise the deployed script in an isolated directory. Simulate the
    // platform and a faster clock. No device, real signals or HDC.
    assert(Buffer.byteLength(calls[0][3])<4000,"leave room for the HDC command prefix");
    const shell=calls[0][3].replaceAll("/data/local/tmp","phone")
        .replace('/bin/kill -KILL "$native"','echo "$time" > stopped-at')
        .replace('native=$!','native=$!\nwait "$native"\n')
        .replace('while [ -d "/proc/$native" ]; do','while true; do');
    assert.doesNotMatch(shell,/\/data\/local|\/bin\/kill|\/proc\//);
    const setup=String.raw`
mkdir -p phone/layout
echo original > phone/record.csv
echo legacy > phone/layout/record.csv
echo foreign > phone/layout_12345678_1.json
ps() { :; }
uitest() {
    if [ "$1" = help ]; then echo '   -l  save layout'; return; fi
    echo "windowBounds," > "$primary"
    echo "started recording successfully"
    : > "$own/stop"
}
time=0
date() { ${clock}; }
sleep() {
    [ "$1" = 0.25 ] || exit 2
    time=$((time+${interval}))
    [ "$time" -le 12000 ] || exit 3
    case "$time" in
        ${events}
    esac
}
`;
    const result=childProcess.spawnSync(sh,["-s"],{cwd:dir,input:setup+shell+"\n",
        windowsHide:true,encoding:"utf8",timeout:30000});
    assert.equal(result.status,0,result.stderr||result.error?.message);
    const phone=path.join(dir,"phone");
    assert.deepEqual(fs.readdirSync(phone).sort(),["layout","layout_12345678_1.json","record.csv"]);
    assert.equal(fs.readFileSync(path.join(phone,"record.csv"),"utf8").trim(),"original");
    assert.equal(fs.readFileSync(path.join(phone,"layout/record.csv"),"utf8").trim(),"legacy");
    assert.equal(fs.readFileSync(path.join(phone,"layout_12345678_1.json"),"utf8").trim(),"foreign");
    const stopped=Number(fs.readFileSync(path.join(dir,"stopped-at"),"utf8"));
    return {lines:result.stdout.trim().split(/\r?\n/).filter(Boolean),stopped};
}

test("the recorder shell drains a late burst, restores old files and never transfers a foreign layout",async t=>{
    const result=await runRecorderShell(t,String.raw`
        1000)
            echo '{"FILEPAHT":"phone/layout_12345678_1.json"}' >> "$primary"
            ;;
        3000)
            printf '{"FILEPAHT":' >> "$primary"
            ;;
        6000)
            echo '{"attributes":{"text":"hello"}}' > phone/layout_12345678_2.json
            echo '"phone/layout_12345678_2.json"}' >> "$primary"
            ;;
        7000)
            echo '{"FILEPATH":"phone/layout_12345678_3.json"}' >> "$primary"
            printf '{"attributes":\n{"text":"third"}}' > phone/layout_12345678_3.json
            : > phone/layout_12345678_5.json
            echo '{"FILEPAHT":"phone/layout_12345678_5.json"}' >> "$primary"
            echo '{"attributes":{"text":"orphan"}}' > phone/layout_12345678_4.json
            echo "Layout saved to :phone/layout_12345678_4.json" >> "$own/log"
            ;;
    `,{interval:1000});
    if (!result) return;
    assert.equal(result.stopped,8000);
    assert.deepEqual(result.lines,[
        "HA_LAYOUTS","HA_READY","windowBounds,",'{"FILEPAHT":"phone/layout_12345678_1.json"}',
        'HA_LAYOUT phone/layout_12345678_2.json {"attributes":{"text":"hello"}}',
        '{"FILEPAHT":"phone/layout_12345678_2.json"}',
        'HA_LAYOUT phone/layout_12345678_3.json {"attributes": {"text":"third"}}',
        '{"FILEPATH":"phone/layout_12345678_3.json"}','{"FILEPAHT":"phone/layout_12345678_5.json"}',
        "HA_INCOMPLETE","HA_DONE"]);
});

test("idle stop always covers 2.5 seconds even when polling takes extra time",async t=>{
    const result=await runRecorderShell(t,"",{interval:660});
    if (!result) return;
    assert.equal(result.stopped,2640);
    assert.deepEqual(result.lines,["HA_LAYOUTS","HA_READY","windowBounds,","HA_DONE"]);
});

test("a second queued touch can arrive two seconds after the first without restarting the full stop window",async t=>{
    const result=await runRecorderShell(t,`
        1750) echo first >> "$primary";;
        3750) echo second >> "$primary";;
    `);
    if (!result) return;
    assert.equal(result.stopped,6000);
    assert.deepEqual(result.lines,["HA_LAYOUTS","HA_READY","windowBounds,","first","second","HA_DONE"]);
});

test("an unfinished row cannot end the drain early or turn into a gesture",async t=>{
    const result=await runRecorderShell(t,`800) printf 'unfinished' >> "$primary";;`,{interval:800});
    if (!result) return;
    assert.equal(result.stopped,8000);
    assert.deepEqual(result.lines,["HA_LAYOUTS","HA_READY","windowBounds,","HA_INCOMPLETE","HA_DONE"]);
});

test("a missing or jumping device clock cannot shorten the stop window",async t=>{
    const clock='case "$time" in 0|250) echo "%3N";; *) echo "$((time*100))";; esac';
    const result=await runRecorderShell(t,`2500) echo late >> "$primary";;`,{clock});
    if (!result) return;
    assert.equal(result.stopped,4750);
    assert.deepEqual(result.lines,["HA_LAYOUTS","HA_READY","windowBounds,","late","HA_DONE"]);
});

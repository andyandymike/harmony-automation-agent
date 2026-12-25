import { vscode } from "./bridge.js";
import { updateWorkspaceRail } from "./workspaceRail.js";
import { installLiveGestures } from "./liveGestures.js";
import { deviceConnection, preparingElements } from "./recordingWorkspace.js";
import { decisionView, recordedFrame, markTap } from "./recordingDecision.js";

const byId = id => document.getElementById(id);
const postLive = message => vscode.postMessage({ ...message, channel: "live" });
const screenCanvas = byId("screen");
const connection = byId("preview-connection");
const context = screenCanvas.getContext("2d", { alpha: false });
const navigation = ["back", "home", "recents"].map(byId);
const keyboard = byId("phone-keyboard");
const textForm = byId("phone-text-form");
const textField = byId("phone-text");
const sendText = byId("phone-text-send");
const modeButtons = {controls: byId("record-controls-mode"), coordinates: byId("record-coordinates-mode")};
const recordSource = byId("record-source");
let nextRecordingFormat = "controls";
let changingMode = false;
let state;
let frame;
let requestPending = false;
let sending;
let lastTap;

function canTouch() {
    return frame?.epoch === state?.epoch && state?.streaming && !state.disconnected && !state.error &&
        !state.picking && !preparingElements(state) && !state.uncertain && !state.decision && !state.busy && !sending && !changingMode &&
        (!state.draftLocation || (state.recording && state.draftLocation !== "phone"));
}

function buttonText(id, text) {
    byId(id).querySelector("span").textContent = text;
}

function setPreviewExpanded(expanded) {
    byId("live-preview").dataset.expanded = String(expanded);
    byId("preview-zoom").setAttribute("aria-expanded", String(expanded));
    buttonText("preview-zoom", expanded ? state.text.stationReducePreview : state.text.stationEnlargePreview);
}

function setKeyboardOpen(open, focus = false) {
    textForm.hidden = !open;
    keyboard.setAttribute("aria-expanded", String(open));
    if (focus) (open ? textField : keyboard).focus();
}

function updateKeyboard() {
    const editable = Boolean(canTouch());
    textField.readOnly = !editable;
    sendText.disabled = !editable || !textField.value;
}

const canOfferRecording = () => state?.tool==="recordings" && state.connected && !state.disconnected &&
    !state.error && !state.caseEditing && !state.draftLocation && !state.recording && !preparingElements(state);
const connectionAction = () => state.disconnected || state.error ? "reconnect" : "disconnect";

function updateEmpty(connectionState) {
    const {kind,title,detail} = connectionState;
    const t=state.text;
    const empty=byId("empty"), retry=byId("empty-retry"), settings=byId("empty-settings"), choose=byId("empty-choose");
    empty.hidden = Boolean(frame || state.picking);
    empty.dataset.offline = String(kind==="offline");
    byId("live-preview").dataset.stage = state.picking ? "snapshot" : kind;
    if (empty.hidden) return;
    if (byId("empty-title").textContent!==title) byId("empty-title").textContent = title;
    if (byId("empty-detail").textContent!==detail) byId("empty-detail").textContent = detail;
    retry.hidden = !["setup","offline"].includes(kind);
    retry.textContent = t.stationRetry;
    retry.disabled = Boolean(state.busy || state.discovering);
    settings.hidden = kind!=="setup";
    settings.textContent = state.runtimeError ? t.selectProjectRuntime : t.detectEnvironment;
    settings.disabled = Boolean(state.busy || state.recording || state.captureActive || state.discovering);
    choose.hidden = kind!=="select";
    choose.textContent = t.stationPickDevice;
    choose.disabled = Boolean(state.busy || state.draftLocation || state.captureActive);
}

function status() {
    const t = state.text;
    const status = byId("status");
    const recordingHere = state.recording && state.draftLocation !== "phone";
    const recordingControls = recordingHere && state.draftFormat === "controls";
    const waiting = frame ? t.liveRefreshing : t.stationFirstFrame;
    const device = deviceConnection(state,t);
    const preparing = preparingElements(state);
    const loading = !state.picking && (device.kind==="checking" || device.kind==="connected" &&
        (preparing || state.streaming && frame?.epoch!==state.epoch));
    const label = state.review ? t.recordOffline : state.uncertain ? t.recordPaused :
        state.picking ? t.stationFrozenScreen : device.kind!=="connected" || preparing ? device.status :
        sending && state.recording && !state.decision ? t.recordPendingAction :
        frame?.epoch !== state.epoch ? waiting :
        state.recording && state.draftLocation === "phone" ? t.recordPhoneActive :
        !canTouch() && !sending ? t.liveViewOnly : t.liveOn;
    if (status.textContent!==label) status.textContent = label;
    status.dataset.loading = String(Boolean(loading));
    status.dataset.live = String(Boolean(frame && frame.epoch === state.epoch && state.streaming && !state.picking && !preparing));
    updateEmpty(device);
    screenCanvas.hidden = !frame || state.picking;
    screenCanvas.dataset.touch = String(Boolean(canTouch()));
    const disabled = !canTouch();
    for (const button of navigation) {
        button.disabled = disabled;
        button.title = button.id === "recents" ? t.stationRecentsHelp : "";
    }
    keyboard.disabled = disabled && textForm.hidden;
    byId("phone-controls").hidden = !state.connected || state.disconnected || state.picking || preparing || Boolean(state.error);
    updateKeyboard();
    byId("phone-text-help").textContent = recordingControls ? t.stationControlTextHelp :
        recordingHere ? t.stationRecordedTextHelp : t.stationPhoneTextHelp;
    const record = byId("record");
    record.hidden = !(state.recording || canOfferRecording());
    record.disabled = Boolean(changingMode || state.busy || state.uncertain || preparing || (!state.recording && !state.connected));
    recordSource.hidden = record.hidden || state.recording || Boolean(state.casePicking);
    recordSource.disabled = record.disabled || Boolean(sending);
    byId("recording-mode").hidden = record.hidden || Boolean(state.casePicking);
    const format = state.recording ? state.draftFormat : nextRecordingFormat;
    for (const [name, button] of Object.entries(modeButtons)) {
        button.setAttribute("aria-pressed", String(name === format));
        button.disabled = Boolean(record.disabled || sending || state.disconnected);
    }
    record.dataset.recording = String(state.recording);
    buttonText("record", state.recording ? t.finish : t.beginRecording);
    record.title = state.recording ? t.screenCounter.replace("{n}", state.steps) : "";
    byId("live-preview").dataset.recording = String(state.recording);
    const notice = byId("recording-notice");
    notice.textContent = state.phoneRecordingUnavailable ? t.recordPreviewOnly :
        state.draftLocation === "auto" ? t.recordFirstAction : "";
    notice.hidden = !state.recording || !notice.textContent || state.casePicking;
    byId("coordinate-fallback").hidden = !state.recording || !state.autoCoordinates || format !== "controls" || state.casePicking;
    byId("restore-coordinate-prompts").disabled = modeButtons.controls.disabled;
    byId("preview-actions").hidden = Boolean(state.casePicking || state.review);
    const reconnect = connectionAction()==="reconnect";
    connection.disabled = !state.connected || state.busy || preparing || ((state.recording || state.captureActive) && !reconnect);
    connection.title = state.captureActive && !reconnect ? t.stationCaptureLock : "";
    buttonText(connection.id, reconnect ? t.liveReconnect : t.liveDisconnect);
    byId("live-preview").dataset.connected = String(state.connected);
    byId("live-preview").dataset.disconnected = String(Boolean(state.disconnected));
    byId("size").textContent = frame && !state.picking ? `${frame.width} × ${frame.height}` : "";
    // The raw pointer position does not describe a recorded element locator.
    byId("last-tap").textContent = lastTap && !state.picking && !recordingControls ? `${t.stationLastTap}  ${lastTap.x}, ${lastTap.y}` : "";
    byId("gesture-help").hidden = !(state.picking || canTouch() || sending);
    byId("gesture-help").textContent = state.picking ? t.stationPickHint :
        recordingControls ? t.stationRecordedControlHint : t.liveGestureHint;
}

function feedback(message, failure = false) {
    const line = byId("feedback");
    line.textContent = message || "";
    line.dataset.error = String(failure);
    line.hidden = !message;
}

let canvasLost = false;
function clearFrame() {
    frame = undefined;
    gestures.cancel();
    if (state) status();
}

// Losing the canvas erases its pixels, even if the phone has not changed.
screenCanvas.addEventListener("contextlost", () => {
    canvasLost = true;
    clearFrame();
});
screenCanvas.addEventListener("contextrestored", () => {
    canvasLost = false;
    if (state) request();
});

function request() {
    if (!state.streaming || requestPending || canvasLost) return;
    requestPending = true;
    const drawnImage = frame?.epoch === state.epoch && frame?.imageId;
    postLive({ type: "nextFrame", epoch: state.epoch, ...(drawnImage && {drawnImage}) });
}

function update(message) {
    const epochChanged = state?.epoch !== message.epoch;
    const screenChanged = epochChanged || state?.picking !== message.picking || preparingElements(state)!==preparingElements(message) ||
        state?.disconnected !== message.disconnected || state?.recording !== message.recording || state?.draftLocation !== message.draftLocation ||
        state?.draftFormat !== message.draftFormat;
    if (!message.connected || message.disconnected || message.error) frame = undefined;
    if (epochChanged) {
        const keepFrame = state?.device === message.device && !message.error && (state?.picking || message.picking);
        if (!keepFrame) frame = undefined;
        requestPending = false;
        resolveSend(false);
    }
    if (screenChanged) {
        lastTap = undefined;
        feedback();
        gestures.cancel();
        setKeyboardOpen(false);
        textField.value = "";
    }
    const switchedDevice = state?.device !== message.device;
    if (switchedDevice || (state?.recording && !message.recording)) nextRecordingFormat = "controls";
    if (!message.busy) changingMode = false;
    state = message;
    decisionView(state);
    if (state.decision || state.uncertain || state.review) feedback();
    if (!state.recording || state.review || epochChanged) markTap();
    const t = state.text;
    byId("recording-mode-label").textContent = t.recordingMode;
    if (switchedDevice) recordSource.value = "auto";
    recordSource.setAttribute("aria-label",t.recordSource);
    recordSource.title = t.recordSourceHelp;
    byId("record-source-auto").textContent = t.recordAutoSource;
    byId("record-source-preview").textContent = t.recordFastPreview;
    modeButtons.controls.textContent = t.recordFormatControls;
    modeButtons.controls.title = state.autoCoordinates ? t.recordAutoCoordinates : t.recordElementsHelp;
    byId("coordinate-fallback-label").textContent = t.recordAutoCoordinates;
    byId("restore-coordinate-prompts").textContent = t.recordRestorePrompts;
    modeButtons.coordinates.textContent = t.recordFormatCoordinates;
    modeButtons.coordinates.title = t.recordCoordinatesHelp;
    byId("live-title").textContent = state.review ? t.recordHistory : t.stationPreview;
    buttonText("back", t.phoneBack);
    buttonText("home", t.home);
    buttonText("recents", t.recents);
    byId("phone-navigation").setAttribute("aria-label", t.stationPhoneNavigation);
    buttonText("phone-keyboard", t.stationPhoneKeyboard);
    textField.placeholder = t.stationPhoneText;
    textField.setAttribute("aria-label", t.stationPhoneText);
    sendText.textContent = t.stationSendPhoneText;
    screenCanvas.setAttribute("aria-label", t.liveScreenAlt);
    screenCanvas.title = preparingElements(state) ? t.stationKeepScreen : t.liveGestureHint;
    updateWorkspaceRail(preparingElements(state) ? {...state,busy:true} : state);
    setPreviewExpanded(!switchedDevice && byId("live-preview").dataset.expanded === "true");
    status();
    if (message.focusPreview) byId("live-title").focus();
    request();
}

async function draw(message) {
    if (!state?.streaming || state.epoch !== message.epoch) return;
    if (canvasLost) { requestPending = false; return; }
    if (message.unchanged) {
        if (!message.imageId || frame?.epoch !== state.epoch || frame.geometry !== message.geometry ||
            frame.imageId !== message.imageId) clearFrame();
        requestPending = false;
        request();
        return;
    }
    try {
        const bitmap = await createImageBitmap(new Blob([message.data], { type: message.mime }));
        if (!state.streaming || state.epoch !== message.epoch) { bitmap.close(); return; }
        if (canvasLost) { bitmap.close(); requestPending = false; return; }
        if (screenCanvas.width !== bitmap.width || screenCanvas.height !== bitmap.height) {
            screenCanvas.width = bitmap.width;
            screenCanvas.height = bitmap.height;
        }
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        const geometryChanged = frame?.epoch !== message.epoch || frame.geometry !== message.geometry;
        if (geometryChanged) {
            gestures.cancel();
            lastTap = undefined;
        }
        frame = { epoch: message.epoch, geometry: message.geometry, width: message.width, height: message.height, imageId:message.imageId };
        if (geometryChanged) status();
        requestPending = false;
        request();
    } catch {
        postLive({ type: "decodeError", epoch: message.epoch });
    }
}

window.addEventListener("message", ({ data }) => {
    if (data.type === "state") update(data);
    if (data.type === "frame") void draw(data);
    if (data.type === "recordedFrame") void recordedFrame(data);
    if (data.type === "gestureResult" && state?.epoch === data.epoch) {
        const sent = !data.error && !data.cancelled;
        if (sent && sending?.tap && sending.geometry === frame?.geometry && !state.picking) lastTap = sending.tap;
        resolveSend(sent);
        markTap();
        if (!state.uncertain)
            feedback(data.error || (data.cancelled ? state.text.recordingSkipped : state.text.liveSent), Boolean(data.error));
        status();
    }
});

// Use the pixels actually drawn by object-fit: contain. The native touch grid
// can be larger than the decoded preview, especially on high-density phones.
function point(event, clampToFrame = false) {
    const rect = screenCanvas.getBoundingClientRect();
    const scale = Math.min(rect.width / screenCanvas.width, rect.height / screenCanvas.height);
    const w = screenCanvas.width * scale, h = screenCanvas.height * scale;
    const x = (event.clientX - rect.left - (rect.width - w) / 2) / w;
    const y = (event.clientY - rect.top - (rect.height - h) / 2) / h;
    if (!(w > 0 && h > 0) || (!clampToFrame && !(x >= 0 && y >= 0 && x < 1 && y < 1))) return;
    return {
        x: Math.max(0, Math.min(frame.width - 1, Math.floor(x * frame.width))),
        y: Math.max(0, Math.min(frame.height - 1, Math.floor(y * frame.height))),
    };
}

function resolveSend(ok) {
    const action = sending;
    sending = undefined;
    action?.resolve(ok);
}

function send(input, anchor, imageId) {
    if (!canTouch()) return Promise.resolve(false);
    let resolve;
    const done = new Promise(finish => { resolve = finish; });
    const tap = ["click","doubleClick","longClick"].includes(input.kind) ? {x:input.x, y:input.y} : undefined;
    sending = { done, resolve, tap, geometry:frame.geometry };
    if (state.recording) markTap(frame,tap);
    feedback(state.text.liveSending);
    status();
    postLive({ type: "gesture", epoch: frame.epoch, geometry: frame.geometry, imageId:imageId??frame.imageId, input, anchor });
    return done;
}

const gestures = installLiveGestures(screenCanvas, { canTouch, point, getFrame: () => frame, send,
    onPress:at=>{if(state.recording) markTap(frame,at);},
    onRelease:()=>{if(!sending) markTap();} });

// A tap may be waiting for its second click. Finish it before menu actions
// or the boundary of a recording.
async function afterGestures(action) {
    const {epoch,picking} = state;
    await (sending?.done || gestures.flush());
    if (state.epoch === epoch && state.picking === picking) return action();
}

byId("back").addEventListener("click", () => void afterGestures(() => send({ kind: "back" })));
byId("home").addEventListener("click", () => void afterGestures(() => send({ kind: "home" })));
byId("recents").addEventListener("click", () => {
    void afterGestures(() => {
        if (!canTouch()) return;
        const x = Math.floor(frame.width / 2);
        const y = frame.height - 2;
        return send({ kind: "recents", x, y, toX: x, toY: Math.floor(frame.height * 0.62) });
    });
});
keyboard.addEventListener("click", () => setKeyboardOpen(textForm.hidden, true));
textField.addEventListener("input", updateKeyboard);
textForm.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.isComposing) {
        event.stopPropagation();
        setKeyboardOpen(false, true);
    }
});
textForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!textField.value) return;
    const text = textField.value;
    const sent = await afterGestures(() => send({ kind: "typeText", text }));
    if (sent && textField.value === text) {
        textField.value = "";
        updateKeyboard();
    }
});
connection.addEventListener("click", () => {
    const type = connectionAction();
    void afterGestures(() => postLive({type,epoch:state.epoch}));
});
byId("empty-retry").addEventListener("click", () => postLive({type:"refresh"}));
byId("empty-settings").addEventListener("click", () => vscode.postMessage({type:state.runtimeError ? "projectRuntime" : "detectEnvironment"}));
byId("empty-choose").addEventListener("click", () => {
    const picker=document.querySelector('select[data-field="device"]');
    if (!picker || picker.disabled) return;
    picker.focus();
    try { picker.showPicker?.(); } catch { /* Native pickers may be unavailable in a Webview. Focus still works. */ }
});
byId("preview-zoom").addEventListener("click", () => setPreviewExpanded(byId("live-preview").dataset.expanded !== "true"));
for (const [stepFormat, button] of Object.entries(modeButtons)) {
    button.addEventListener("click", () => {
        if (!state.recording) {
            nextRecordingFormat = stepFormat;
            status();
        } else if (stepFormat !== state.draftFormat) {
            // Finish any pending tap under the old mode. Block new gestures until the host responds.
            void afterGestures(() => {
                if (!state.recording || button.disabled) return;
                gestures.cancel();
                changingMode = true;
                status();
                vscode.postMessage({ type: "setRecordingMode", stepFormat });
            });
        }
    });
}
byId("restore-coordinate-prompts").addEventListener("click", () => void afterGestures(() => {
    if (!state.recording || !state.autoCoordinates || modeButtons.controls.disabled) return;
    gestures.cancel();
    changingMode = true;
    status();
    vscode.postMessage({ type:"restoreCoordinatePrompts" });
}));
byId("record").addEventListener("click", () => void afterGestures(() => {
    if (state.recording) {
        postLive({ type: "stopRecord" });
    } else if (canOfferRecording()) {
        vscode.postMessage({ type: "startRecord", stepFormat: nextRecordingFormat,
            ...(recordSource.value==="preview" && {location:"preview"}) });
    }
}));
postLive({ type: "ready",recordingReview:1 });

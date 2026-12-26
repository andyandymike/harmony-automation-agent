import { vscode } from "./bridge.js";
import { updateWorkspaceRail } from "./workspaceRail.js";
import { installLiveGestures } from "./liveGestures.js";
import { installRecordingHover } from "./recordingHover.js";
import { installNextTap, bodySample, pageChanged } from "./recordingNextTap.js";
import { deviceConnection, preparingElements, syncRecordingInputs } from "./recordingWorkspace.js";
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
const pauseButton = byId("record-pause");
const wave = byId("tap-wave");
let nextRecordingFormat = "controls";
let changingMode = false;
let state;
let frame;
let requestPending = false;
let sending;
let pendingGesture;
let lastTap;
let gestureId = 0;
let recorded = false;

function waitingForControlImage() {
    return state?.recording && state.controlImage && !(frame?.epoch===state.epoch && frame.imageId>=state.controlImage);
}

function canTouch() {
    return frame?.epoch === state?.epoch && state?.streaming && !state.disconnected && !state.error &&
        !state.paused && !state.pausePhase &&
        !state.picking && !preparingElements(state) && !state.uncertain && !state.decision && !state.busy && !sending && !changingMode &&
        !nextTap.checking && !waitingForControlImage() && (!state.draftLocation || (state.recording && state.draftLocation !== "phone"));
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
    const editable = canTouch() && !(state.recording && gestures.pending);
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
    const recordingPhase = state.pausePhase || (state.paused ? "paused" :
        !recordingHere || state.decision || state.uncertain || state.review ||
        state.picking || device.kind !== "connected" || !state.streaming ? "" :
        sending?.result || waitingForControlImage() ? "syncing" :
        sending || gestures.pending || state.busy || nextTap.checking ? "processing" : canTouch() ? "ready" : "");
    const preview=byId("live-preview").dataset;
    preview.recordState=recordingPhase;
    preview.nextTap=String(nextTap.available);
    preview.nextBase=nextTap.checking ? String(nextTap.base+1) : "";
    const action=recordingHere && (sending || gestures.pending && pendingGesture);
    preview.recordGesture=action?.kind || "";
    preview.recordBase=String(action?.base ?? "");
    preview.recordStage=action?.stage || "";
    const pending = recordingPhase === "processing" || recordingPhase === "syncing";
    syncRecordingInputs(pending || Boolean(state.decision || state.uncertain || state.paused || state.pausePhase),t);
    const closingPhone = state.phoneStatus === "recordingPhoneClosing";
    const checkingPhone = state.phoneStatus === "recordingPhoneChecking";
    const verifyingPhone = state.phoneStatus === "recordingPhoneVerifying";
    const label = state.pausePhase==="pausing" ? t.recordPausing : state.pausePhase==="resuming" ? t.recordResuming :
        state.paused ? t.recordPaused :
        closingPhone ? t.recordingPhoneClosingShort : verifyingPhone ? t.recordingPhoneVerifying :
        state.phoneStatus==="recordingPhoneVerified" ? t.recordingPhoneVerified : checkingPhone ? t.recordingPhoneChecking :
        state.review ? t.recordOffline : state.uncertain ? t.recordOutcomePending : state.decision ? t.recordDecisionPending :
        state.picking ? t.stationFrozenScreen : device.kind!=="connected" || preparing ? device.status :
        nextTap.checking ? t.recordingNextChecking : nextTap.available ? t.recordingNextTap :
        recordingPhase==="processing" && sending?.stage==="acknowledged" ? t.recordingResponded :
        recordingPhase === "processing" ? t.recordingProcessing :
        recordingPhase === "syncing" ? (sending?.result?.error || sending?.result?.cancelled ? t.recordingResync : t.recordingSyncing) :
        recordingPhase === "ready" ? (recorded ? t.recordingDone : t.recordingReady) :
        frame?.epoch !== state.epoch ? waiting :
        state.recording && state.draftLocation === "phone" ? (state.phoneStatus === "recordingPhoneReady" ? t.recordingPhoneReady : t.recordPhoneActive) :
        !canTouch() && !sending ? t.liveViewOnly : t.liveOn;
    if (status.textContent!==label) status.textContent = label;
    status.dataset.loading = String(Boolean(loading || state.pausePhase || closingPhone || checkingPhone || verifyingPhone || pending && !nextTap.available));
    status.dataset.live = String(Boolean(frame && frame.epoch === state.epoch && state.streaming &&
        !state.picking && !preparing && !state.decision && !state.uncertain && !state.paused && !state.pausePhase));
    updateEmpty(device);
    screenCanvas.hidden = !frame || state.picking;
    const disabled = !canTouch() || pending;
    screenCanvas.dataset.touch = String(!disabled || nextTap.available);
    screenCanvas.setAttribute("aria-busy",String(pending && !nextTap.available));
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
    record.disabled = Boolean(changingMode || sending || nextTap.checking || state.busy || state.uncertain || state.decision ||
        state.pausePhase || preparing || (!state.recording && !state.connected));
    pauseButton.hidden = !state.recording || Boolean(state.casePicking || state.review);
    pauseButton.disabled = Boolean(record.disabled || state.paused && (state.disconnected || !state.connected || state.error));
    pauseButton.dataset.paused = String(Boolean(state.paused));
    buttonText("record-pause",state.paused ? t.recordResume : t.recordPause);
    recordSource.hidden = record.hidden || state.recording || Boolean(state.casePicking);
    recordSource.disabled = record.disabled;
    byId("recording-mode").hidden = record.hidden || Boolean(state.casePicking);
    const format = state.recording ? state.draftFormat : nextRecordingFormat;
    for (const [name, button] of Object.entries(modeButtons)) {
        button.setAttribute("aria-pressed", String(name === format));
        button.disabled = Boolean(record.disabled || state.paused || state.disconnected || waitingForControlImage());
    }
    record.dataset.recording = String(state.recording);
    buttonText("record", state.recording ? t.finish : t.beginRecording);
    record.title = state.recording ? t.screenCounter.replace("{n}", state.steps) : "";
    byId("live-preview").dataset.recording = String(state.recording);
    const notice = byId("recording-notice");
    notice.textContent = state.pausePhase==="pausing" ? t.recordPauseWait : state.pausePhase==="resuming" ? t.recordResumeWait :
        state.paused ? [t.recordPausedHint,state.pauseWarning && t.recordingPhoneIncomplete].filter(Boolean).join(" ") :
        state.phoneRecordingUnavailable ? t.recordPreviewOnly :
        state.draftLocation === "auto" ? t.recordFirstAction :
        state.draftLocation === "phone" && format === "controls" ?
            (state.phoneStatus === "recordingLayoutUnavailable" ? t.recordingLayoutUnavailable : t.recordingPhoneWait) : "";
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
        recordingPhase==="ready" && recorded && frame?.sameScreen && state.steps ?
            t.recordingSameScreen.replace("{n}",state.steps) :
        recordingControls ? t.stationRecordedControlHint : t.liveGestureHint;
    hover.sync();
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
    nextTap.cancel();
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

function request(comparison) {
    if (!state.streaming || requestPending || canvasLost) return;
    requestPending = true;
    const drawnImage = frame?.epoch === state.epoch && frame?.imageId;
    postLive({ type: "nextFrame", epoch: state.epoch, ...(drawnImage && {drawnImage}), ...comparison });
}

function update(message) {
    const epochChanged = state?.epoch !== message.epoch;
    const interrupted = epochChanged || state?.device !== message.device || !message.connected || message.disconnected ||
        message.error || !message.streaming;
    // The first acknowledged preview tap resolves Auto before the workbench
    // publishes its new state. Keep this one in-flight gesture across that handoff.
    const resolvedAuto=state?.draftLocation==="auto" && message.draftLocation==="preview" &&
        sending?.stage==="acknowledged" && message.recording;
    const screenChanged = interrupted || state?.picking !== message.picking || preparingElements(state)!==preparingElements(message) ||
        state?.disconnected !== message.disconnected || state?.recording !== message.recording ||
        (!resolvedAuto && state?.draftLocation !== message.draftLocation) ||
        Boolean(state?.paused)!==Boolean(message.paused) || state?.pausePhase!==message.pausePhase ||
        state?.draftFormat !== message.draftFormat;
    if (!message.connected || message.disconnected || message.error) frame = undefined;
    if (epochChanged) {
        const keepFrame = state?.device === message.device && !message.error &&
            (state?.picking || message.picking || state?.paused || message.paused || state?.pausePhase || message.pausePhase);
        if (!keepFrame) frame = undefined;
    }
    if (interrupted) requestPending = false;
    if (screenChanged || message.decision || message.uncertain || message.review) nextTap.reset();
    if (interrupted || state?.recording && !message.recording) {
        resolveSend(false);
        markTap();
    }
    if (message.busy) recorded = false;
    if (screenChanged) {
        recorded = false;
        wave.hidden = true;
        pendingGesture=undefined;
        lastTap = undefined;
        feedback();
        gestures.cancel();
        setKeyboardOpen(false);
        textField.value = "";
    }
    const switchedDevice = state?.device !== message.device;
    const sourceChanged = !state || switchedDevice || state.recordSource!==message.recordSource;
    if (switchedDevice || (state?.recording && !message.recording)) nextRecordingFormat = "controls";
    if (!message.busy) changingMode = false;
    state = message;
    decisionView(state);
    if (state.decision || state.uncertain || state.review) feedback();
    if (!state.recording && !sending && !gestures.pending || state.review || epochChanged || state.pausePhase || state.paused) markTap();
    const t = state.text;
    byId("recording-mode-label").textContent = t.recordingMode;
    if (sourceChanged) recordSource.value = message.recordSource==="preview" ? "preview" : "auto";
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
    screenCanvas.title = state.paused ? t.recordPausedHint : preparingElements(state) ? t.stationKeepScreen :
        state.recording && state.draftFormat==="controls" && state.draftLocation!=="phone" ? "" : t.liveGestureHint;
    updateWorkspaceRail(preparingElements(state) ? {...state,busy:true} : state);
    setPreviewExpanded(!switchedDevice && byId("live-preview").dataset.expanded === "true");
    status();
    if (message.focusPreview) byId("live-title").focus();
    request();
}

// Read pixels only when a changed JPEG could extend a control pairing.
// These buffers are local to this draw and never leave the webview.
function bodyPixels(top) {
    try {
        const {width,height}=screenCanvas;
        const {data}=context.getImageData(0,top,width,height-top);
        if (data.byteLength!==width*(height-top)*4) return;
        return new Uint32Array(data.buffer,data.byteOffset,data.byteLength/4);
    } catch { return undefined; }
}

function comparePixels(before,after,{imageId,top}) {
    if (!before?.length || before.length!==after?.length) return;
    // Keep only the enclosing rectangle of all differences. A wide edit
    // needs no further readback work and cannot extend a pairing.
    const {width,height}=screenCanvas;
    const side=Math.min(128,Math.min(width,height)/8);
    let left=width, first=height, right=0, bottom=0;
    for (let i=0;i<before.length;i++) {
        if (before[i]===after[i]) continue;
        const x=i%width,y=top+Math.floor(i/width);
        left=Math.min(left,x);
        first=Math.min(first,y);
        right=Math.max(right,x+1);
        bottom=Math.max(bottom,y+1);
        if (right-left>side || bottom-first>side || (right-left)*(bottom-first)>width*height/200) return;
    }
    if (!right) return {sameBodyAs:imageId};
    return {bodyChange:{imageId,bounds:{left,top:first,right,bottom}}};
}

// A local highlight is safe earlier than a phone action. A real page change
// is required even for the highlight, and the host still has to prove stability.
function offerNext(message) {
    const parent=message.nextCandidate || message.nextTap;
    if (!parent || parent!==sending?.gestureId || sending.result || sending.dropped ||
        sending.stage!=="acknowledged" || sending.geometry!==frame.geometry || !sending.sample) return;
    if (nextTap.available || nextTap.checking || pageChanged(sending.sample,bodySample(screenCanvas)))
        nextTap.offer(sending,frame,message.nextTap===parent);
}

async function draw(message) {
    if (!state?.streaming || state.epoch !== message.epoch) return;
    if (canvasLost) { requestPending = false; return; }
    if (message.unchanged) {
        if (!message.imageId || frame?.epoch !== state.epoch || frame.geometry !== message.geometry ||
            frame.imageId !== message.imageId) clearFrame();
        else offerNext(message);
        requestPending = false;
        request();
        return;
    }
    try {
        const bitmap = await createImageBitmap(new Blob([message.data], { type: message.mime }));
        if (!state.streaming || state.epoch !== message.epoch ||
            (frame?.epoch === message.epoch && frame.imageId > message.imageId)) { bitmap.close(); return; }
        if (canvasLost) { bitmap.close(); requestPending = false; return; }
        const resized=screenCanvas.width!==bitmap.width || screenCanvas.height!==bitmap.height;
        if (resized) {
            screenCanvas.width = bitmap.width;
            screenCanvas.height = bitmap.height;
        }
        const compare=message.compareBody;
        const before=!resized && compare && state.recording && state.draftFormat==="controls" &&
            frame?.epoch===message.epoch && frame.geometry===message.geometry &&
            Number.isSafeInteger(compare.imageId) && compare.imageId>0 && compare.imageId+1===message.imageId &&
            Number.isInteger(compare.top) && compare.top>0 && compare.top<=bitmap.height/10 &&
            frame.width===bitmap.width && frame.height===bitmap.height && frame.imageId===compare.imageId &&
            bitmap.width===message.width && bitmap.height===message.height &&
            bodyPixels(compare.top);
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        const comparison=before && comparePixels(before,bodyPixels(compare.top),compare);
        const geometryChanged = frame?.epoch !== message.epoch || frame.geometry !== message.geometry;
        if (geometryChanged) {
            gestures.cancel();
            lastTap = undefined;
        }
        const waiting=waitingForControlImage();
        const wasSame=frame?.sameScreen;
        frame = { epoch: message.epoch, geometry: message.geometry, width: message.width, height: message.height,
            imageId:message.imageId, sameScreen:message.sameScreen };
        nextTap.redraw(frame,message);
        offerNext(message);
        hover.sync();
        if (sending?.result && frame.imageId >= sending.result.waitForImage) finishGesture(sending.result);
        else if (waiting && !waitingForControlImage()) { recorded=true; status(); }
        else if (geometryChanged || wasSame) status();
        requestPending = false;
        request(comparison);
    } catch {
        postLive({ type: "decodeError", epoch: message.epoch });
    }
}

window.addEventListener("message", ({ data }) => {
    if (data.type === "hoverResult") hover.receive(data);
    if (data.type === "state") update(data);
    if (data.type === "frame") void draw(data);
    if (data.type === "recordedFrame") void recordedFrame(data);
    if (data.type==="gestureStage" && sending && !sending.result && state?.epoch===data.epoch &&
        data.gestureId===sending.gestureId && ["executing","acknowledged"].includes(data.stage)) {
        sending.stage=data.stage;
        status();
    }
    if (data.type === "gestureResult" && state?.epoch === data.epoch && sending && !sending.result &&
        (data.gestureId === undefined || data.gestureId === sending.gestureId)) {
        // The phone can acknowledge input before its new screenshot has
        // arrived, or while that image is still decoding in the webview.
        if (!nextTap.checking) markTap();
        if (!state.uncertain && Number.isSafeInteger(data.waitForImage) && data.waitForImage > 0 &&
            !(frame?.epoch === data.epoch && frame.imageId >= data.waitForImage)) {
            sending.result = data;
            if (data.error) feedback(data.error,true);
            status();
            request();
        } else finishGesture(data);
    }
});

function finishGesture(data) {
    const sent = !data.error && !data.cancelled && !state.uncertain;
    const dropped=sent && sending.dropped;
    if (sent && sending.tap && sending.geometry === frame?.geometry && !state.picking) lastTap = sending.tap;
    recorded = state.recording && sent;
    resolveSend(sent);
    if (dropped) feedback(state.text.recordingNextDropped,true);
    else if (!state.uncertain)
        feedback(data.error || (data.cancelled ? state.text.recordingSkipped : recorded ? "" : state.text.liveSent), Boolean(data.error));
    if (sent) nextTap.complete(data,state.steps);
    else { nextTap.reset(); markTap(); }
    status();
}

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

const hover=installRecordingHover(screenCanvas,{
    postLive,point,getFrame:()=>frame,language:()=>state?.language,
    enabled:()=>state?.recording && state.draftFormat==="controls" &&
        ["auto","preview"].includes(state.draftLocation) && canTouch() && !gestures.pending &&
        !screenCanvas.hidden && !state.review,
});

const nextTap=installNextTap(screenCanvas,{
    point,current:view=>view===frame && view.epoch===state.epoch && state.recording && !document.hidden &&
        !state.paused && !state.pausePhase &&
        (state.draftLocation==="preview" || state.draftLocation==="auto" && sending?.stage==="acknowledged") &&
        state.draftFormat==="controls" && !state.picking &&
        !state.review && !state.uncertain && !state.decision && !changingMode,
    changed:(dropped,at)=>{
        if (dropped) {
            if (sending) sending.dropped=true;
            markTap();
            feedback(state.text.recordingNextDropped,true);
        }
        if (at) markTap(frame,at);
        status();
    },
    dispatch:(at,view,parent)=>{
        if (canTouch()) void send({kind:"click",...at},undefined,view.imageId,parent);
        else feedback(state.text.recordingNextDropped,true);
    },
});

function send(input, anchor, imageId, afterGesture) {
    if (!canTouch()) {
        if (!sending) { markTap(); status(); }
        return Promise.resolve(false);
    }
    let resolve;
    const done = new Promise(finish => { resolve = finish; });
    const tap = ["click","doubleClick","longClick"].includes(input.kind) ? {x:input.x, y:input.y} : undefined;
    const id=pendingGesture?.gestureId ?? ++gestureId;
    sending = { done, resolve, tap, geometry:frame.geometry, gestureId:id, kind:input.kind,
        sample:state.recording && state.draftFormat==="controls" && input.kind==="click" && bodySample(screenCanvas),
        base:pendingGesture?.base ?? state.steps ?? 0,
        stage:state.draftFormat==="controls" && input.kind==="click" ? "pending" : "" };
    pendingGesture=undefined;
    recorded = false;
    markTap(frame,tap);
    feedback(state.recording ? "" : state.text.liveSending);
    status();
    postLive({ type: "gesture", gestureId:id, epoch: frame.epoch, geometry: frame.geometry, imageId:imageId??frame.imageId,
        ...(afterGesture && {afterGesture}),input, anchor });
    return done;
}

// Immediate local feedback marks the pointer, never a successful dispatch.
// Mirror object-fit: contain so the wave stays inside the displayed phone.
function pressFeedback(at) {
    markTap(frame,at);
    const stage=byId("stage").getBoundingClientRect?.();
    if (!stage) return;
    const box=screenCanvas.getBoundingClientRect();
    const scale=Math.min(box.width/screenCanvas.width,box.height/screenCanvas.height);
    const w=screenCanvas.width*scale,h=screenCanvas.height*scale;
    wave.style.left=(box.left-stage.left+(box.width-w)/2+at.x*w/frame.width)+"px";
    wave.style.top=(box.top-stage.top+(box.height-h)/2+at.y*h/frame.height)+"px";
    wave.hidden=true;
    void wave.offsetWidth;
    wave.hidden=false;
}

const gestures = installLiveGestures(screenCanvas, { canTouch, point, getFrame: () => frame, send,
    recording:()=>state.recording,
    onPress:pressFeedback,
    onRelease:cancelled=>{
        if (!sending) markTap();
        if (cancelled) {
            pendingGesture=undefined;
            if (state.recording) status();
        }
    },
    onPending:(input,imageId)=>{
        if (input?.kind === "click") markTap(frame,input);
        if (!state.recording) return;
        const lookup=input?.kind==="click" && state.draftFormat==="controls";
        pendingGesture={kind:input?.kind,base:state.steps??0,gestureId:++gestureId,stage:lookup?"pending":""};
        feedback();
        status();
        if (lookup && state.draftLocation==="preview" && frame && imageId===frame.imageId)
            postLive({type:"prepareTap",gestureId,epoch:frame.epoch,geometry:frame.geometry,imageId,input});
    } });

// A tap may be waiting for its second click. Finish it before menu actions
// or the boundary of a recording.
async function afterGestures(action, deviceInput = false) {
    if (deviceInput && state.recording && (gestures.pending || sending)) return false;
    const {epoch,picking} = state;
    const sent = await (sending?.done || gestures.flush());
    if (deviceInput && sent === false) return false;
    if (state.epoch === epoch && state.picking === picking) return action();
}

byId("back").addEventListener("click", () => void afterGestures(() => send({ kind: "back" }),true));
byId("home").addEventListener("click", () => void afterGestures(() => send({ kind: "home" }),true));
byId("recents").addEventListener("click", () => {
    void afterGestures(() => {
        if (!canTouch()) return;
        const x = Math.floor(frame.width / 2);
        const y = frame.height - 2;
        return send({ kind: "recents", x, y, toX: x, toY: Math.floor(frame.height * 0.62) });
    },true);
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
    const sent = await afterGestures(() => send({ kind: "typeText", text }),true);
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
recordSource.addEventListener("change",()=>{
    if (!state.recording && !recordSource.disabled) postLive({type:"setRecordSource",source:recordSource.value});
});
pauseButton.addEventListener("click",()=>void afterGestures(()=>{
    if (!state.recording || pauseButton.disabled || state.pausePhase) return;
    gestures.cancel();
    changingMode=true;
    status();
    postLive({type:state.paused?"resumeRecord":"pauseRecord",epoch:state.epoch});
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

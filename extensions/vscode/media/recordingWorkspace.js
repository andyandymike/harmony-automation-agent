import {escapeHtml as html} from "./ui/controls.js";

export function preparingElements(model) {
    return model?.connectionPhase==="controls" || model?.connectionPhase==="snapshot";
}

// The preview channel and the workbench use different field names. A general
// workbench error (for example a workflow parse error) is not a preview failure.
export function deviceConnection(model, t) {
    const devices=model.devices || [];
    const connected=model.connected ?? devices.includes(model.device);
    const checking=model.discovering ?? model.discoveringDevices;
    const disconnected=model.disconnected ?? model.deviceDisconnected;
    const setup=model.runtimeError || model.lookupError || model.deviceLookupError;
    const preview=model.previewError || (model.type==="state" && model.error);
    const phase=model.connectionPhase;
    const info=(kind,title,detail,status=title)=>({kind,title,detail,status});
    if (connected && disconnected) return info("disconnected",t.liveDisconnected,t.stationReconnectFirst);
    if (!connected && !devices.length && phase==="waiting" && !setup)
        return info("offline",t.stationWaitingScreen,t.stationWaitingForDevice+" "+t.stationRetryScheduled,t.stationNoSignal);
    if (!connected && (checking || phase==="environment" || phase==="discovery")) {
        const title=phase==="environment" ? t.stationCheckingTools :
            phase==="discovery" ? t.stationFindingPhone : t.stationCheckingDevices;
        return info("checking",title,t.stationOfflineWork);
    }
    if (setup) return info("setup",t.stationDeviceLookupFailed,setup);
    if (!connected && devices.length) {
        const help=model.draftLocation || model.draft ? (model.recording ? t.xFinishRecording : t.xReviewRecording) : t.stationPickHelp;
        return info("select",t.stationFoundPhones.replace("{n}",devices.length),help,t.stationPickDevice);
    }
    if (!connected) return info("offline",t.stationWaitingScreen,t.stationWaitingForDevice,t.stationNoSignal);
    if (preview) return info("preview",t.liveUnavailable,preview);
    if (preparingElements(model)) return info("connected",t.stationFirstFrame,t.stationKeepScreen,
        phase==="controls" ? t.stationLoadingElements : t.stationMatchingScreen);
    return info("connected",t.stationFirstFrame,"",t.liveOn);
}

export function recordingWorkspace(model, t) {
    const {kind,detail}=deviceConnection(model,t);
    const help=kind==="connected" ? detail || t.recordFromPreview : kind==="setup" ? t.stationSetupHelp :
        kind==="preview" ? t.stationPreviewHelp : detail;
    return `<section class="record-workspace">
        <h1>${html(t.noWorkflow)}</h1>
        <p class="guide-copy">${html(help)}</p>
        ${["connected","checking"].includes(kind) ? "" : `<p class="guide-copy">${html(t.stationOfflineWork)}</p>`}
    </section>`;
}

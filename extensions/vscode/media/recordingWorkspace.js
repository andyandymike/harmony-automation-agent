import {escapeHtml as html} from "./ui/controls.js";

// The preview channel and the workbench use different field names. A general
// workbench error (for example a workflow parse error) is not a preview failure.
export function deviceConnection(model, t) {
    const devices=model.devices || [];
    const connected=model.connected ?? devices.includes(model.device);
    const checking=model.discovering ?? model.discoveringDevices;
    const disconnected=model.disconnected ?? model.deviceDisconnected;
    const setup=model.runtimeError || model.lookupError || model.deviceLookupError;
    const preview=model.previewError || (model.type==="state" && model.error);
    const info=(kind,title,detail,status=title)=>({kind,title,detail,status});
    if (connected && disconnected) return info("disconnected",t.liveDisconnected,t.stationReconnectFirst);
    if (!connected && checking) return info("checking",t.stationCheckingDevices,t.stationOfflineWork);
    if (setup) return info("setup",t.stationDeviceLookupFailed,setup);
    if (!connected && devices.length) {
        const help=model.draftLocation || model.draft ? (model.recording ? t.xFinishRecording : t.xReviewRecording) : t.stationPickHelp;
        return info("select",t.stationFoundPhones.replace("{n}",devices.length),help,t.stationPickDevice);
    }
    if (!connected) return info("offline",t.stationWaitingScreen,t.stationWaitingForDevice,t.stationNoSignal);
    if (preview) return info("preview",t.liveUnavailable,preview);
    return info("connected",t.liveConnecting,"",t.liveOn);
}

export function recordingWorkspace(model, t) {
    const {kind,detail}=deviceConnection(model,t);
    const help=kind==="connected" ? t.recordFromPreview : kind==="setup" ? t.stationSetupHelp :
        kind==="preview" ? t.stationPreviewHelp : detail;
    return `<section class="record-workspace">
        <h1>${html(t.noWorkflow)}</h1>
        <p class="guide-copy">${html(help)}</p>
        ${["connected","checking"].includes(kind) ? "" : `<p class="guide-copy">${html(t.stationOfflineWork)}</p>`}
    </section>`;
}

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

export function recordingSections(model, t, {word, button, previewHidden, filter, placeholder}) {
    const {draft, page}=model;
    const n=draft.steps.length;
    const count=html(t.counter.replace("{n}",n));
    const heading=n ? "h2" : "h1";
    const paused=draft.paused || draft.pausePhase;
    const controls=!paused && draft.location==="preview" && draft.stepFormat==="controls" && !draft.uncertain;
    // Keep both provisional rows outside the count and the paged log.
    const pending=paused || draft.location==="phone" || draft.uncertain ? "" :
        `<div id="rec-pending-step" role="status" aria-atomic="true" hidden data-base="${n}"
            data-finding="${word("Finding element…","正在识别元素…")}"
            data-executing="${word("Executing…","正在执行…")}"
            data-acknowledged="${word("Phone responded · Checking screen…","手机已响应，正在核对画面…")}">
            <span>${String(n+1).padStart(2,"0")}</span><strong></strong><small>${html(t.recordPendingAction)}</small>
        </div>`;
    const next=pending && draft.stepFormat==="controls" ?
        `<div id="rec-next-step" role="status" aria-atomic="true" hidden>
            <span></span><strong>${html(t.click)}</strong><small>${word("Awaiting verification…","等待核对…")}</small>
        </div>` : "";
    return `<section class="log-section" aria-label="${count}">
        <div class="rec-log-head">
            <${heading} id="live-log-heading">${word("Action log","操作记录")}</${heading}>
            <small class="rec-log-count">${count}</small>
        </div>
        <div id="live-log-pages"></div>
        <div id="live-step-log" role="region" aria-labelledby="live-log-heading" tabindex="0">${n ? "" : placeholder}</div>
        ${pending}${next}
        ${paused ? !previewHidden ? "" : `<small class="native-note">${html(draft.pausePhase==="resuming" ? t.recordResumeWait : draft.pausePhase ? t.recordPauseWait : t.recordPausedHint)}</small>` : draft.location==="phone" ? `<small class="native-note">${html(t.scopedPhone)}${draft.stepFormat==="controls" ?
            " "+html(draft.phoneStatus==="recordingLayoutUnavailable" ? t.recordingLayoutUnavailable : t.recordingPhoneWait) : ""}</small>` : ""}
    </section>
    ${controls ? `<details id="rec-control-panel" class="control-section"${previewHidden || !page ? " open" : ""}>
        <summary>${html(t.controls)}</summary>
        <fieldset id="rec-control-inputs" aria-label="${html(t.controls)}">
            <div class="toolbar">
                ${page ? `<input type="search" id="control-filter" value="${html(filter)}" aria-label="${html(t.searchControls)}" placeholder="${html(t.searchControls)}">` : ""}
                ${previewHidden ? button(t.phoneBack,"action",{off:!page,attrs:{"data-command":"back"}}) : ""}
                ${button(page ? t.refreshPage : t.checkDevice,"observe")}
            </div>
            ${page ? `<div id="record-controls" data-scroll-key="${html(page.frameId)}"></div>` : ""}
        </fieldset>
    </details>` : ""}`;
}

// The phone's gesture can be pending before the host reports busy and
// still be awaiting a fresh preview after the host has accepted the step.
export function syncRecordingInputs(pending,t) {
    const preview=document.getElementById("live-preview")?.dataset;
    const inputs=document.getElementById("rec-control-inputs");
    if (inputs) inputs.disabled=pending ?? ["processing","syncing","paused","pausing","resuming"].includes(preview?.recordState);
    const row=document.getElementById("rec-pending-step");
    if (!row) return;
    // A busy host may be refreshing controls or stopping the recorder.
    // Show a row only for a gesture that has not yet become a real step.
    const {recordState,recordGesture,recordBase,recordStage,nextBase}=preview || {};
    row.hidden=!t || pending===false || recordState!=="processing" || !recordGesture || recordBase!==row.dataset.base;
    const next=document.getElementById("rec-next-step");
    if (next) {
        // The parent may commit before the user releases the next click.
        // Keep its successor's number stable across that render only.
        const base=Number(nextBase);
        const parent=recordGesture==="click" && recordStage==="acknowledged" && recordBase===String(base-1);
        const committed=row.dataset.base===nextBase;
        next.hidden=!t || pending===false || !["processing","syncing"].includes(recordState) ||
            !Number.isSafeInteger(base) || base<1 || nextBase!==String(base) ||
            !(committed ? parent || !recordGesture : parent && !row.hidden);
        if (!next.hidden) {
            const number=next.querySelector("span"), label=String(base+1).padStart(2,"0");
            if (number.textContent!==label) number.textContent=label;
        }
    }
    if (row.hidden) return;
    const kind=recordGesture==="back" ? "phoneBack" : recordGesture;
    const title=Object.hasOwn(t,kind) ? t[kind] : t.deviceGesture;
    const stage=recordStage==="pending" ? row.dataset.finding :
        recordStage==="executing" ? row.dataset.executing :
        recordStage==="acknowledged" ? row.dataset.acknowledged : t.recordPendingAction;
    const action=row.querySelector("strong"), status=row.querySelector("small");
    if (action.textContent!==title) action.textContent=title;
    if (status.textContent!==stage) status.textContent=stage;
}

// Avoid constructing thousands of control rows on every recording update.
// An open panel needs its rows before the workbench restores scroll and focus.
export function populateRecordingControls(panel, render) {
    if (!panel?.open) return;
    const list=panel.querySelector("#record-controls");
    if (list && !list.firstElementChild) list.innerHTML=render();
}

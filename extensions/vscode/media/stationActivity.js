import {actionButton,escapeHtml as h} from "./ui/controls.js";

// Capture may run alongside replay. Describe each owner separately so stopping
// one operation cannot inadvertently stop a different one on the same phone.
export function stationActivity(model, w, {previewHidden=false}={}) {
    const items = [];
    const step = path => {
        const match = /^steps\[(\d+)\]/.exec(path);
        const index = match && Number(match[1])+1;
        if (index) return w("Step "+index,"第 "+index+" 步");
        if (path?.startsWith("preconditions[")) return w("Start check","起始检查");
        if (path?.startsWith("goals[")) return w("Final check","最终检查");
        return path;
    };
    const add = (label,view,{device=model.device,detail,id,stop,stopping,pause,finish}={}) => {
        const button = (text,type,disabled=false)=>actionButton(text,{
            quiet:true,disabled,attrs:{"data-type":type,"data-id":id}
        });
        const title = [device,detail].filter(Boolean).join(" · ");
        const jump = view!==model.tool ? actionButton(w("View","查看"),{
            quiet:true,attrs:{"data-type":"workspaceTab","data-view":view}
        }) : "";
        const action = stopping ? button(w("Stopping…","正在停止…"),stop,true) :
            stop ? button(finish ? w("Finish","结束") : w("Stop","停止"),stop,finish && model.busy) : "";
        items.push(`<div class="station-activity"><strong>${h(label)}</strong>
            <span title="${h(title)}">${h(title)}</span>${jump}
            ${pause && !stopping ? button(w("Pause","暂停"),"explorationPause") : ""}${action}</div>`);
    };
    const capture = model.nativeCapture;
    const localCapture=model.tool==="network" && model.network?.capturing && model.network.capture;
    if (capture && !(localCapture && localCapture.id===capture.id && localCapture.status===capture.status)) {
        const manual = capture.mode==="manual" && capture.status==="recording";
        const label = capture.status==="reading" ? w("Reading capture","读取采集结果") :
            capture.status==="starting" ? w("Preparing capture","准备采集") :
            manual ? w("Network capture","网络采集") : w("Timed capture","定时采集");
        add(label,"network",{...capture,detail:capture.bundle,stop:manual ? "networkNativeStop" : undefined});
    }
    // The preview's record toggle drains pending taps before finishing.
    if (model.recording && (previewHidden || model.tool!=="recordings")) add(w("Recording","录制中"),"recordings",{
        detail:w(model.draft.steps.length+" steps",model.draft.steps.length+" 步"),finish:true,stop:previewHidden ? "stopRecord" : undefined});
    const run=model.activeRun, debug=model.flowDebug, exploration=model.exploration;
    const compose=model.caseComposition;
    const ai=Object.entries(model.aiResults || {}).find(([,item])=>["running","stopping"].includes(item?.status));
    if (debug) {
        add(debug.status==="paused" ? w("Debug paused","调试已暂停") : w("Debugging","断点调试"),"recordings",
            {id:debug.id,detail:step(debug.path) || model.plan?.name,stop:"flowDebugStop",stopping:debug.status==="stopping"});
    } else if (run) {
        add(run.source==="pytest" ? "pytest" : w("Replaying","回放中"),"recordings",
            {...run,detail:[step(run.step),run.name].filter(Boolean).join(" · "),stop:run.canStop ? "stopRun" : undefined});
    } else if (model.explorationWorking) {
        const pause = !model.explorationRetest && ["ready","running"].includes(exploration?.status);
        add(model.explorationRetest ? w("AI retest","AI 复测") : w("AI exploration","AI 探索"),"exploration",
            {id:pause || model.explorationRetest ? exploration?.id : undefined,stop:"explorationStop",pause,stopping:model.explorationStopping});
    } else if (compose?.working || ["exploring","verifying"].includes(compose?.revisionWork?.phase)) {
        add(w("Preparing case","用例处理中"),["explore","revision"].includes(compose.mode) ? "exploration" : "recordings",{stop:"caseComposeCancel"});
    } else if (ai) {
        const [kind,task]=ai;
        add(w("AI assistant","AI 助手"),kind==="exchange" ? "network" : kind==="phone" ? "exploration" : "recordings",
            {stop:"cancelAI",stopping:task.status==="stopping"});
    } else if (model.draft && !model.recording && model.tool!=="recordings") {
        add(w("Recording to review","录制待处理"),"recordings");
    }
    return items.length ? '<div class="station-activities" role="region" aria-label="'+w("Active tasks","进行中的任务")+'">'+items.join("")+'</div>' : "";
}

export function replacementTarget(before,after,ref) {
    if (before?.device!==after.device || after.deviceDisconnected || after.tool!=="inspect" ||
        !before?.page?.complete || !after.page?.complete) return;
    const previous = before.page.nodes.find(node=>node.ref===ref);
    if (!previous?.selector || !previous.editable) return;
    const key = JSON.stringify(previous.selector);
    const matches = page=>page.nodes.filter(node=>node.selector && JSON.stringify(node.selector)===key);
    const targets = matches(after.page);
    if (matches(before.page).length===1 && targets.length===1 && targets[0].editable &&
        targets[0].type===previous.type && targets[0].bundle===previous.bundle) return targets[0].ref;
}

import {actionButton,escapeHtml as h} from "./ui/controls.js";

// The workbench updates only the text of these timers. Do not rerender the
// network archive or the step list every second, or announce every clock tick.
function clock(key,w,start,end) {
    const time=Number.isFinite(start) ? start : typeof start==="string" ? Date.parse(start) : NaN;
    const countdown=Number.isFinite(end);
    const label=countdown ? w("Time remaining","剩余时间") : w("Elapsed time","已用时间");
    return `<time class="activity-clock" role="timer" aria-label="${label}" data-activity-clock="${h(key)}"${
        Number.isFinite(time) ? ' data-activity-start="'+time+'"' : ""}${
        countdown ? ' data-activity-end="'+end+'"' : ""}>–:–</time>`;
}

// One clock per phase, shared by the Network tab and the cross-tab strip.
// A timed capture reaching zero never implies that the trace is readable.
export function captureActivity(c,w) {
    if (!c || !["starting","recording","reading"].includes(c.status)) return;
    const key="capture:"+c.id+":"+c.status;
    if (c.status==="starting") return {label:w("Preparing capture","准备采集"),clock:clock(key,w)};
    if (c.status==="reading") return {label:w("Reading requests","读取请求"),clock:clock(key,w,c.endedAt)};
    const timed=c.mode==="timed";
    const end=timed && Number.isFinite(c.startedAt) && Number.isInteger(c.seconds) && c.seconds>0 ?
        c.startedAt+c.seconds*1000 : undefined;
    return {
        label:!timed ? w("Network capture","网络采集") : end ? w("Capture time left","采集剩余") : w("Timed capture","定时采集"),
        clock:clock(key,w,c.startedAt,end),
        stop:c.mode==="manual" && c.id ? "networkNativeStop" : undefined,
    };
}

function aiPhase(task,w) {
    if (task.status==="stopping") return "";
    if (task.waitingForModel==="retry") return w("Retrying model request","正在重试模型请求");
    const provider=task.provider==="codex" ? "Codex" : task.provider==="copilot" ? "GitHub Copilot" : w("model","模型");
    if (task.waitingForModel) return w("Waiting for "+provider,"等待 "+provider+" 回复");
    const count=task.evidence?.length;
    if (count) return w("Evidence updates · "+count,"已收到 "+count+" 条证据");
    return task.steps?.length ? w("Processing task","处理任务中") : w("Preparing task","准备任务");
}

function recordingLabel(draft,w) {
    if (draft.pausePhase==="pausing") return w("Pausing recording","正在暂停录制");
    if (draft.pausePhase==="resuming") return w("Resuming recording","正在恢复录制");
    return draft.paused ? w("Recording paused","录制已暂停") : w("Recording","录制中");
}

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
    const add = (label,view,{device=model.device,detail,id,stop,stopping,pause,finish,clock=""}={}) => {
        const button = (text,type,disabled=false)=>actionButton(text,{
            quiet:true,disabled,attrs:{"data-type":type,"data-id":id,"aria-label":text+" · "+label}
        });
        const title = [device,detail].filter(Boolean).join(" · ");
        const jump = view!==model.tool ? actionButton(w("View","查看"),{
            quiet:true,attrs:{"data-type":"workspaceTab","data-view":view}
        }) : "";
        const action = stopping ? button(w("Stopping…","正在停止…"),stop,true) :
            stop ? button(finish ? w("Finish","结束") : w("Stop","停止"),stop,finish && model.busy) : "";
        items.push(`<div class="station-activity"><strong>${h(label)}</strong>${clock}
            <span role="status" title="${h(title)}">${h(title)}</span>${jump}
            ${pause && !stopping ? button(w("Pause","暂停"),"explorationPause") : ""}${action}</div>`);
    };
    const capture = model.nativeCapture,phase=captureActivity(capture,w);
    const localCapture=model.tool==="network" && model.network?.capturing && model.network.capture;
    if (phase && !(localCapture && localCapture.id===capture.id && localCapture.status===capture.status))
        add(phase.label,"network",{...phase,id:capture.id,device:capture.device,detail:capture.bundle});
    // The preview's record toggle drains pending taps before finishing.
    if (model.recording && (previewHidden || model.tool!=="recordings")) add(recordingLabel(model.draft,w),"recordings",{
        detail:w(model.draft.steps.length+" steps",model.draft.steps.length+" 步"),finish:true,stop:previewHidden ? "stopRecord" : undefined});
    const run=model.activeRun, debug=model.flowDebug, exploration=model.exploration;
    const compose=model.caseComposition;
    const ai=Object.entries(model.aiResults || {}).find(([,item])=>["running","stopping"].includes(item?.status));
    if (debug) {
        const paused=debug.status==="paused";
        const detail=paused ? [step(debug.path),w("Choose Step or Continue","请选择单步或继续")].filter(Boolean).join(" · ") :
            debug.last ? w("Last update","最近更新")+" · "+step(debug.last) : model.plan?.name;
        add(paused ? w("Debug paused","调试已暂停") : w("Debugging","断点调试"),"recordings",
            {id:debug.id,detail,stop:"flowDebugStop",stopping:debug.status==="stopping",
                clock:clock("debug:"+debug.id,w,model.runs?.find(r=>r.id===debug.id)?.time)});
    } else if (run) {
        // A receipt can be terminal even when the run is still active.
        const last=model.run?.entry?.id===run.id && model.run.steps?.at(-1);
        const receipt=last && last.path===run.step ? last : undefined;
        const outcome={completed:w("Completed","已完成"),passed:w("Passed","检查通过"),failed:w("Failed","失败"),
            unknown:w("Unconfirmed","结果未确认"),cancelled:w("Cancelled","已取消"),skipped:w("Skipped","已跳过")};
        const progress=run.step ? [step(run.step),outcome[receipt?.status]] : [];
        const detail=[...progress,run.name,!run.step && !run.stopping && w("Waiting for first result","等待首条执行结果")];
        add(run.source==="pytest" ? "pytest" : w("Replaying","回放中"),"recordings",
            {...run,detail:detail.filter(Boolean).join(" · "),stop:run.canStop ? "stopRun" : undefined,
                clock:clock("run:"+run.id,w,run.startedAt)});
    } else if (model.explorationWorking) {
        const pause = !model.explorationRetest && ["ready","running"].includes(exploration?.status);
        const retest=model.explorationRetest;
        const key=retest ? "retest:"+exploration?.id+":"+retest : pause ? "exploration:"+exploration.id : "exploration:prepare";
        const count=exploration?.steps?.length;
        const detail=model.explorationStopping ? "" : retest ? w("Checking the previous result","核对原有结果") :
            !pause ? w("Preparing exploration","准备探索") : exploration.pending ? w("Waiting for step result","等待步骤结果") :
            count ? w("Recorded steps · "+count,"已记录 "+count+" 步") : w("Preparing first step","准备首步");
        add(model.explorationRetest ? w("AI retest","AI 复测") : w("AI exploration","AI 探索"),"exploration",
            {id:pause || retest ? exploration?.id : undefined,device:pause || retest ? exploration?.device : null,
                detail,clock:clock(key,w),stop:"explorationStop",pause,stopping:model.explorationStopping});
    } else if (compose?.working || ["exploring","verifying"].includes(compose?.revisionWork?.phase)) {
        const label=compose.revisionWork?.phase==="verifying" ? w("Verifying case","核验用例") : w("Preparing case","用例处理中");
        add(label,["explore","revision"].includes(compose.mode) ? "exploration" : "recordings",
            {clock:clock("compose:"+(compose.viewId || compose.mode),w),stop:"caseComposeCancel"});
    } else if (ai) {
        const [kind,task]=ai;
        const label={exchange:w("AI request analysis","AI 请求分析"),phone:w("AI phone task","AI 手机任务"),
            diagnosis:w("AI run analysis","AI 运行分析"),check:w("AI check suggestion","AI 检查建议")}[kind];
        add(label || w("AI assistant","AI 助手"),kind==="exchange" ? "network" : kind==="phone" ? "exploration" : "recordings",
            {stop:"cancelAI",stopping:task.status==="stopping",device:kind==="phone" ? task.key : null,
                detail:aiPhase(task,w),clock:clock("ai:"+(task.id || kind),w,task.startedAt)});
    } else if (model.draft && !model.recording && !model.draft.finishing && model.tool!=="recordings") {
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

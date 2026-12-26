// The host publishes actual state changes. Keep elapsed time local so typing,
// scroll position and screen reader focus survive even very long operations.
const tasks={
    environment:["Checking the runtime","正在检查运行环境"],
    discovery:["Finding phones","正在查找设备"],
    retryDisplay:["Retrying live preview in","下次尝试恢复画面"],
    phoneCheck:["Checking the recorded action","正在核对录制操作"],
    waiting:["Next device check","下次检查设备"],
    device:["Connecting to the phone","正在连接手机"],
    disconnect:["Disconnecting","正在断开设备"],
    reconnect:["Reconnecting","正在重新连接"],
    snapshot:["Matching elements to the screen","正在匹配画面与控件"],
    observe:["Reading screen elements","正在读取屏幕控件"],
    openApp:["Opening the app","正在打开应用"],
    screenshot:["Taking a screenshot","正在截取画面"],
    action:["Waiting for the phone to respond","正在等待手机响应"],
    gesture:["Checking the action on the phone","正在核对手机操作"],
    startRecord:["Preparing the first screen","正在准备录制起始画面"],
    phoneMonitor:["Starting the phone recorder","正在启动手机录制"],
    pauseRecord:["Finishing the last actions before pausing","正在收齐暂停前的操作"],
    selectModel:["Choosing a Copilot model","正在选择 Copilot 模型"],
    resumeMonitor:["Restarting phone recording","正在重新启动手机录制"],
    resumeRecord:["Reading the screen to resume","正在重新读取画面以继续录制"],
    stopRecord:["Receiving final actions","正在接收最后几步"],
    verifying:["Checking the final screen","正在核验最终画面"],
    setRecordingMode:["Switching recording mode","正在切换录制模式"],
    discardRecord:["Closing the recording","正在关闭录制"],
    saveRecordingCase:["Preparing the recording for saving","正在整理录制步骤"],
    savePlan:["Saving the workflow","正在保存工作流"],
    caseSave:["Preparing the test case","正在整理用例"],
    chooseCaseFolder:["Choose a folder in VS Code","请在 VS Code 中选择保存目录"],
    chooseFile:["Choose a workflow in VS Code","请在 VS Code 中选择流程文件"],
    saveLocation:["Choose a save location in VS Code","请在 VS Code 中选择保存位置"],
    enterBundle:["Enter the app bundle name in VS Code","请在 VS Code 中填写应用包名"],
    enterCaseName:["Enter the case name in VS Code","请在 VS Code 中填写用例名称"],
    confirmChoice:["Confirm your choice in VS Code","请在 VS Code 对话框中确认操作"],
    run:["Preparing replay","正在准备回放"],
    runPytest:["Preparing pytest","正在准备运行 pytest"],
    openPytest:["Opening the test file","正在打开测试文件"],
    report:["Opening the run report","正在打开运行报告"],
    step:["Loading step details","正在读取步骤详情"],
    writeCase:["Writing test files","正在写入用例文件"],
    indexCase:["Updating the case library","正在更新用例库"],
    cases:["Loading the case library","正在读取用例库"],
    caseOpen:["Opening the case","正在打开用例"],
    caseTargets:["Reading available targets","正在读取可用控件"],
    caseRun:["Preparing the run","正在准备执行用例"],
    caseCompose:["Preparing test steps","正在准备用例步骤"],
    caseEdit:["Loading editable steps","正在读取可编辑步骤"],
    organize:["Organizing steps with AI","AI 正在整理步骤"],
    createPytest:["Generating pytest files","正在生成 pytest 文件"],
    problemExport:["Exporting the report","正在导出问题报告"],
    network:["Loading network data","正在读取网络数据"],
    networkNativeStart:["Starting capture","正在启动网络采集"],
    networkApply:["Applying network rules","正在应用网络规则"],
    repair:["Checking the repair","正在检查修复结果"],
    history:["Loading history","正在读取历史记录"],
    work:["Working","正在处理"]
};

function taskName(kind) {
    if (Object.hasOwn(tasks,kind)) return kind;
    if (kind?.startsWith("element")) return "observe";
    if (kind?.startsWith("case")) return "indexCase";
    if (kind?.startsWith("network")) return "network";
    if (kind?.startsWith("repair")) return "repair";
    return "work";
}

export function waitInfo(model,w,decision=false) {
    const {waitTask:task,draft,connectionPhase:phase,caseProgress:progress}=model;
    if (decision || draft?.uncertain) return;
    // These already have a task strip and explicit stop controls.
    const dedicated=model.activeRun || model.flowDebug || model.explorationWorking || model.caseComposition?.working ||
        ["exploring","verifying"].includes(model.caseComposition?.revisionWork?.phase) ||
        Object.values(model.aiResults || {}).some(item=>["running","stopping"].includes(item?.status));
    let kind,lookup=false,end;
    if (draft?.finishing) {
        kind=draft.phoneStatus==="recordingPhoneVerified" ? "chooseCaseFolder" :
            draft.phoneStatus==="recordingPhoneVerifying" ? "verifying" : "stopRecord";
    } else if (draft?.pausePhase) kind=draft.pausePhase==="pausing" ? "pauseRecord" :
        task?.stage==="resumeMonitor" ? "resumeMonitor" : "resumeRecord";
    else if (phase==="snapshot" || phase==="controls") kind=phase==="snapshot" ? phase : "observe";
    else if (task && !dedicated && task.kind!=="elementSample") kind=taskName(task.stage || task.kind);
    else if (model.recording && draft?.phoneStatus==="recordingPhoneChecking") kind="phoneCheck";
    else if (Number.isFinite(model.nextDisplayAt)) {
        kind="retryDisplay";
        end=model.nextDisplayAt;
    }
    else if (model.caseReview?.organization?.working) kind="organize";
    else if (model.networkLoading && model.tool==="network") kind="network";
    else if (model.casesLoading && model.tool==="recordings" && !draft) kind="cases";
    else if (model.discoveringDevices || phase==="waiting" || phase==="discovery" || phase==="environment") {
        lookup=true;
        end=model.nextLookupAt;
        kind=Number.isFinite(end) ? "waiting" : phase==="environment" ? phase : "discovery";
    }
    if (!kind) return;
    const manual=["chooseCaseFolder","chooseFile","saveLocation","enterBundle","enterCaseName","confirmChoice","selectModel"].includes(kind);
    const count=progress && ["cases","indexCase"].includes(kind) ? " · "+progress.done+" / "+progress.total : "";
    const hint=manual ? (kind==="chooseCaseFolder" ? w("Close the picker to cancel","关闭选择框可取消") : "") :
        lookup ? w("Check USB and debugging access","请检查 USB 连接和调试授权") :
        draft?.finishing || ["phoneMonitor","pauseRecord","resumeRecord","resumeMonitor","startRecord","gesture","action"].includes(kind) ?
            w("Wait before touching the phone","请先不要操作手机") : "";
    return {kind,label:w(...tasks[kind])+count,hint,manual,end,lookup,cancel:lookup && model.lookupCancellable,
        key:lookup ? "lookup" : task?.id || kind,start:lookup ? undefined : task?.startedAt};
}

export function timeText(now,start,end) {
    const seconds=Math.max(0,Number.isFinite(end) ? Math.ceil((end-now)/1000) : Math.floor((now-start)/1000));
    return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
}

export const waitMarkup=`<div id="station-wait" hidden>
    <span role="status"></span><time class="activity-clock" role="timer"></time>
    <small></small><button type="button" data-type="cancelDeviceLookup" hidden></button></div>`;

function setText(node,value) {
    if (node.textContent!==value) node.textContent=value;
}

export function createFeedback(doc) {
    let timer,info,word;
    const starts=new Map();
    function tick() {
        clearTimeout(timer);
        if (doc.hidden) return;
        const now=Date.now();
        let delay=Infinity;
        const visible=new Set();
        function start(key,value) {
            visible.add(key);
            if (!starts.has(key)) starts.set(key,Number.isFinite(value) ? value : now);
            return starts.get(key);
        }
        function display(node,from,to) {
            setText(node,timeText(now,from,to));
            if (!Number.isFinite(to) || to>now) delay=Math.min(delay,1000);
        }
        for (const node of doc.querySelectorAll("[data-activity-clock]")) {
            const data=node.dataset;
            display(node,start(data.activityClock,Number(data.activityStart)),Number(data.activityEnd));
        }
        const bar=doc.getElementById("station-wait");
        if (bar && !info) bar.hidden=true;
        if (bar && info) {
            const from=start(info.key,info.start), age=now-from;
            const threshold=info.manual || Number.isFinite(info.end) ? 0 : 250;
            bar.hidden=age<threshold;
            if (bar.hidden) delay=Math.min(delay,threshold-age);
            else {
                const time=bar.querySelector("time"),cancel=bar.querySelector("button");
                bar.dataset.lookup=String(info.lookup);
                bar.dataset.passive=String(info.manual || Number.isFinite(info.end));
                setText(bar.querySelector("span"),info.label);
                bar.title=[info.label,info.hint].filter(Boolean).join(" · ");
                setText(bar.querySelector("small"),info.manual || age>=2000 ? info.hint : "");
                time.hidden=info.manual;
                if (!info.manual) {
                    time.setAttribute("aria-label",Number.isFinite(info.end) ? word("Time remaining","剩余时间") : word("Elapsed time","已用时间"));
                    display(time,from,info.end);
                }
                cancel.hidden=!info.cancel;
                if (info.cancel) setText(cancel,word("Stop searching","停止查找"));
            }
        }
        for (const key of starts.keys()) if (!visible.has(key)) starts.delete(key);
        if (Number.isFinite(delay)) timer=setTimeout(tick,delay);
    }
    doc.addEventListener("visibilitychange",tick);
    return (model,w,decision)=>{
        word=w;
        info=waitInfo(model,w,decision);
        tick();
    };
}

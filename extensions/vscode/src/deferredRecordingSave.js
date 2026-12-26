"use strict";

const { safeCaseName } = require("./pytestCase");

// Only the host sees the selected URI. A request belongs to one stop, even
// when a picker returns after cancellation, another click or panel disposal.
const requests=new WeakMap();
const pickerErrors=new WeakMap();

function clear(draft) {
    if (!draft) return;
    const request=requests.get(draft);
    requests.delete(draft);
    delete draft.queuedSaveName;
    delete draft.choosingSaveFolder;
    request?.done();
}

function clean(draft) {
    return !draft.phoneWarning && !draft.uncertain && !draft.review &&
        !draft.steps.some(s=>s.capture==="pending" || s.input?.kind==="unsupported");
}

function current(bench,draft,request) {
    return bench.panel && bench.panel===request.panel && bench.state.device===request.device &&
        bench.state.tool==="recordings" && !bench.state.recording && bench.state.draft===draft &&
        request.id===draft.finishId && draft.finishing && requests.get(draft)===request;
}

async function handle(bench,vscode,message) {
    const {draft,device,tool,recording}=bench.state;
    if (!draft?.finishing || !draft.finishId || draft.finishId!==message.finishId) return;
    if (message.type==="cancelRecordingSave") {
        clear(draft);
        bench.publish();
        return;
    }
    if (message.type!=="queueRecordingSave") return;
    const name=typeof message.recordingName==="string" && message.recordingName.trim();
    if (!bench.panel || recording || tool!=="recordings" || !name || !safeCaseName(name) ||
        requests.has(draft) || !clean(draft)) return;
    if (pickerErrors.has(draft) && bench.state.error===pickerErrors.get(draft)) bench.state.error="";
    pickerErrors.delete(draft);
    const request={panel:bench.panel,device,id:draft.finishId,name};
    request.ready=new Promise(resolve=>{ request.done=resolve; });
    requests.set(draft,request);
    draft.queuedSaveName=name;
    draft.choosingSaveFolder=true;
    bench.publish();
    const zh=/^zh/i.test(bench.language);
    try {
        const [folder]=await vscode.window.showOpenDialog({
            canSelectFolders:true,canSelectFiles:false,canSelectMany:false,
            defaultUri:vscode.workspace.workspaceFolders?.[0]?.uri,
            openLabel:zh?"在此创建用例目录":"Create case here"
        }) || [];
        if (!current(bench,draft,request) || !folder || !clean(draft)) return;
        if (folder.scheme!=="file") throw new Error(zh?"请选择本机项目目录。":"Choose a local project directory.");
        request.folder=folder;
    } catch (error) {
        if (current(bench,draft,request)) {
            bench.state.error=bench.errorMessage(error);
            pickerErrors.set(draft,bench.state.error);
        }
    } finally {
        if (requests.get(draft)===request) {
            if (!request.folder) clear(draft);
            else {
                delete draft.choosingSaveFolder;
                request.done();
            }
            bench.publish();
        }
    }
}

async function take(bench,draft) {
    const request=requests.get(draft);
    if (!request || !clean(draft) || !draft.steps.length || !current(bench,draft,request)) return;
    if (!request.folder) {
        draft.phoneStatus="recordingPhoneVerified";
        bench.publish();
        await request.ready;
    }
    if (current(bench,draft,request) && clean(draft) && draft.steps.length && request.folder) return request;
}

module.exports={handle,clear,take};

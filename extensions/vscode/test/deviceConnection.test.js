"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const loadView = require("../test-support/loadWebview");
const { messagesFor } = require("../src/strings");
const { liveDeviceMarkup, phoneTaskMarkup } = require("../src/liveDeviceMarkup");

test("workbench and preview agree on device status in both languages without mistaking workflow errors for device failures", async () => {
    const { deviceConnection, recordingWorkspace } = await loadView("recordingWorkspace");
    for (const language of ["en", "zh-CN"]) {
        const t = messagesFor(language);
        const phone = {devices:["A"],device:"A"};
        for (const [kind, model, live, title] of [
            ["checking",{discoveringDevices:true},{discovering:true},t.stationCheckingDevices],
            ["setup",{deviceLookupError:"Missing tool"},{lookupError:"Missing tool"},t.stationDeviceLookupFailed],
            ["offline",{devices:[]},{},t.stationWaitingScreen],
            ["select",{devices:["A","B"]},{},t.stationFoundPhones.replace("{n}",2)],
            ["disconnected",{...phone,deviceDisconnected:true},{disconnected:true},t.liveDisconnected],
            ["preview",{...phone,previewError:"Decode failed"},{error:"Decode failed"},t.liveUnavailable],
        ]) {
            const workbench = deviceConnection(model,t);
            assert.equal(workbench.kind,kind);
            assert.equal(workbench.title,title);
            assert.deepEqual(deviceConnection({type:"state",devices:model.devices,device:model.device,...live},t),workbench);
            assert.ok(workbench.title && workbench.detail && workbench.status);
            const output = recordingWorkspace(model,t);
            assert.ok(output.includes(t.stationOfflineWork));
            assert.equal(output.includes("USB"),kind==="offline");
        }
        assert.equal(deviceConnection({...phone,error:"Workflow parse error"},t).kind,"connected");
        assert.equal(deviceConnection({devices:["A"],draft:{location:"ai"}},t).detail,t.xReviewRecording);
        for (const phase of ["environment","discovery","waiting","controls","snapshot"]) {
            const context=phase==="controls" || phase==="snapshot" ? phone : {};
            const model={...context,connectionPhase:phase};
            const result=deviceConnection(model,t);
            assert.deepEqual(deviceConnection({type:"state",...model},t),result);
            assert.ok(result.status && result.title && result.detail);
            assert.equal(recordingWorkspace(model,t).includes(t.stationRetryScheduled),phase==="waiting");
        }
        assert.equal(deviceConnection({connectionPhase:"waiting",devices:["A","B"]},t).kind,"select");
        assert.equal(deviceConnection({connectionPhase:"waiting",deviceLookupError:"Failure"},t).kind,"setup");
        assert.equal(deviceConnection({...phone,deviceDisconnected:true,connectionPhase:"controls"},t).kind,"disconnected");
    }
});

// Exercise the actual module event handlers against the IDs from the live preview
// and assistant templates. No device, VS Code instance or display stream is used.
async function previewHarness(t) {
    const messages = [], events = {};
    function node(id) {
        return {
            id, dataset:{}, handlers:{}, children:[], value:"", span:{},
            getContext:()=>({drawImage(){}}), setAttribute(name,value){ this[name]=value; }, querySelector(){ return this.span; },
            addEventListener(name,fn){ this.handlers[name]=fn; },
            replaceChildren(...children){ this.children=children; },
            focus(){ this.focused=true; },
            showPicker(){ throw new Error("Native picker unavailable"); },
        };
    }
    const ids = (liveDeviceMarkup()+phoneTaskMarkup()).matchAll(/id="([^"]+)"/g);
    const nodes = Object.fromEntries([...ids].map(([,id])=>[id,node(id)]));
    const picker = node("picker");
    global.document = {
        getElementById:id=>nodes[id], createElement:node,
        querySelector:selector=>selector==='select[data-field="device"]' ? picker : undefined,
    };
    global.window = { addEventListener(name,fn){ events[name]=fn; } };
    global.acquireVsCodeApi = ()=>({postMessage:message=>messages.push(message)});
    t.after(()=>{ delete global.document; delete global.window; delete global.acquireVsCodeApi; });
    await loadView("liveDevice");
    assert.deepEqual(messages.pop(),{channel:"live",type:"ready",recordingReview:1});
    const update=(language,changes)=>events.message({data:{type:"state",language,text:messagesFor(language),
        epoch:9,connected:false,devices:[],streaming:false,tool:"recordings",...changes}});
    return { nodes, messages, update, picker, receive:data=>events.message({data}) };
}

test("live preview", async t => {
    const preview = await previewHarness(t);
    await t.test("recovery actions use settings, retry, focus or reconnect and preserve pending AI review while disconnected",
        () => checkRecovery(preview));
    await t.test("discovery, scheduled retries and a read-only first frame report distinct connection stages",
        context=>checkStartup(context,preview));
    await t.test("recording starts with elements and supports manual mode changes before and during a recording",
        () => checkRecordingModes(preview));
    await t.test("inline recording choices are scoped to the pending request and a missed receipt is a separate decision",()=>{
        const {nodes,update,messages}=preview;
        const yes=nodes["decision-yes"], no=nodes["decision-no"], remember=nodes["decision-remember"];
        const phone={connected:true,device:"A",devices:["A"],recording:true,draftLocation:"preview",draftFormat:"controls"};
        update("zh-CN",{...phone,busy:true,decision:{id:"one",action:"Tap",issue:"recordingOverlap"}});
        assert.equal(no.focused,true);
        assert.equal(yes.disabled,false);
        remember.checked=true;
        yes.handlers.click();
        assert.deepEqual(messages.pop(),{channel:"live",type:"recordDecision",id:"one",answer:"remember"});
        update("en",{...phone,busy:true,decision:{id:"two"}});
        assert.equal(remember.checked,false);
        no.handlers.click();
        assert.deepEqual(messages.pop(),{channel:"live",type:"recordDecision",id:"two",answer:"cancel"});
        update("zh-CN",{...phone,uncertain:"lost"});
        assert.ok(nodes.record.disabled && nodes["decision-option"].hidden);
        yes.handlers.click();
        assert.deepEqual(messages.pop(),{channel:"live",type:"recordOutcome",id:"lost",happened:true});
        update("en",{...phone,draftLocation:"phone",phonePending:true,steps:4});
        assert.ok(no.hidden);
        yes.handlers.click();
        assert.deepEqual(messages.pop(),{channel:"live",type:"keepPhonePositions",epoch:9,count:4});
        update("en",phone);
        assert.ok(nodes["record-decision"].hidden);
    });
    await t.test("the history canvas scales the original tap and ignores the live phone",async context=>{
        const {nodes,update,messages,receive}=preview, canvas=nodes["recorded-frame"];
        let released=false,box;
        global.createImageBitmap=async()=>({close(){released=true;}});
        context.after(()=>{ delete global.createImageBitmap; });
        canvas.getContext=()=>({drawImage(){},strokeRect(...args){box=args;}});
        canvas.getBoundingClientRect=()=>({left:0,top:0,width:300,height:400});
        const review={id:"photo",revision:2,hasImage:true,selected:{left:20,top:20,right:40,bottom:60}};
        update("en",{review,picking:true});
        receive({type:"recordedFrame",id:"photo",width:100,height:200,mime:"image/jpeg",data:[]});
        await new Promise(setImmediate);
        assert.equal(canvas.hidden,false);
        assert.deepEqual(box,[20,20,20,40]);
        messages.length=0;
        canvas.handlers.click({clientX:40,clientY:70});
        canvas.handlers.click({clientX:100,clientY:70});
        assert.deepEqual(messages,[{type:"recordingReview",action:"point",id:"photo",revision:2,point:{x:25,y:35}}]);
        update("en",{});
        assert.ok(released && canvas.hidden);
    });
    await t.test("phone results retain the actual model independently of the next model choice", () => {
        const {nodes,update} = preview;
        const state = {connected:true, device:"A", devices:["A"], tool:"exploration", aiProvider:"copilot", copilotModel:"Next"};
        const task = {provider:"copilot", modelName:"Model <One>", status:"running", steps:[]};
        update("zh-CN",{...state, task, busy:true});
        assert.equal(nodes["task-model"].textContent,"Copilot · Model <One>");
        assert.ok(!nodes["task-model"].hidden && !nodes["task-stop"].disabled);
        update("en",{...state,aiProvider:"codex",task:{...task,status:"done"}});
        assert.equal(nodes["task-model"].textContent,"Copilot · Model <One>");
        update("en",{...state,task:{...task,provider:"codex"}});
        assert.equal(nodes["task-model"].hidden,true);
    });
    await t.test("a missing model links directly to the Copilot picker while other setup issues keep provider settings", () => {
        const {nodes,update,messages} = preview;
        const task = {provider:"copilot", providerSetup:true, modelMissing:true, status:"error", steps:[]};
        const state = {connected:true, device:"A", devices:["A"], tool:"exploration", aiProvider:"copilot",task};
        const recovery = nodes["task-provider-settings"];
        update("zh-CN",state);
        assert.equal(recovery.hidden,false);
        assert.equal(recovery.textContent,"选择 Copilot 模型");
        recovery.handlers.click();
        assert.deepEqual(messages.pop(),{type:"selectCopilotModel"});
        update("zh-CN",{...state,organizingCase:true});
        assert.ok(recovery.disabled);
        update("en",{...state,task:{...task,modelMissing:false}});
        assert.ok(!recovery.disabled);
        recovery.handlers.click();
        assert.deepEqual(messages.pop(),{type:"aiSettings"});
    });
    await t.test("a pending tap finishes in its original mode and cancellation is not reported as a sent gesture",
        context => checkGestureBoundary(context, preview));
    await t.test("only a painted image can be reused and a lost canvas requests a new frame",async context=>{
        const {nodes,messages,update,receive}=preview;
        messages.length=0;
        let decodes=0;
        global.createImageBitmap=async()=>{ decodes++;return {width:100,height:200,close(){}}; };
        context.after(()=>{ delete global.createImageBitmap; });
        const state={connected:true,device:"A",devices:["A"],streaming:true,epoch:17};
        const first={type:"frame",epoch:17,geometry:1,width:100,height:200,imageId:1};
        const next={channel:"live",type:"nextFrame",epoch:17};
        update("en",state);
        assert.deepEqual(messages.pop(),next);
        receive(first);
        await new Promise(setImmediate);
        assert.deepEqual(messages.pop(),{...next,drawnImage:1});
        receive({type:"frame",epoch:17,geometry:1,imageId:1,unchanged:true});
        assert.deepEqual(messages.pop(),{...next,drawnImage:1});
        assert.equal(decodes,1);
        assert.equal(nodes.home.disabled,false);
        receive({type:"frame",epoch:17,geometry:1,imageId:2,unchanged:true});
        assert.deepEqual(messages.pop(),next);
        assert.equal(nodes.home.disabled,true);
        receive({...first,imageId:3});
        await new Promise(setImmediate);
        assert.equal(decodes,2);
        assert.deepEqual(messages.pop(),{...next,drawnImage:3});
        nodes.screen.handlers.contextlost();
        assert.ok(nodes.home.disabled);
        receive({type:"frame",epoch:17,geometry:1,imageId:3,unchanged:true});
        assert.equal(messages.length,0);
        nodes.screen.handlers.contextrestored();
        assert.deepEqual(messages.pop(),next);
        receive({...first,imageId:4});
        await new Promise(setImmediate);
        assert.equal(nodes.home.disabled,false);
        assert.deepEqual(messages.pop(),{...next,drawnImage:4});
        update("en",{...state,epoch:18});
        assert.deepEqual(messages.pop(),{...next,epoch:18});
    });
});

async function checkStartup(t,{nodes,messages,update,receive}) {
    global.createImageBitmap=async()=>({width:100,height:200,close(){}});
    t.after(()=>{ delete global.createImageBitmap; });
    let epoch=30;
    for (const language of ["en","zh-CN"]) {
        const text=messagesFor(language);
        for (const [connectionPhase,label] of [["environment",text.stationCheckingTools],["discovery",text.stationFindingPhone]]) {
            update(language,{discovering:true,connectionPhase});
            assert.equal(nodes.status.textContent,label);
            assert.equal(nodes.status.dataset.loading,"true");
            assert.equal(nodes["empty-retry"].hidden,true);
        }
        update(language,{connectionPhase:"waiting"});
        assert.equal(nodes.status.dataset.loading,"false");
        assert.equal(nodes["empty-retry"].disabled,false);
        assert.ok(nodes["empty-detail"].textContent.includes(text.stationRetryScheduled));
        update(language,{});
        assert.ok(!nodes["empty-detail"].textContent.includes(text.stationRetryScheduled));
        const live={connected:true,device:"A",devices:["A"],streaming:true,picking:false,epoch:++epoch};
        messages.length=0;
        update(language,live);
        assert.equal(nodes.status.textContent,text.stationFirstFrame);
        assert.deepEqual(messages.pop(),{type:"nextFrame",channel:"live",epoch});
        update(language,{...live,tool:"inspect",connectionPhase:"controls"});
        assert.equal(nodes.status.textContent,text.stationLoadingElements);
        assert.equal(nodes["empty-detail"].textContent,text.stationKeepScreen);
        receive({type:"frame",epoch,geometry:1,imageId:1,width:100,height:200});
        await new Promise(setImmediate);
        assert.deepEqual(messages.pop(),{type:"nextFrame",channel:"live",epoch,drawnImage:1});
        for (const connectionPhase of ["controls","snapshot"]) {
            update(language,{...live,connectionPhase});
            assert.equal(nodes.status.textContent,connectionPhase==="controls"?text.stationLoadingElements:text.stationMatchingScreen);
            assert.equal(nodes.status.dataset.loading,"true");
            assert.equal(nodes.status.dataset.live,"false");
            assert.equal(nodes.screen.hidden,false);
            assert.equal(nodes.screen.dataset.touch,"false");
            assert.ok(nodes["phone-controls"].hidden && nodes.home.disabled && nodes.record.disabled);
            assert.ok(nodes["phone-text"].readOnly && nodes["task-read"].disabled);
            nodes.home.handlers.click();
            nodes.record.handlers.click();
            await new Promise(setImmediate);
            assert.deepEqual(messages,[]);
        }
        update(language,{...live,tool:"inspect",picking:true,streaming:false,epoch:++epoch});
        assert.equal(nodes.status.textContent,text.stationFrozenScreen);
        assert.equal(nodes.status.dataset.loading,"false");
        assert.ok(nodes.screen.hidden && nodes.empty.hidden);
        update(language,{...live,epoch:++epoch});
        receive({type:"frame",epoch,geometry:1,imageId:2,width:100,height:200});
        await new Promise(setImmediate);
        assert.equal(nodes.status.textContent,text.liveOn);
        assert.equal(nodes.screen.dataset.touch,"true");
        assert.equal(nodes.status.dataset.loading,"false");
        assert.ok(!nodes.home.disabled && !nodes.record.disabled);
    }
    messages.length=0;
    update("en",{});
}

async function checkRecovery({nodes, messages, update, picker}) {
    for (const language of ["zh-CN","en"]) {
        const show = changes => update(language,changes);
        const labels = messagesFor(language);
        show({discovering:true});
        assert.ok(nodes["empty-retry"].hidden && nodes["empty-settings"].hidden);
        show({lookupError:"HDC missing"});
        assert.equal(nodes["empty-detail"].textContent,"HDC missing");
        assert.equal(nodes["empty-settings"].textContent,labels.detectEnvironment);
        assert.equal(nodes["empty-settings"].hidden,false);
        nodes["empty-settings"].handlers.click();
        assert.deepEqual(messages.pop(),{type:"detectEnvironment"});
        show({runtimeError:"Runtime missing"});
        assert.equal(nodes["empty-settings"].textContent,labels.selectProjectRuntime);
        nodes["empty-settings"].handlers.click();
        assert.deepEqual(messages.pop(),{type:"projectRuntime"});
        show({});
        assert.equal(nodes["empty"].dataset.offline,"true");
        assert.ok(nodes["empty-settings"].hidden && !nodes["empty-retry"].hidden);
        nodes["empty-retry"].handlers.click();
        assert.deepEqual(messages.pop(),{channel:"live",type:"refresh"});
        show({devices:["A","B"]});
        assert.ok(nodes["empty-retry"].hidden && !nodes["empty-choose"].hidden);
        picker.focused=false;
        nodes["empty-choose"].handlers.click();
        assert.ok(picker.focused);
        show({devices:["A","B"],draftLocation:"preview"});
        assert.ok(nodes["empty-choose"].disabled);
        const phone = {connected:true,device:"A",devices:["A"],tool:"exploration"};
        const task = {status:"done",key:"A",goal:"Read",steps:[],pending:[{id:"previous",count:2,goal:"Open"}]};
        show({...phone,task,disconnected:true});
        assert.ok(nodes["phone-controls"].hidden && nodes["task-read"].disabled);
        assert.equal(nodes["task-reason"].textContent,labels.xReconnect);
        assert.ok(!nodes["task-pending"].hidden);
        const previous = nodes["task-pending-list"].children[0];
        assert.ok(!previous.disabled);
        previous.handlers.click();
        assert.deepEqual(messages.pop(),{channel:"live",type:"reviewTask",device:"A",id:"previous"});
        show({...phone,error:"Decode failed"});
        assert.equal(nodes["empty-detail"].textContent,"Decode failed");
        assert.ok(nodes["phone-controls"].hidden);
        assert.equal(nodes["preview-connection"].span.textContent,labels.liveReconnect);
        nodes["preview-connection"].handlers.click();
        await new Promise(setImmediate);
        assert.deepEqual(messages.pop(),{channel:"live",type:"reconnect",epoch:9});
        show({...phone,captureActive:true});
        assert.ok(nodes["preview-connection"].disabled);
        assert.equal(nodes["preview-connection"].title,labels.stationCaptureLock);
        show({...phone,picking:true});
        assert.equal(nodes["live-preview"].dataset.stage,"snapshot");
        assert.ok(nodes.empty.hidden && nodes["phone-controls"].hidden);
    }
}

async function checkRecordingModes({nodes, messages, update}) {
    const controls = nodes["record-controls-mode"], coordinates = nodes["record-coordinates-mode"];
    const click = async button => {
        button.handlers.click();
        await new Promise(setImmediate);
        return messages.pop();
    };
    for (const language of ["zh-CN","en"]) {
        const t = messagesFor(language);
        const show = fields => update(language,{connected:true,device:"A",devices:["A"],...fields});
        show();
        assert.equal(nodes["recording-mode"].hidden,false);
        assert.equal(nodes["recording-mode-label"].textContent,t.recordingMode);
        assert.equal(controls.textContent,t.recordFormatControls);
        assert.equal(coordinates.textContent,t.recordFormatCoordinates);
        assert.equal(controls["aria-pressed"],"true");
        assert.deepEqual(await click(nodes.record),{type:"startRecord",stepFormat:"controls"});
        const source=nodes["record-source"];
        assert.ok(!source.hidden && !source.disabled);
        assert.equal(nodes["record-source-preview"].textContent,t.recordFastPreview);
        source.value="preview";
        assert.deepEqual(await click(nodes.record),{type:"startRecord",stepFormat:"controls",location:"preview"});
        source.value="auto";
        const fallback = nodes["coordinate-fallback"], restore=nodes["restore-coordinate-prompts"];
        assert.ok(fallback.hidden);
        for (const draftLocation of ["auto","preview","phone"]) {
            const recording = {recording:true,draftLocation,draftFormat:"controls"};
            show({...recording,autoCoordinates:true});
            assert.ok(!fallback.hidden && !restore.disabled);
            assert.equal(controls["aria-pressed"],"true");
            assert.equal(controls.title,t.recordAutoCoordinates);
            assert.equal(restore.textContent,t.recordRestorePrompts);
            assert.deepEqual(await click(restore),{type:"restoreCoordinatePrompts"});
            show({...recording,busy:true});
            assert.ok(source.hidden);
            assert.ok(controls.disabled && coordinates.disabled);
            show(recording);
            assert.ok(fallback.hidden);
            assert.equal(controls.title,t.recordElementsHelp);
            assert.equal(nodes["recording-mode"].hidden,false);
            assert.deepEqual(await click(coordinates),{type:"setRecordingMode",stepFormat:"coordinates"});
            assert.ok(controls.disabled && coordinates.disabled);
            show({...recording,draftFormat:"coordinates",autoCoordinates:true});
            assert.ok(fallback.hidden);
            assert.equal(coordinates["aria-pressed"],"true");
            assert.deepEqual(await click(controls),{type:"setRecordingMode",stepFormat:"controls"});
        }
        show({recording:false,draftLocation:"phone",draftFormat:"coordinates"});
        assert.ok(nodes["recording-mode"].hidden);
        show();
        coordinates.handlers.click();
        show();
        assert.equal(coordinates["aria-pressed"],"true");
        assert.deepEqual(await click(nodes.record),{type:"startRecord",stepFormat:"coordinates"});
        show({recording:true,draftLocation:"preview",draftFormat:"coordinates"});
        show();
        assert.equal(controls["aria-pressed"],"true");
        show({tool:"exploration"});
        assert.ok(nodes["recording-mode"].hidden);
    }
}

async function checkGestureBoundary(t,{nodes, messages, update, receive}) {
    const canvas = nodes.screen;
    canvas.setPointerCapture = () => {};
    canvas.getBoundingClientRect = () => ({width:100,height:200,left:0,top:0});
    global.createImageBitmap = async () => ({width:100,height:200,close(){}});
    t.after(() => { delete global.createImageBitmap; });
    update("zh-CN",{connected:true,device:"A",devices:["A"],streaming:true,recording:true,
        draftLocation:"auto",draftFormat:"controls"});
    receive({type:"frame",epoch:9,geometry:1,width:100,height:200});
    await new Promise(setImmediate);
    assert.ok(!nodes.home.disabled && !nodes.recents.disabled);
    messages.length = 0;
    const tap = {clientX:30,clientY:40,button:0,pointerId:1,pointerType:"mouse",preventDefault(){}};
    canvas.handlers.pointerdown({...tap,timeStamp:10});
    canvas.handlers.pointerup({...tap,timeStamp:20});
    assert.equal(messages.length,0);
    nodes["record-coordinates-mode"].handlers.click();
    assert.equal(messages.length,1);
    assert.deepEqual(messages.pop().input,{kind:"click",x:30,y:40});
    receive({type:"gestureResult",epoch:9,cancelled:true});
    await new Promise(setImmediate);
    assert.equal(nodes["last-tap"].textContent,"");
    assert.equal(nodes.feedback.textContent,messagesFor("zh-CN").recordingSkipped);
    assert.equal(nodes.feedback.dataset.error,"false");
    assert.deepEqual(messages,[{type:"setRecordingMode",stepFormat:"coordinates"}]);
    for (const draftFormat of ["coordinates","controls"]) {
        update("zh-CN",{connected:true,device:"A",devices:["A"],streaming:true,recording:true,
            draftLocation:"preview",draftFormat});
        for (const at of [50,100]) {
            canvas.handlers.pointerdown({...tap,timeStamp:at});
            canvas.handlers.pointerup({...tap,timeStamp:at+10});
        }
        assert.equal(messages.pop().input.kind,"doubleClick");
        receive({type:"gestureResult",epoch:9});
        assert.equal(nodes["last-tap"].textContent.includes("30, 40"),draftFormat==="coordinates");
    }
}

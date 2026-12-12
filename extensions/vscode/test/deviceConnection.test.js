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
    }
});

// Exercise the actual module event handlers against the IDs from the live preview
// and assistant templates. No device, VS Code instance or display stream is used.
async function previewHarness(t) {
    const messages = [], events = {};
    function node(id) {
        return {
            id, dataset:{}, handlers:{}, children:[], value:"", span:{},
            getContext:()=>({}), setAttribute(){}, querySelector(){ return this.span; },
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
    assert.deepEqual(messages.pop(),{channel:"live",type:"ready"});
    const update=(language,changes)=>events.message({data:{type:"state",language,text:messagesFor(language),
        epoch:9,connected:false,devices:[],streaming:false,tool:"recordings",...changes}});
    return { nodes, messages, update, picker };
}

test("preview recovery actions use settings, retry, focus or reconnect and preserve pending AI review while disconnected", async t => {
    const {nodes, messages, update, picker} = await previewHarness(t);
    for (const language of ["zh-CN","en"]) {
        const show = changes => update(language,changes);
        const labels = messagesFor(language);
        show({discovering:true});
        assert.ok(nodes["empty-retry"].hidden && nodes["empty-settings"].hidden);
        show({lookupError:"HDC missing"});
        assert.equal(nodes["empty-detail"].textContent,"HDC missing");
        assert.equal(nodes["empty-settings"].textContent,labels.stationSetup);
        assert.equal(nodes["empty-settings"].hidden,false);
        nodes["empty-settings"].handlers.click();
        assert.deepEqual(messages.pop(),{type:"settings"});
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
});

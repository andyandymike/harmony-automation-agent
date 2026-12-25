"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {stageRuntime} = require("../scripts/stageRuntime");
const {findPortableRuntime} = require("../src/portableRuntime");
const {RecordingWorker} = require("../src/recordingWorker");

// Run the actual pipe, session store and dispatch checks. Replace only the phone.
const fixture = String.raw`
import sys
from pathlib import Path
sys.path[:0] = sys.argv[1:4]
import recordingWorker as w
from test_core import FakeNativeTransport
root = Path(sys.argv[4])
def log(name):
    with open(root / 'events', 'a') as f:
        print(name, file=f)
class Transport(FakeNativeTransport):
    def __init__(self):
        super().__init__()
        self.serial = 'fixture'
        self.connected = [self.serial]
        self.input_text = '测试'
    def capture_layout(self, *args, **kwargs):
        log('read')
        self.duplicate_buttons = (root / 'duplicate').exists()
        tree = super().capture_layout(*args, **kwargs)
        tree['children'].append(self.node('fixture.list','List','','[500,0][950,900]',scrollable='true'))
        return tree
    def swipe(self, *args, **kwargs):
        log('swipe')
        return super().swipe(*args, **kwargs)
    def tap(self, *args, **kwargs):
        log('tap')
        if (root / 'lost').exists():
            raise w.AgentError('REPLY_LOST', 'Unknown result.', dispatched='unknown')
        return super().tap(*args, **kwargs)
class Recording(w.Recorder):
    def __init__(self, *args):
        super().__init__(*args, transport=Transport())
w.Recorder = Recording
w.serve()
`;

async function offline(t, run) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "harmony-pipe-"));
    t.after(()=>fs.rmSync(root, {recursive:true,force:true}));
    stageRuntime(root);
    const runtime = await findPortableRuntime({extensionPath:root});
    if (!runtime) return t.skip("No compatible system Python");
    const worker = new RecordingWorker({device:"fixture",session:"test-session",
        stateDir:path.join(root,"state"),python:runtime.python}, (exe,args,opts)=>
        spawn(exe,[...args.slice(0,-1),"-c",fixture,runtime.src,path.resolve(__dirname,"../src"),
            path.resolve(__dirname,"../../../tests"),root],opts));
    const done = new Promise(resolve=>worker.child.once("close",resolve));
    t.after(async()=>{worker.close(); await done;});
    assert.equal(await worker.ready,true);
    const first = await worker.request("start");
    assert.ok(first.observation.nodes.some(n=>n.text==="测试"));
    await run(worker,()=>fs.readFileSync(path.join(root,"events"),"utf8").trim().split(/\s+/),
        flag=>fs.writeFileSync(path.join(root,flag),"1"));
}

function button(frame) {
    return {frameId:frame.frameId,ref:frame.nodes.find(n=>n.id==="fixture.increment").ref,
        locator:{type:"Button",text:"Increment"}};
}

test("each press selects and checks on one fresh frame then observes the result", t=>offline(t,async(worker,events)=>{
    const [first,second] = await Promise.all([worker.request("press",{},button),worker.request("press",{},button)]);
    assert.equal(first.action.dispatched,"acknowledged");
    assert.ok(second.observation.nodes.some(n=>n.text==="Counter: 2"));
    assert.deepEqual(events(),["read","read","tap","read","read","tap","read"]);
}));

test("the worker retains input verification and scoped scroll actions",t=>offline(t,async(worker,events)=>{
    const pick=id=>frame=>({frameId:frame.frameId,ref:frame.nodes.find(n=>n.id===id).ref,locator:{id}});
    const result=await worker.request("fill",{text:"输入测试"},pick("fixture.input"));
    assert.equal(result.inputVerification.status,"passed");
    assert.ok(result.observation.nodes.some(n=>n.text==="输入测试"));
    const scroll=await worker.request("scroll",{direction:"down"},pick("fixture.list"));
    assert.equal(scroll.action.dispatched,"acknowledged");
    assert.deepEqual(events().slice(-3),["read","swipe","read"]);
}));

test("cancelled, stale, mismatched or ambiguous picks never touch the phone", t=>offline(t,async(worker,events,flag)=>{
    assert.deepEqual(await worker.request("press",{},()=>undefined),{skipped:true});
    await assert.rejects(worker.request("press",{},()=>{throw Error("cancelled");}),/cancelled/);
    for (const change of [{ref:"other"},{frameId:"old"},{locator:{ref:"@1"}}])
        await assert.rejects(worker.request("press",{},o=>({...button(o),...change})),{code:"STALE_REF"});
    await assert.rejects(worker.request("press",{},o=>{
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1050);
        return button(o);
    }),{code:"STALE_REF",dispatched:"no"});
    flag("duplicate");
    await assert.rejects(worker.request("press",{},button),{dispatched:"no"});
    assert.equal(events().includes("tap"),false);
}));

test("lost device acknowledgements and closed pipes do not replay commands",t=>offline(t,async(worker,events,flag)=>{
    flag("lost");
    await assert.rejects(worker.request("press",{},button),{dispatched:"unknown"});
    worker.close();
    await assert.rejects(worker.request("press",{},button),{code:"RECORDING_CONNECTION_LOST"});
    assert.equal(events().filter(e=>e==="tap").length,1);
}));

test("failed interpreter launch reports unavailability before recording",async()=>{
    const worker = new RecordingWorker({python:path.join(__dirname,"missing-interpreter")});
    assert.equal(await worker.ready,false);
    assert.equal(worker.closed,true);
});

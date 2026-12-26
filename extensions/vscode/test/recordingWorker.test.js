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
import json
import re
import sys
import time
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
    def devices(self):
        return [] if (root / 'disconnected').exists() else super().devices()
    def capture_layout(self, *args, **kwargs):
        log('read')
        if self.mutations and (root / 'wait-for-preview').exists():
            deadline = time.monotonic() + 2
            while not (root / 'preview-started').exists():
                if time.monotonic() > deadline:
                    raise w.AgentError('NO_PREVIEW', 'Early notification missing.')
                time.sleep(0.01)
        if self.mutations and (root / 'read-error').exists():
            raise w.AgentError('READ_FAILED', 'No post-action observation.')
        self.duplicate_buttons = (root / 'duplicate').exists()
        tree = super().capture_layout(*args, **kwargs)
        if (root / 'disabled').exists():
            tree['attributes']['enabled'] = 'false'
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
class Hdc(w.HdcTransport):
    # Keep the bundled transport's capture and receipt parsing. Fake only
    # enumeration and the device shell, never launch an HDC process.
    def __init__(self):
        super().__init__(sys.executable)
        self.phone = Transport()
    def devices(self):
        log('devices')
        return self.phone.devices()
    def shell(self, device, args, **kwargs):
        if args[0] == 'cat':
            log('boot')
            return self.phone.boot
        if args[:3] == ['uitest','uiInput','click']:
            return self.phone.tap(device, int(args[3]), int(args[4]))
        assert args[:2] == ['sh','-c']
        boot = re.search(r'__HARMONY_BOOT_[a-f0-9]+__', args[-1])
        marker = re.search(r'__HARMONY_LAYOUT_[a-f0-9]+__', args[-1]).group()
        header = ''
        if boot:
            log('combined')
            identity = (root / 'identity').read_text() if (root / 'identity').exists() else self.phone.boot
            if not (root / 'missing-receipt').exists():
                header = boot.group() + identity + '\n'
        return header + '\n' + marker + '\n' + json.dumps(self.phone.capture_layout(device))
class Recording(w.Recorder):
    def __init__(self, *args):
        super().__init__(*args, transport=Hdc() if sys.argv[5]=='hdc' else Transport())
        self.store._owner_path = lambda device: root / 'owner.json'
w.Recorder = Recording
w.serve()
`;

async function offline(t, run, mode="fake") {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "harmony-pipe-"));
    t.after(()=>fs.rmSync(root, {recursive:true,force:true}));
    stageRuntime(root);
    const runtime = await findPortableRuntime({extensionPath:root});
    if (!runtime) return t.skip("No compatible system Python");
    const worker = new RecordingWorker({device:"fixture",session:"test-session",
        stateDir:path.join(root,"state"),python:runtime.python}, (exe,args,opts)=>
        spawn(exe,[...args.slice(0,-1),"-c",fixture,runtime.src,path.resolve(__dirname,"../src"),
            path.resolve(__dirname,"../../../tests"),root,mode],opts));
    const done = new Promise(resolve=>worker.child.once("close",resolve));
    t.after(async()=>{worker.close(); await done;});
    assert.equal(await worker.ready,true);
    const first = await worker.request("start");
    assert.ok(first.observation.nodes.some(n=>n.text==="测试"));
    await run(worker,()=>fs.readFileSync(path.join(root,"events"),"utf8").trim().split(/\s+/),
        flag=>fs.writeFileSync(path.join(root,flag),"1"),root);
}

function button(frame) {
    return {frameId:frame.frameId,ref:frame.nodes.find(n=>n.id==="fixture.increment").ref,
        locator:{type:"Button",text:"Increment"}};
}

test("recordedLayout normalizes private Unicode observations without changing live refs or contacting HDC",t=>offline(t,async(worker,events,flag,root)=>{
    const session=path.join(root,"state","sessions","test-session.json");
    const before=fs.readFileSync(session,"utf8");
    const initial=events();
    flag("disconnected");
    const text="选择\n付款方式 📱";
    const layout={attributes:{type:"root",bundleName:"fixture.app",hostWindowId:"7"},children:[
        {attributes:{type:"Button",key:"fixture.pay",text,bounds:"[10,20][90,60]",clickable:"true"}},
    ]};
    const decode=()=>worker.request("recordedLayout",{layout},()=>assert.fail("unexpected selection"));
    const {observation}=await decode();
    assert.deepEqual(Object.keys(observation).sort(),["frameId","nodes","quality"]);
    assert.equal(observation.quality.complete,true);
    assert.equal(observation.quality.truncated,false);
    assert.equal(observation.nodes.length,2);
    const [parent,child]=observation.nodes;
    assert.equal(child.parent,parent.ref);
    assert.equal(child.text,text);
    assert.equal(child.id,"fixture.pay");
    assert.equal(child.bundleName,"fixture.app");
    assert.equal(child.hostWindowId,"7");
    assert.equal(child.clickable,true);
    assert.deepEqual(child.bounds,{left:10,top:20,right:90,bottom:60});
    assert.notEqual(observation.frameId,JSON.parse(before).frame.frameId);
    const second=await decode();
    assert.notEqual(second.observation.frameId,observation.frameId);
    assert.notEqual(second.observation.nodes[1].ref,child.ref);
    assert.deepEqual(events(),initial);
    assert.equal(fs.readFileSync(session,"utf8"),before);
    assert.equal(fs.existsSync(path.join(root,"state","traces","test-session.ndjson")),false);
},"hdc"));

test("recordedLayout streams a valid UTF-8 layout over 1 MiB and keeps the next request separate",t=>offline(t,async(worker,events)=>{
    const text="测试".repeat(180000)+"尾";
    const layout={attributes:{type:"Text",text}};
    assert.ok(Buffer.byteLength(JSON.stringify(layout))>1024*1024);
    const [large,small]=await Promise.all([
        worker.request("recordedLayout",{layout}),
        worker.request("recordedLayout",{layout:{attributes:{type:"Text",text:"下一帧"}}}),
    ]);
    assert.equal(large.observation.quality.complete,true);
    assert.ok(large.observation.nodes[0].text===text);
    assert.equal(small.observation.nodes[0].text,"下一帧");
    assert.deepEqual(events(),["read"]);
}));

test("recordedLayout rejects malformed, partial, empty and oversized trees without losing the pipe",t=>offline(t,async(worker,events,flag,root)=>{
    const session=path.join(root,"state","sessions","test-session.json");
    const before=fs.readFileSync(session,"utf8");
    const initial=events();
    flag("disconnected");
    for (const layout of [null,[],{error:"private content"},{type:"root",children:[null]},
        {type:"root",children:Array(5000).fill({type:"Text"})}]) {
        await assert.rejects(worker.request("recordedLayout",{layout}),{
            code:"INVALID_LAYOUT",dispatched:"no",message:"Invalid recorded layout.",
        });
    }
    const {observation}=await worker.request("recordedLayout",{layout:{type:"Button"}});
    assert.equal(observation.nodes[0].type,"Button");
    assert.deepEqual(events(),initial);
    assert.equal(fs.readFileSync(session,"utf8"),before);
    assert.equal(fs.existsSync(path.join(root,"state","traces","test-session.ndjson")),false);
},"hdc"));

test("bundled press and preparePress check boot on their first full tree only",t=>offline(t,async(worker,events,flag,root)=>{
    const initial=["devices","boot","read"];
    assert.deepEqual(events(),initial);
    const combined=["devices","combined","read"];
    await worker.request("preparePress",{},()=>undefined);
    assert.deepEqual(events(),[...initial,...combined]);
    fs.writeFileSync(path.join(root,"identity"),"");
    const first=await worker.request("press",{},button);
    assert.equal(first.action.dispatched,"acknowledged");
    const next=await worker.request("preparePress",{},button);
    assert.equal(next.action.dispatched,"acknowledged");
    const pressed=[...combined,"tap","read"];
    assert.deepEqual(events(),[...initial,...combined,...pressed,...pressed]);
    await worker.request("start");
    assert.deepEqual(events().slice(-3),initial);
},"hdc"));

for (const command of ["press","preparePress"]) {
    test(command+" invalidates stale refs on startup identity changes and missing receipts",t=>offline(t,async(worker,events,flag,root)=>{
        const session=path.join(root,"state","sessions","test-session.json");
        const read=()=>JSON.parse(fs.readFileSync(session,"utf8"));
        const identity=path.join(root,"identity");
        const old=read();
        let choices=0;
        async function reject(code) {
            await assert.rejects(worker.request(command,{},o=>{choices++;return button(o);}),{code,dispatched:"no"});
            assert.equal(read().frameValid,false);
            assert.equal(events().includes("tap"),false);
            assert.equal(choices,0);
        }
        fs.writeFileSync(identity,"22222222-2222-2222-2222-222222222222");
        await reject("DEVICE_RESTARTED");
        assert.notEqual(read().epoch,old.epoch);
        assert.equal(read().frame,null);
        fs.writeFileSync(session,JSON.stringify({...old,bootId:null}));
        await reject("DEVICE_IDENTITY_CHANGED");
        assert.notEqual(read().epoch,old.epoch);
        assert.equal(read().frame,null);
        fs.writeFileSync(session,JSON.stringify(old));
        flag("missing-receipt");
        await reject("HDC_RESPONSE_INVALID");
        flag("disconnected");
        await reject("DEVICE_DISCONNECTED");
        assert.equal(events().at(-1),"devices");
    },"hdc"));
}

test("each press selects and checks on one fresh frame then observes the result", t=>offline(t,async(worker,events)=>{
    const [first,second] = await Promise.all([worker.request("press",{},button),worker.request("press",{},button)]);
    assert.equal(first.action.dispatched,"acknowledged");
    assert.ok(second.observation.nodes.some(n=>n.text==="Counter: 2"));
    assert.deepEqual(events(),["read","read","tap","read","read","tap","read"]);
}));

test("unclaimed preparePress leaves refs and traces intact, a claimed one uses its own single fresh tree",t=>offline(t,async(worker,events,flag,root)=>{
    const session=path.join(root,"state","sessions","test-session.json");
    const trace=path.join(root,"state","traces","test-session.ndjson");
    const original=fs.readFileSync(session,"utf8");
    let notices=0, idleFrame, claimedFrame;
    const prepare=pick=>worker.request("preparePress",{},pick,()=>notices++);
    assert.deepEqual(await prepare(o=>{idleFrame=o.frameId;}),{skipped:true});
    await assert.rejects(prepare(()=>{ throw Error("Cancelled"); }),/Cancelled/);
    assert.notEqual(idleFrame,JSON.parse(original).frame.frameId);
    assert.equal(fs.readFileSync(session,"utf8"),original);
    assert.equal(fs.existsSync(trace),false);
    assert.equal(notices,0);
    const result=await prepare(o=>{claimedFrame=o.frameId;return button(o);});
    assert.notEqual(claimedFrame,idleFrame);
    assert.equal(result.beforeFrameId,claimedFrame);
    assert.equal(result.action.dispatched,"acknowledged");
    assert.equal(notices,1);
    assert.equal(JSON.parse(fs.readFileSync(trace,"utf8")).command,"press");
    assert.equal(JSON.parse(fs.readFileSync(session,"utf8")).frame.frameId,result.afterFrameId);
    assert.deepEqual(events(),["read","read","read","read","tap","read"]);
}));

test("preparePress enforces ownership, actionability, expiry and fresh selection before dispatch",t=>offline(t,async(worker,events,flag,root)=>{
    let notices=0,old;
    const prepare=pick=>worker.request("preparePress",{},pick,()=>notices++);
    await prepare(o=>{old=button(o);});
    await assert.rejects(prepare(()=>old),{code:"STALE_REF",dispatched:"no"});
    await assert.rejects(prepare(o=>{
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1050);
        return button(o);
    }),{code:"STALE_REF",dispatched:"no"});
    flag("disabled");
    await assert.rejects(prepare(button),{code:"TARGET_NOT_ACTIONABLE",dispatched:"no"});
    flag("duplicate");
    await assert.rejects(prepare(button),{code:"TARGET_AMBIGUOUS",dispatched:"no"});
    fs.writeFileSync(path.join(root,"owner.json"),JSON.stringify({schema:"harmony-device-owner/1",session:"other"}));
    await assert.rejects(prepare(button),{code:"DEVICE_OWNED",dispatched:"no"});
    flag("disconnected");
    await assert.rejects(prepare(button),{code:"DEVICE_DISCONNECTED",dispatched:"no"});
    assert.equal(events().includes("tap"),false);
    assert.equal(notices,0);
}));

test("an uncertain prepared press is never replayed",t=>offline(t,async(worker,events,flag)=>{
    flag("lost");
    let notices=0;
    await assert.rejects(worker.request("preparePress",{},button,()=>notices++),{code:"REPLY_LOST",dispatched:"unknown"});
    assert.equal(notices,0);
    assert.deepEqual(events(),["read","read","tap"]);
}));

test("press notification can start preview before readback without resolving the job",t=>offline(t,async(worker,events,flag)=>{
    flag("wait-for-preview");
    const notices=[];
    const first=await worker.request("press",{},button,()=>{
        notices.push(events().includes("tap"));
        flag("preview-started");
        throw Error("Preview unavailable");
    });
    assert.ok(first.observation.nodes.some(n=>n.text==="Counter: 1"));
    const second=await worker.request("press",{},button,async()=>{
        notices.push(events().filter(e=>e==="tap").length===2);
        throw Error("Asynchronous preview failure");
    });
    assert.ok(second.observation.nodes.some(n=>n.text==="Counter: 2"));
    assert.deepEqual(notices,[true,true]);
    assert.deepEqual(events(),["read","read","tap","read","read","tap","read"]);
}));

test("post-press read failure remains uncertain despite preview notification",t=>offline(t,async(worker,events,flag)=>{
    flag("read-error");
    let count=0;
    await assert.rejects(worker.request("press",{},button,()=>count++),{code:"READ_FAILED",dispatched:"unknown"});
    assert.equal(count,1);
    assert.equal(events().filter(e=>e==="tap").length,1);
}));

test("the worker retains input verification and scoped scroll actions",t=>offline(t,async(worker,events)=>{
    const pick=id=>frame=>({frameId:frame.frameId,ref:frame.nodes.find(n=>n.id===id).ref,locator:{id}});
    let count=0;
    const result=await worker.request("fill",{text:"输入测试"},pick("fixture.input"),()=>count++);
    assert.equal(result.inputVerification.status,"passed");
    assert.ok(result.observation.nodes.some(n=>n.text==="输入测试"));
    const scroll=await worker.request("scroll",{direction:"down"},pick("fixture.list"),()=>count++);
    assert.equal(count,0);
    assert.equal(scroll.action.dispatched,"acknowledged");
    assert.deepEqual(events().slice(-3),["read","swipe","read"]);
}));

test("cancelled, stale, mismatched or ambiguous picks never touch the phone", t=>offline(t,async(worker,events,flag)=>{
    let count=0;
    assert.deepEqual(await worker.request("press",{},()=>undefined,()=>count++),{skipped:true});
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
    assert.equal(count,0);
}));

test("lost device acknowledgements and closed pipes do not replay commands",t=>offline(t,async(worker,events,flag)=>{
    flag("lost");
    let count=0;
    await assert.rejects(worker.request("press",{},button,()=>count++),{dispatched:"unknown"});
    assert.equal(count,0);
    worker.close();
    await assert.rejects(worker.request("press",{},button),{code:"RECORDING_CONNECTION_LOST"});
    assert.equal(events().filter(e=>e==="tap").length,1);
}));

test("failed interpreter launch reports unavailability before recording",async()=>{
    const worker = new RecordingWorker({python:path.join(__dirname,"missing-interpreter")});
    assert.equal(await worker.ready,false);
    assert.equal(worker.closed,true);
});

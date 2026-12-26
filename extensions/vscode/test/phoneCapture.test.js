"use strict";

const assert=require("node:assert/strict");
const {test}=require("node:test");
const {pageView}=require("../src/model");
const {acceptPhonePage}=require("../src/phoneRecording");
const {enqueuePhoneStep,differentEnd}=require("../src/phoneCapture");

const bundleName="example.app",abilityName="Settings";
const button={ref:"one",id:"action",type:"Button",bundleName,abilityName,hostWindowId:"1",displayId:"0",
    visible:true,enabled:true,clickable:true,bounds:{left:0,top:0,right:120,bottom:60}};
const toggle=checked=>({...button,type:"Row",checkable:true,checked});
const observation=(frameId,nodes)=>({frameId,nodes,quality:{complete:true}});
const view=(...nodes)=>pageView(observation("start",nodes),{elements:true});
const gesture=(kind="click")=>({command:"deviceGesture",input:{kind,x:25,y:25}});
const native=({bundleName,type,id,bounds})=>({bundleName,type,id,bounds});
const item=(sequence,elements=true)=>({step:gesture(),elements,
    meta:{sequence,bundleName,abilityName,layout:{index:sequence}}});
const unavailable=(sequence,node)=>({step:gesture(),control:native(node),elements:true,
    meta:{sequence,bundleName,abilityName,issue:"recordingLayoutUnavailable"}});
function start(nodes=[toggle(false)]) {
    const capture={received:0,touches:0},saved=[];
    acceptPhonePage(capture,view(...nodes),0);
    const add=(event,worker)=>enqueuePhoneStep(capture,worker,event,result=>saved.push(result));
    return {capture,saved,add};
}
const normalized=index=>({observation:observation("after"+index,[toggle(index%2===1)])});
const worker={request:(_,{layout})=>normalized(layout.index)};

test("a failed save does not drop the next queued physical event",async()=>{
    const {capture,saved,add}=start();
    const first=enqueuePhoneStep(capture,worker,item(1),()=>{throw new Error("save failed");});
    const second=add(item(2),worker);
    await assert.rejects(first,/save failed/);
    await second;
    assert.equal(saved.length,1);
    assert.equal(saved[0].before.frameId,"after1");
    assert.equal(capture.touches,2);
});

test("layout normalization is serial, uses the preceding layout and snapshots each event's mode",async()=>{
    const {capture,saved,add}=start();
    const requests=[],replies=[];
    const slow={request:(method,payload)=>new Promise(resolve=>{
        requests.push([method,payload]);
        replies.push(resolve);
    })};
    const coordinate=item(2,false);
    const first=add(item(1),slow);
    const second=add(coordinate,slow);
    coordinate.elements=true;
    const third=add(item(3),slow);
    await Promise.resolve();
    assert.equal(capture.received,3);
    assert.equal(capture.touches,0);
    assert.deepEqual(requests,[["recordedLayout",{layout:{index:1}}]]);
    replies.shift()(normalized(1));
    await first;
    assert.equal(capture.processing,third);
    assert.equal(saved[0].before.frameId,"start");
    assert.equal(saved[0].step.command,"press");
    assert.equal(requests.length,2);
    replies.shift()(normalized(2));
    await second;
    assert.deepEqual(saved[1],{step:gesture()});
    assert.equal(requests.length,3);
    replies.shift()(normalized(3));
    await capture.processing;
    assert.equal(saved[2].before.frameId,"after2");
    assert.equal(saved[2].step.command,"press");
    assert.equal(capture.page.frameId,"after3");
    assert.equal(capture.processing,undefined);
    assert.equal(capture.touches,3);
});

test("missing, broken or mispaired data breaks the chain for one more touch, then recovers",async()=>{
    for (const [bad,source] of [
        [item(1),undefined],
        [item(1),{closed:true,request:worker.request}],
        [item(1),{request:async()=>{throw new Error("invalid");}}],
        [item(1),{request:()=>({observation:{quality:{complete:true}}})}],
        [item(1),{request:()=>({observation:observation("empty",[])})}],
        [item(1),{request:()=>({observation:{...normalized(1).observation,quality:{complete:false}}})}],
        [item(1),{request:()=>({observation:{...normalized(1).observation,quality:{complete:true,truncated:true}}})}],
        [item(9),worker],
        [unavailable(9,button),worker],
        [{...item(1),meta:{sequence:1,issue:"recordingLayoutInvalid"}},worker],
    ]) {
        const {capture,saved,add}=start();
        await add(bad,source);
        assert.equal(capture.page,undefined);
        assert.equal(capture.readFailed,true);
        await add(item(2),worker);
        await add(item(3),worker);
        assert.deepEqual(saved.map(r=>r.issue),["recordingLayoutInvalid","recordingTreePending",undefined]);
        assert.deepEqual(saved.map(r=>r.step.command),["deviceGesture","deviceGesture","press"]);
        assert.equal(capture.readFailed,false);
    }
});

test("a no-layout event waits behind older frames and cannot donate a stale tree to the next touch",async()=>{
    const {saved,add}=start();
    add(item(1),worker);
    add({...unavailable(2,button),step:gesture("back")});
    add({...item(3,false),meta:{sequence:3,issue:"recordingLayoutInvalid"}});
    assert.equal(saved.length,0);
    await add(item(4),worker);
    assert.deepEqual(saved.map(r=>r.step.command),["press","back","deviceGesture","deviceGesture"]);
    assert.deepEqual(saved.map(r=>r.issue),[undefined,undefined,undefined,"recordingTreePending"]);
});

test("backpressure caps outstanding layouts and preserves every touch in input order",async()=>{
    const {capture,saved,add}=start(),decoded=[];
    for (let i=1;i<=7;i++) {
        const event=item(i);
        event.step.input.x=i;
        add(event,{request:(_,{layout})=>{
            decoded.push(layout.index);
            return normalized(layout.index);
        }});
    }
    await capture.processing;
    assert.deepEqual(decoded,[1,2,3,4]);
    assert.equal(capture.touches,7);
    assert.deepEqual(saved.slice(0,4).map(r=>r.step.command),Array(4).fill("press"));
    assert.deepEqual(saved.slice(4).map(r=>[r.step.input.x,r.issue]),[5,6,7].map(i=>[i,"recordingLayoutInvalid"]));
    assert.equal(capture.page,undefined);
    await add(item(8),worker);
    assert.equal(saved[7].issue,"recordingTreePending");
    assert.equal(capture.page.frameId,"after8");
});

test("without operation layouts W1 can verify a direct ordinary button and its bounded repeat",()=>{
    const {saved,capture,add}=start([button]);
    add(unavailable(1,button));
    add(unavailable(2,button));
    assert.deepEqual(saved.map(r=>r.step.input.target),[{bundleName,id:"action"},{bundleName,id:"action",type:"Button"}]);
    capture.evidence.at-=10000;
    capture.evidence.verifiedAt-=10000;
    add(unavailable(3,button));
    assert.equal(saved[2].issue,"recordingLayoutUnavailable");
    assert.equal(capture.evidence,undefined);
    for (const meta of [{bundleName:"other"},{abilityName:"Other"}]) {
        const run=start([button]),event=unavailable(1,button);
        Object.assign(event.meta,meta);
        run.add(event);
        assert.equal(run.saved[0].issue,"recordingLayoutUnavailable");
        assert.equal(run.capture.evidence,undefined);
    }
});

test("W1 alone cannot turn a checkbox, indirect caption or dialog press into a verified outcome",()=>{
    const text={...button,ref:"caption",type:"Text",parent:button.ref,id:"title",text:"Title",clickable:false};
    const dialog={...button,ref:"modal",type:"Dialog",id:"dialog"};
    const radio={...button,type:"Radio"};
    const child={...button,ref:"indicator",parent:button.ref,id:"indicator"};
    for (const [nodes,hit] of [
        [[toggle(false)],toggle(false)],[[radio],radio],[[button,text],text],[[button,text],button],
        [[dialog,{...button,parent:dialog.ref}],button],[[toggle(true),child],child],
    ]) {
        const {capture,saved,add}=start(nodes);
        add(unavailable(1,hit));
        assert.equal(saved[0].issue,"recordingLayoutUnavailable");
        assert.deepEqual(saved[0].step,gesture());
        assert.equal(capture.evidence,undefined);
        assert.equal(capture.page,undefined);
    }
    const old=start();
    old.add({step:gesture(),control:native(toggle(false)),elements:true});
    assert.equal(old.saved[0].step.command,"press");
});

test("end comparison detects meaningful visible app changes and ignores system chrome and incomplete pages",()=>{
    const before=view(toggle(false));
    const system={...button,ref:"clock",bundleName:"com.ohos.sceneboard",text:"12:00"};
    const hidden={...button,ref:"hidden",visible:false,text:"other"};
    for (const after of [undefined,{...view(button),complete:false},{...view(button),truncated:true},
        view({...toggle(false),ref:"new"},system,hidden)]) {
        assert.equal(differentEnd(before,after),false);
        assert.equal(differentEnd(after,before),false);
    }
    for (const changes of [{checked:true},{selected:true},{enabled:false},{text:"Changed"},{pagePath:"next"},
        {hostWindowId:"2"},{bundleName:"other"},{visible:false}])
        assert.equal(differentEnd(before,view({...toggle(false),...changes})),true);
    assert.equal(differentEnd(before,view(toggle(false),{...button,type:"Dialog",ref:"dialog"})),true);
});

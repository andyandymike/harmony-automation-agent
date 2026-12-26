"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {RecordingInspector,inspectorGeometry}=require("../src/recordingInspector");
const {LiveDevicePanel}=require("../src/liveDevicePanel");
const {pageView}=require("../src/model");

const bundle="fixture.app";
const point={x:20,y:24};
const bounds={left:10,top:12,right:70,bottom:40};
const frame={epoch:2,geometry:1,imageId:4};
const feed={...frame,width:100,height:200,device:"phone"};
const tree=()=>({frameId:"page",quality:{complete:true},nodes:[
    {type:"root",visible:true,focused:true,bundleName:bundle,hostWindowId:"7",displayId:"0",ref:"@root"},
    {type:"Button",id:"private",text:"Private value",visible:true,clickable:true,enabled:true,bounds,
        bundleName:bundle,hostWindowId:"7",displayId:"0",parent:"@root",ref:"@button"},
]});
const page=()=>pageView(tree(),{elements:true});
const header="WinId: 7\nDisplayId: 0\nIsVisible: true\nisPrivacyMode: false\nbundleName:"+bundle+"\n";
const item=(type,depth,{children=0,left=10,visible=1,clickable=1}={})=>{
    const start="  ".repeat(depth);
    return [start+"|-> "+type+" childSize:"+children,...[
        "ID: 1234","compid: private","text: Private value","accessibilityText: Private description",
        "visible: "+visible,"clickable: "+clickable,"checked: 0","top: 12.000000","left: "+left,
        "width: 60.000000","height: 28.000000",
    ].map(k=>start+(children?"  | ":"    ")+k)].join("\n")+"\n";
};
const root=item("root",1,{children:1,clickable:0});
const screen=header+root+item("Button",2);
const modal=header+item("root",1,{children:2,clickable:0})+item("Button",2)+
    item("Dialog",2,{children:1})+item("Button",3,{left:12});
const parse=text=>inspectorGeometry(text,{id:"7",bundle,width:100,height:200});
const next=()=>new Promise(setImmediate);

test("only visible geometry from the right window and the front dialog survives",()=>{
    assert.deepEqual(parse(screen.replaceAll("\n","\r\n")),{dialog:false,boxes:[bounds]});
    assert.deepEqual(parse(modal),{dialog:true,boxes:[{...bounds,left:12,right:72}]});
    assert.deepEqual(parse(header+root+item("Page",2,{children:1,visible:0})+item("Button",3)).boxes,[]);
    assert.deepEqual(parse(header+root+item("Button",2,{left:90})).boxes,[]);
    for (const bad of [
        "", "unknown command", screen.replace(bundle,"other.app"), screen.replace("WinId: 7","WinId: 8"),
        screen.replace("DisplayId: 0","DisplayId: 1"),screen.replace("IsVisible: true","IsVisible: false"),
        screen.replace("isPrivacyMode: false","isPrivacyMode: true"), header+root,
        screen+item("root",1),screen.replace("childSize:1","childSize:2"),modal.replace("Button","Dialog"),
        "x".repeat(2*1024*1024)+screen,
    ]) assert.equal(parse(bad),undefined);
});

test("only an observed focused window can start a read, never a selector supplied by a hover",async()=>{
    const calls=[];
    const hints=new RecordingInspector(async input=>{calls.push(input);return screen;});
    for (const edit of [
        p=>p.complete=false, p=>p.truncated=true, p=>p.nodes[0].attributes.hostWindowId="7; other",
        p=>p.nodes[0].attributes.focused=false, p=>p.nodes[0].attributes.displayId="1",
        p=>p.nodes.push(p.nodes[0]), p=>p.nodes[0].bundle="com.ohos.sceneboard",
    ]) {
        const p=page();
        edit(p);
        assert.equal(hints.lookup({page:p,feed,point}),undefined);
    }
    assert.equal(calls.length,0);
    const result=await hints.lookup({page:page(),feed,point,hdcPath:"hdc"});
    assert.deepEqual(result,{status:"candidate",bounds});
    assert.equal(calls.length,1);
    assert.deepEqual(calls[0],{id:"7",device:"phone",hdcPath:"hdc",signal:calls[0].signal});
});

test("lookups share one sample, reject overlapping targets, back off and cancel outstanding reads",async t=>{
    let at=1000,reads=0,signal;
    t.mock.method(performance,"now",()=>at);
    const hints=new RecordingInspector(async input=>{
        reads++;
        signal=input.signal;
        if (reads===1) return header+item("root",1,{children:2,clickable:0})+item("Button",2)+item("Button",2);
        if (reads===2) throw Error("unavailable");
        return screen;
    });
    const current={page:page(),feed:{...feed},point};
    assert.equal(await hints.lookup(current),undefined);
    assert.equal(await hints.lookup(current),undefined);
    assert.equal(reads,1);
    current.feed.imageId++;
    assert.equal(hints.lookup(current),undefined);
    at+=500;
    assert.equal(await hints.lookup(current),undefined);
    assert.equal(reads,2);
    at+=1000;
    current.feed.imageId++;
    assert.equal(hints.lookup(current),undefined);
    assert.equal(reads,2);
    at+=30000;
    const read=hints.lookup(current);
    await Promise.resolve();
    assert.equal(reads,3);
    hints.cancel();
    assert(signal.aborted);
    assert.equal(await read,undefined);
});

function harness(t,{paired=false,location="preview",enabled=true,read=()=>screen}={}) {
    const messages=[],calls=[],workerCalls=[];
    const draft={location,stepFormat:"controls",steps:[]};
    const state={recording:true,draft,device:"phone",devices:["phone"],aiResults:{}};
    const worker={device:state.device,request(command,fields,choose){
        workerCalls.push(command);
        return new Promise(done=>{
            this.pending=true;
            this.deliver=observation=>{
                this.pending=false;
                assert.equal(choose(observation),undefined);
                done({skipped:true});
            };
        });
    }};
    const bench={state,recordingWorker:worker,recordingControls:true,text:{},config:{get:key=>
        key==="recordingInspectorHints" ? enabled : "hdc"},sendLiveGesture(){assert.fail("Unexpected dispatch")}};
    const live=new LiveDevicePanel(bench,{visible:true,webview:{postMessage:m=>messages.push(m)}});
    live.ready=true;
    live.sync();
    live.inspectorHints=new RecordingInspector(opts=>{calls.push(opts);return read()});
    Object.assign(live.feed,{geometry:1,imageId:4,width:100,height:200});
    const source=page();
    if (location==="auto") bench.capture={page:source};
    else state.page=source;
    if (paired) live.pairControls(source,live.screenRevision);
    const hover=(extra={})=>live.receive({type:"hoverTarget",...frame,epoch:live.feed.epoch,point,hoverId:1,userMove:true,...extra});
    t.after(()=>live.stop());
    const replies=()=>messages.filter(m=>m.type==="hoverResult");
    return {state,live,bench,worker,workerCalls,calls,hover,replies};
}

test("an unpaired hover gives only a provisional outline, then the worker supplies the verified result",async t=>{
    const {live,worker,workerCalls,hover,calls,replies}=harness(t);
    await hover();
    await hover({hoverId:2,point:{x:21,y:25}});
    await next();
    assert.equal(calls.length,1);
    assert.deepEqual(workerCalls,["preparePress"]);
    assert.equal(live.feed.hover,undefined);
    assert.equal(live.feed.controls,undefined);
    assert.ok(!live.feed.warm.page);
    assert.equal(live.feed.lookup,undefined);
    const last=replies().at(-1);
    assert.deepEqual(last,{type:"hoverResult",...frame,epoch:live.feed.epoch,hoverId:2,status:"candidate",bounds});
    worker.deliver(tree());
    assert.equal(replies().at(-1).status,"element");
    assert(!JSON.stringify(replies()).includes("private"));
});

test("automatic mode can hint without competing for UiTest",async t=>{
    const {live,workerCalls,hover,calls,replies}=harness(t,{location:"auto"});
    await hover({userMove:false});
    assert.equal(calls.length,0);
    await hover({hoverId:2});
    await next();
    assert.deepEqual(workerCalls,[]);
    assert.equal(calls.length,1);
    assert.equal(replies().at(-1).status,"candidate");
    assert.equal(live.feed.warm,undefined);
    assert.equal(live.feed.hover,undefined);
});

test("a paired image is immediate, a later changed dialog withdraws the highlight without altering tap state",async t=>{
    const {live,hover,calls,replies,worker}=harness(t,{paired:true,read:()=>modal});
    const paired=live.feed.controls;
    await hover();
    assert.equal(replies().at(-1).status,"element");
    assert.equal(calls.length,0);
    paired.pairedAt-=1200;
    await hover({hoverId:2});
    await next();
    assert.equal(calls.length,1);
    assert.equal(replies().at(-1).status,"changed");
    assert.equal(replies().at(-1).bounds,undefined);
    assert.equal(live.feed.controls,paired);
    assert.equal(live.feed.lookup,undefined);
    worker.deliver(tree());
    assert.equal(replies().at(-1).status,"element");
});

test("the independent lookup can be disabled and cannot delay worker preparation",async t=>{
    const {worker,workerCalls,hover,calls,replies}=harness(t,{enabled:false});
    await hover();
    assert.deepEqual(workerCalls,["preparePress"]);
    assert.equal(calls.length,0);
    worker.deliver(tree());
    assert.deepEqual(replies().map(r=>r.status),["preparing","element"]);
});

for (const scenario of ["image","draft","device","busy","stop","worker wins","hidden","mode"]) {
    test("late inspector output is dropped after "+scenario,async t=>{
        let resolve;
        const {live,state,hover,replies,worker}=harness(t,{read:()=>new Promise(done=>{resolve=done})});
        await hover();
        if (scenario==="image") live.feed.imageId++;
        if (scenario==="draft") state.draft={...state.draft};
        if (scenario==="device") state.device="new";
        if (scenario==="busy") state.busy=true;
        if (scenario==="stop") await live.stop();
        if (scenario==="worker wins") worker.deliver(tree());
        if (scenario==="hidden") live.panel.visible=false;
        if (scenario==="mode") state.draft.location="phone";
        const count=replies().length;
        resolve(modal);
        await next();
        assert.equal(replies().length,count);
    });
}

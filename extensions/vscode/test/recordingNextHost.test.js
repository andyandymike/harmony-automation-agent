"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {LiveDevicePanel}=require("../src/liveDevicePanel");

// Keep the first worker request pending while the real panel reads images.
// An early tap is an intent tied to one gesture and image, never a queue.
function setup(t) {
    let now=1000, resolve;
    t.mock.method(performance,"now",()=>now);
    const messages=[], calls=[];
    const draft={location:"preview",stepFormat:"controls",steps:[]};
    const state={device:"phone",devices:["phone"],aiResults:{},recording:true,draft};
    const bench={state,recordingControls:true,text:{recordingScreenChanged:"stale",deviceBusy:"busy"},
        errorMessage:e=>e.message,perform:async fn=>fn(),observe:async()=>{},
        sendLiveGesture(...args){
            calls.push({input:args[1],pipeline:args.at(-1)});
            if (calls.length===1) return new Promise(done=>{resolve=done;});
            return Promise.resolve();
        }};
    const live=new LiveDevicePanel(bench,{visible:true,webview:{postMessage:m=>messages.push(m)}});
    live.ready=true;
    live.sync();
    t.after(async()=>{resolve?.("closed");await live.stop();});
    const feed=live.feed;
    Object.assign(feed,{geometry:1,imageId:1,width:400,height:800});
    live.latestScreen=Buffer.from([1]);
    const display={async close(){},async drain(){},async nextFrame(){
        return {data:Buffer.from([this.value]),width:400,height:800,mime:"image/jpeg"};
    }};
    feed.opening=Promise.resolve(display);
    const first={epoch:feed.epoch,geometry:1,imageId:1,gestureId:9,input:{kind:"click",x:25,y:40}};
    const pending=live.gesture(first);
    assert.equal(calls.length,1);
    const stage=calls[0].pipeline.progress;
    stage("executing");
    const read=async(value,start=now+10)=>{
        display.value=value;
        display.deliveredStart=start;
        now+=220;
        await live.receive({type:"nextFrame",epoch:feed.epoch,drawnImage:feed.imageId});
        const frame=messages.at(-1);
        assert.equal(frame.type,"frame");
        return frame;
    };
    const finish=async({error,steps=1,complete=true}={})=>{
        state.page={frameId:"after",complete,nodes:[]};
        for(let i=0;i<steps;i++) draft.steps.push({command:"press"});
        resolve(error);
        await pending;
        assert.equal(calls.length,1);
        return messages.at(-1);
    };
    const next=(changes={})=>live.gesture({...first,gestureId:10,afterGesture:first.gestureId,
        imageId:feed.imageId,input:{kind:"click",x:320,y:550},...changes});
    return {first,stage,read,finish,next,calls,state,advance:ms=>{now+=ms;}};
}

async function stable(t) {
    const ctx=setup(t);
    ctx.stage("acknowledged");
    const firstFrame=await ctx.read(2);
    assert.equal(firstFrame.nextTap,undefined);
    assert.equal(firstFrame.nextCandidate,ctx.first.gestureId);
    const stableFrame=await ctx.read(2);
    assert.equal(stableFrame.unchanged,true);
    assert.equal(stableFrame.imageId,firstFrame.imageId);
    assert.equal(stableFrame.nextTap,ctx.first.gestureId);
    return {...ctx,imageId:stableFrame.imageId};
}

test("an early click from a stable changed preview requires a fresh element check and can be claimed once",async t=>{
    const {first,imageId,finish,next,calls}=await stable(t);
    const ack=await finish();
    assert.equal(ack.gestureId,first.gestureId);
    assert.equal(ack.waitForImage,imageId);
    await next();
    assert.equal(calls.length,2);
    assert.equal(calls[1].pipeline.strict,true);
    assert.equal(calls[1].pipeline.next,true);
    assert.deepEqual(calls[1].input,{kind:"click",x:320,y:550});
    await next({gestureId:11});
    assert.equal(calls.length,2);
});

test("a nextTap hint does not let a gesture through before readback completes",async t=>{
    const {next,calls,finish}=await stable(t);
    await next();
    assert.equal(calls.length,1);
    await finish();
    assert.equal(calls.length,1);
});

test("a new image accepts feedback only until there are two matching post-ack captures",async t=>{
    const {first,stage,read,next,calls,finish}=setup(t);
    stage("acknowledged");
    const candidate=await read(2);
    assert.equal(candidate.nextCandidate,first.gestureId);
    assert.equal(candidate.nextTap,undefined);
    await next();
    assert.equal(calls.length,1);
    const different=await read(3);
    assert.equal(different.nextCandidate,first.gestureId);
    assert.equal(different.nextTap,undefined);
    const stable=await read(3);
    assert.equal(stable.nextTap,first.gestureId);
    await finish();
    await next({imageId:candidate.imageId});
    assert.equal(calls.length,1);
});

for (const scenario of ["matching","changed","incomplete","missing step","expired sample"]) {
    test("readback between captures carries only the same confirmed tap: "+scenario,async t=>{
        const {first,stage,read,next,calls,finish}=setup(t);
        stage("acknowledged");
        const candidate=await read(2);
        assert.equal(candidate.nextCandidate,first.gestureId);
        const result=await finish({complete:scenario!=="incomplete",steps:scenario==="missing step"?0:1});
        assert.equal(result.waitForImage,candidate.imageId+1);
        const redraw=await read(scenario==="changed"?3:2,scenario==="expired sample"?900:1240);
        assert.equal(redraw.imageId,result.waitForImage);
        const ok=scenario==="matching";
        assert.equal(redraw.nextTap,ok?first.gestureId:undefined);
        assert.equal(redraw.sameTapImage,ok?candidate.imageId:undefined);
        await next();
        assert.equal(calls.length,ok?2:1);
        if (ok) assert.equal(calls[1].pipeline.strict,true);
    });
}

for (const gestureId of [undefined,8,9,10.5,Number.MAX_SAFE_INTEGER+1]) {
    test("an early tap needs a new safe gesture id, rejecting "+gestureId,async t=>{
        const {next,calls,finish}=await stable(t);
        await finish();
        await next({gestureId});
        assert.equal(calls.length,1);
    });
}

for (const scenario of ["no receipt","old capture","original image","moving"]) {
    test("no early tap is offered for "+scenario,async t=>{
        const {stage,read,finish,calls}=setup(t);
        if (scenario!=="no receipt") stage("acknowledged");
        const value=scenario==="original image"?1:2;
        const initial=await read(value,scenario==="old capture"?950:1010);
        const second=await read(scenario==="moving"?3:value);
        assert.equal(initial.nextTap,undefined);
        assert.equal(second.nextTap,undefined);
        await finish();
        assert.equal(calls.length,1);
    });
}

for (const scenario of ["same position","wrong gesture","changed preview","no recorded step","failed","incomplete",
    "expired","replaced draft","uncertain","unpaired page"]) {
    test("an early tap is rejected after "+scenario,async t=>{
        const {first,finish,read,next,calls,state,advance}=await stable(t);
        await finish({steps:scenario==="no recorded step"?0:1,complete:scenario!=="incomplete",
            error:scenario==="failed"?"lost":undefined});
        if (scenario==="changed preview") await read(3);
        if (scenario==="expired") advance(2000);
        if (scenario==="replaced draft") state.draft={...state.draft};
        if (scenario==="uncertain") state.draft.uncertain=true;
        if (scenario==="unpaired page") state.page={...state.page,frameId:"another"};
        await next(scenario==="same position"?{input:first.input}:
            scenario==="wrong gesture"?{afterGesture:8}:{});
        assert.equal(calls.length,1);
    });
}

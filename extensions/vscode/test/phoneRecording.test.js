"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {pageView} = require("../src/model");
const {parseRecordLine} = require("../src/deviceRecorder");
const {acceptPhonePage,resolvePhoneStep} = require("../src/phoneRecording");

function button(id,left,attrs={}) {
    return {ref:"@"+id,id,type:"Button",bundleName:"demo",hostWindowId:"one",displayId:"0",
        visible:true,enabled:true,clickable:true,bounds:{left,top:0,right:left+40,bottom:40},...attrs};
}
const first=button("first",0), next=button("next",60);
const page=(nodes=[first,next],quality={complete:true})=>pageView({frameId:"view",nodes,quality},{elements:true});
function start(tree=page()) {
    const capture={touches:0};
    acceptPhonePage(capture,tree,0);
    return capture;
}
function tap(capture,node,fields={},elements=true) {
    const finger={X_POSI:node.bounds.left+8,Y_POSI:10,W1_ID:node.id,W1_Type:node.type,W1_BOUNDS:node.bounds,...fields};
    const {control,...step}=parseRecordLine(JSON.stringify({BUNDLE:node.bundleName,OP_TYPE:"click",
        EVENT_TYPE:"pointer",fingerNumber:1,fingerList:[finger]}),true);
    return resolvePhoneStep(capture,step,control,elements);
}

test("a phone burst keeps exact native button identities without mutating or retaining raw controls in the plan",()=>{
    const tree=page(), capture=start(tree);
    assert.deepEqual(tap(capture,first).step.input.target,{bundleName:"demo",id:"first"});
    const second=tap(capture,next);
    assert.deepEqual(second.step.input.target,{bundleName:"demo",type:"Button",id:"next"});
    assert.deepEqual(tree.nodes[1].selector,{bundleName:"demo",id:"next"});
    assert.equal(capture.page,undefined);
    // This read spans a touch. Its results can only validate later direct hits.
    acceptPhonePage(capture,page(),1);
    assert.equal(capture.page,undefined);
    assert.deepEqual(tap(capture,first).step.input.target,{bundleName:"demo",type:"Button",id:"first"});
    assert.equal(tap(capture,next,{W1_BOUNDS:undefined}).issue,"recordingTreePending");
    assert.equal(tap(capture,first).step.command,"deviceGesture");
});

test("recent frames cannot substitute for absent, changed, hidden or indirect phone targets",()=>{
    for (const [nodes,fields,other=next] of [
        [[first,next],{W1_Type:undefined}],
        [[first,next],{W1_BOUNDS:{...next.bounds,bottom:39}}],
        [[first,next],{W1_Text:"Changed"}],
        [[first,next],{W1_ID:"other"}],
        [[first,next],{}, {...next,bundleName:"foreign"}],
        [[first,{...next,editable:true}],{}],
        [[first,{...next,visible:false}],{}],
        [[first,{...next,enabled:false}],{}],
        [[first,{...next,hostWindowId:"other"}],{}],
        [[first,{...next,displayId:"other"}],{}],
        [[first,{...next,pagePath:"next"}],{}],
        [[first,next,{...next,ref:"copy",visible:false}],{}],
        [[first,next,button("cover",60)],{}],
        [[first,next,button("cover",75)],{}], // Only the replay center is covered.
        [[first,next,button("child",60,{parent:next.ref,type:"Text",id:"next",clickable:false})],{W1_Type:"Text"}],
    ]) {
        const capture=start(page(nodes));
        assert.equal(tap(capture,first).step.command,"press");
        assert.equal(tap(capture,other,fields).step.command,"deviceGesture");
    }
    const missing=start();
    tap(missing,first);
    assert.equal(tap(missing,next,{W1_ID:undefined}).issue,"recordingMissingTouch");
});

test("a stale frame, an intervening mode switch with a gesture, navigation or a failed read invalidates burst evidence",()=>{
    for (const invalidate of [
        c=>{c.evidence.at-=10000;},
        c=>tap(c,next,{},false),
        c=>resolvePhoneStep(c,{command:"deviceGesture",input:{kind:"back"}},undefined,true),
        c=>resolvePhoneStep(c,{command:"deviceGesture",input:{kind:"swipe"}},undefined,true),
        c=>acceptPhonePage(c,page([first,next],{complete:false}),0),
        c=>acceptPhonePage(c,page([{...first,hostWindowId:"changed"},next]),0),
        c=>acceptPhonePage(c,page([first,next,button("overlay",0,{type:"Dialog"})]),0),
        c=>acceptPhonePage(c,undefined,0),
    ]) {
        const capture=start();
        tap(capture,first);
        invalidate(capture);
        assert.equal(tap(capture,next).step.command,"deviceGesture");
    }
});

test("phone diagnostics distinguish a missing target, refresh lag and read failure without backfilling touches",()=>{
    const capture=start();
    assert.equal(tap(capture,first,{W1_ID:undefined}).issue,"recordingMissingTouch");
    const delayed=tap(capture,next);
    assert.equal(delayed.issue,"recordingTreePending");
    acceptPhonePage(capture,undefined,2);
    assert.equal(tap(capture,next).issue,"recordingTreeFailed");
    acceptPhonePage(capture,page(),3);
    assert.equal(tap(capture,next).step.command,"press");
    assert.equal(delayed.step.command,"deviceGesture");
});

test("after idle, only a bounded exact repeat of the most recently verified native target qualifies",()=>{
    const old=()=>start({...page(),capturedAt:new Date(Date.now()-60000).toISOString()});
    const capture=old();
    tap(capture,first);
    const {verifiedAt}=capture.evidence;
    assert.equal(tap(capture,first).step.command,"press");
    assert.equal(capture.evidence.verifiedAt,verifiedAt);
    capture.evidence.verifiedAt-=1000;
    assert.equal(tap(capture,first).issue,"recordingTreePending");
    for (const [node,fields] of [[next,{}],[first,{W1_Text:"changed"}],[first,{W1_BOUNDS:undefined}]]) {
        const paused=old();
        tap(paused,first);
        assert.equal(tap(paused,node,fields).issue,"recordingTreePending");
    }
});

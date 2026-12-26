"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {pageView}=require("../src/model");
const journal=require("../src/recordingJournal");
const {LiveDevicePanel}=require("../src/liveDevicePanel");

function fixture() {
    const page=pageView({quality:{complete:true},nodes:["Blue","Green"].map((text,i)=>({
        ref:"@"+i,type:"Button",text,visible:true,enabled:true,bundleName:"demo",clickable:true,
        bounds:{left:40*i,right:40*i+38,top:0,bottom:60}
    }))},{elements:true});
    const draft={deferred:true,steps:[]};
    const step=()=>({capture:"position",command:"deviceGesture",input:{kind:"click",x:15,y:20}});
    const photo={width:100,height:200,mime:"image/jpeg",data:Buffer.from("test-image")};
    const add=(image=photo)=>{
        const item=step();
        draft.steps.push(item);
        journal.remember(draft,item,{page,photo:image,issue:"recordingPickControl"});
    };
    const send=(action,fields={})=>journal.handleReview(draft,{action,id:draft.review?.id,revision:draft.stepRevision||0,...fields});
    return {page,draft,step,photo,add,send};
}

test("consecutive inconclusive touches share a review range, never a decision",()=>{
    const {draft,step,page,send}=fixture();
    for (const issue of ["recordingLayoutInvalid","recordingOutcomeUnclear","recordingOutcomeUnclear"]) {
        const item={...step(),capture:"pending"};
        journal.remember(draft,item,{page,issue,native:true});
        draft.steps.push(item);
    }
    send("open",{index:2});
    assert.deepEqual(draft.review.range,{first:2,last:3});
    send("keep");
    assert.deepEqual(draft.steps.map(s=>s.capture),["pending","pending","kept"]);
    send("open",{index:1});
    assert.equal(draft.review.range,undefined);
});

test("bounded history evicts images without losing the user's choices",()=>{
    for (const [count,size] of [[49,8],[3,6*1024*1024]]) {
        const {draft,photo,add,send}=fixture();
        const data=Buffer.alloc(size);
        for(let i=0;i<count;i++) add({...photo,data});
        send("open",{index:0});
        assert.ok(!draft.review.hasImage && !journal.frozenFrame(draft));
        assert.equal(draft.review.choices.length,2);
        send("close");
        send("open",{index:count-1});
        assert.equal(journal.frozenFrame(draft).data,data);
        assert.doesNotMatch(JSON.stringify(draft),/image\/jpeg|Buffer|locator/);
    }
});

test("sensitive and truncated pages cannot reveal an image even on a lost acknowledgement",()=>{
    for (const change of [
        page=>{page.truncated=true;},
        page=>{page.nodes[0].attributes.description="Password";},
        page=>{page.nodes[0].attributes.editable=true;page.nodes[0].attributes.enabled=false;},
    ]) {
        const {page,draft,step,photo,send}=fixture();
        change(page);
        journal.rememberUncertain(draft,step(),{page,photo,issue:"recordingPickControl"});
        assert.ok(journal.confirmOutcome(draft,draft.uncertain,true));
        journal.optimizeDraft(draft);
        assert.equal(draft.steps[0].capture,"position");
        send("open",{index:0});
        assert.equal(draft.review.hasImage,false);
        assert.equal(journal.frozenFrame(draft),undefined);
    }
});

test("a late click on Apply cannot restore the previous selection",()=>{
    const {draft,add,send}=fixture();
    add();
    send("open",{index:0});
    const [one,two]=draft.review.choices;
    send("select",{choice:two.id});
    send("apply",{choice:one.id});
    assert.equal(draft.review.selected,two.id);
    send("apply",{choice:two.id});
    assert.equal(draft.steps[0].input.target.text,"Green");
});

test("a phone image must remain unchanged across the tree read and subsequent display samples",()=>{
    let allowed=true;
    const live=new LiveDevicePanel({config:{get:()=>allowed}},{});
    live.reviewRecording=true;
    live.feed={samples:4,width:100,height:200};
    live.latestScreen=Buffer.from("image");
    const key=live.phoneImageKey(live.screenRevision);
    live.feed.samples=6;
    assert.equal(live.phoneImage(key),undefined);
    live.feed.samples=7;
    assert.equal(live.phoneImage(key).data,live.latestScreen);
    allowed=false;
    assert.equal(live.snapshot(),undefined);
    assert.equal(live.phoneImage(key),undefined);
    allowed=true;
    live.screenRevision=Symbol();
    assert.equal(live.phoneImage(key),undefined);
    assert.equal(live.phoneImageKey(key.revision),undefined);
});

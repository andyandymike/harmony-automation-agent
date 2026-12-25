"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const loadView=require("../test-support/loadWebview");

const en=english=>english;
const zh=(_,chinese)=>chinese;
const click=capture=>({command:"deviceGesture",input:{kind:"click",x:120,y:100},capture});
const step={command:"press",label:"Gallery",input:{target:{text:"Gallery"}}};
const info={title:"Tap",detail:"(120, 100)"};
const fixture=()=>({
    stepRevision:8,steps:[step,click("pending")],
    review:{id:"frame-1",index:1,hasImage:true,recommended:"gallery",selected:"gallery",
        choices:[{id:"gallery",label:"Gallery <button>",detail:"Row & title",bounds:{left:30}},{id:0,label:"Gallery 2"}]},
});

test("live labels explain how a step was captured without offering edits during recording",async()=>{
    const {stepBadge}=await loadView("ui/recordingReview");
    for(const [capture,text] of [["pending","待确认"],["position","按位置"],["manual","手动坐标"],
        ["kept","已保留位置"],["fixed","已改为元素"],["optimized","已优化"]]){
        const badge=stepBadge({...(capture==="fixed"||capture==="optimized"?step:click(capture)),capture},zh);
        assert.ok(badge.includes(text));
        assert.doesNotMatch(badge,/button|data-rec/);
    }
    assert.match(stepBadge(step,en),/Element/);
    assert.equal(stepBadge({command:"back",input:{}},en),"");
    assert.doesNotMatch(stepBadge(click("manual"),zh,3),/data-rec/);
    assert.match(stepBadge(click("position"),en,3),/aria-label="Review step 4 · By position"/);
    assert.match(stepBadge(click("pending"),zh,0,true),/ disabled/);
});

test("a pending touch takes priority over optional checks and blocks saving until resolved",async()=>{
    const {reviewStatus,reviewNotice}=await loadView("ui/recordingReview");
    const steps=[step,click("position"),click("manual"),click("kept"),click("pending")];
    const first=reviewStatus(steps);
    assert.deepEqual(first,{pending:1,positions:1,unsupported:false,next:4,canSave:false});
    assert.match(reviewNotice(first,zh),/检查第 5 步/);
    const remaining=reviewStatus(steps.slice(0,-1));
    assert.equal(remaining.canSave,true);
    assert.match(reviewNotice(remaining,en),/Check step 2/);
    assert.equal(reviewNotice(reviewStatus([step,click("manual"),click("kept")]),en),"");
    const blocked=reviewStatus([step,click("position"),{command:"deviceGesture",input:{kind:"unsupported"}}]);
    assert.equal(blocked.canSave,false);
    assert.doesNotMatch(reviewNotice(blocked,en),/save now/);
});

test("review uses the current selection from history and never sends raw coordinates or selectors",async()=>{
    const {reviewPanel,reviewMessage}=await loadView("ui/recordingReview");
    const draft=fixture(), render=()=>reviewPanel(draft,info,zh,false,"<untrusted>");
    const output=render();
    assert.match(output,/Gallery &lt;button&gt;/);
    assert.match(output,/Row &amp; title/);
    assert.doesNotMatch(output,/<untrusted>|data-type="action"|saveRecordingCase/);
    assert.match(output,/允许保存这次位置/);
    assert.match(output,/跳过这一步/);
    const message={type:"recordingReview",revision:8,id:"frame-1"};
    assert.deepEqual(reviewMessage(draft,{rec:"select",option:"1"}),{...message,action:"select",choice:0});
    assert.deepEqual(reviewMessage(draft,{rec:"apply",option:"1"}),{...message,action:"apply",choice:"gallery"});
    draft.review.selected=0;
    assert.deepEqual(reviewMessage(draft,{rec:"apply"}),{...message,action:"apply",choice:0});
    for(const action of ["close","skip","keep"])
        assert.deepEqual(reviewMessage(draft,{rec:action}),{...message,action});
    draft.review.noMatch=true;
    assert.equal(reviewMessage(draft,{rec:"apply"}),undefined);
    assert.match(render(),/data-rec="apply" disabled/);
    assert.doesNotMatch(render(),/aria-pressed="true"/);
    draft.review.hasImage=false;
    draft.review.choices=[];
    draft.steps[1].capture="position";
    assert.match(render(),/没有找到可唯一定位的元素/);
    assert.match(render(),/保留位置/);
    assert.doesNotMatch(render(),/data-rec="apply"|data-rec="skip"/);
    assert.equal(reviewMessage(draft,{rec:"skip"}),undefined);
});

test("review is scoped to unresolved steps, including undo after skipping the last step",async()=>{
    const {reviewMessage,undoRepair}=await loadView("ui/recordingReview");
    const draft={steps:[step,click("manual"),click("position")]};
    for(const index of ["0","1","5"]) assert.equal(reviewMessage(draft,{rec:"open",index}),undefined);
    assert.deepEqual(reviewMessage(draft,{rec:"open",index:"2"}),{type:"recordingReview",action:"open",revision:0,index:2});
    assert.equal(reviewMessage({...draft,uncertain:"token"},{rec:"open",index:"2"}),undefined);
    assert.equal(undoRepair(draft,zh,false),"");
    draft.steps=[];
    draft.canUndoRepair=true;
    draft.stepRevision=2;
    assert.match(undoRepair(draft,zh,false),/撤销修改/);
    assert.deepEqual(reviewMessage(draft,{rec:"undo"}),{type:"recordingReview",action:"undo",revision:2});
});

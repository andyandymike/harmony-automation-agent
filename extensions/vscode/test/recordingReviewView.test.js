"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const loadView=require("../test-support/loadWebview");
const {messagesFor}=require("../src/strings");
const {safeCaseName}=require("../src/pytestCase");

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

test("a finishing draft allows naming from zero steps, but only enables editing after final verification",async()=>{
    const {reviewStage,reviewMessage}=await loadView("ui/recordingReview");
    for (const w of [en,zh]) {
        const t=messagesFor(w("en","zh-CN"));
        const draft={steps:[],finishing:true,finishId:"drain-1",phoneStatus:"recordingPhoneClosing"};
        const render=(busy=true)=>reviewStage(draft,{name:'Test <draft>',dimensions:t.recordLocationPhone,w,t,busy},
            ()=>'<div id="editable-steps"></div>');
        const check=(status,busy)=>{
            const markup=render(busy);
            assert.ok(markup.includes(t.reviewTitle));
            assert.ok(markup.includes(t.counter.replace("{n}",draft.steps.length)));
            assert.ok(markup.includes(t[status]));
            assert.match(markup,/role="status" aria-atomic="true"/);
            assert.match(markup,/id="live-log-pages"[\s\S]*id="live-step-log" role="region"[^>]*tabindex="0"/);
            assert.match(markup,/id="recording-name" maxlength="70" value="Test &lt;draft&gt;"\s*>/);
            assert.match(markup,/data-queue-save="queue" data-finish-id="drain-1"/);
            for (const type of ["caseReview","savePlan","discardRecord"])
                assert.ok(markup.includes('data-type="'+type+'"'));
            for (const tag of markup.match(/<button\b[^>]*>/g))
                assert.equal(tag.includes(" disabled>"),!tag.includes("data-queue-save") || !!draft.phoneWarning);
            assert.doesNotMatch(markup,/editable-steps|data-rec=|rec-notice|Ready to save|直接保存|saveRecordingCase/);
            for (const wrong of [t.reviewEmpty,t.reviewEmptyControls,t.recordingPhoneReady,t.recordingPhoneIncomplete])
                assert.ok(!markup.includes(wrong));
        };
        check("recordingPhoneClosing");
        draft.steps.push(step);
        draft.phoneStatus="recordingPhoneReady";
        check("recordingPhoneClosing",false);
        draft.steps.push(click("pending"));
        draft.phoneStatus="recordingPhoneVerifying";
        draft.phoneWarning=true;
        check("recordingPhoneVerifying");
        assert.equal(reviewMessage(draft,{rec:"open",index:"1"}),undefined);
        delete draft.finishing;
        delete draft.phoneStatus;
        const review=render(false);
        assert.ok(review.includes(t.recordingPhoneIncomplete));
        assert.match(review,/id="editable-steps"/);
        assert.match(review,/data-rec="open" data-index="1"/);
        assert.match(review,/id="recording-save-case"[^>]* disabled>/);
        draft.steps[1].capture="kept";
        delete draft.phoneWarning;
        const ready=render(false);
        assert.match(ready,/Ready to save|可以直接保存/);
        assert.doesNotMatch(ready,/live-step-log| disabled>/);
    }
});

test("queued save reflects folder selection, completion, cancellation and late review blockers in both languages",async()=>{
    const {reviewStage}=await loadView("ui/recordingReview");
    for (const w of [en,zh]) {
        const t=messagesFor(w("en","zh-CN"));
        const draft={steps:[step],finishing:true,finishId:"finish",queuedSaveName:"测试 24",choosingSaveFolder:true};
        const render=()=>reviewStage(draft,{name:"Test name",dimensions:t.recordLocationPhone,w,t,busy:true},
            ()=>assert.fail("editor must stay locked"));
        assert.match(render(),/id="recording-name"[^>]*value="测试 24" readonly>/);
        assert.match(render(),/data-queue-save="cancel"[^>]*>(Cancel automatic save|取消自动保存)/);
        assert.ok(render().includes(w("Choose a folder in VS Code","请在 VS Code 中选择保存目录")));
        draft.phoneStatus="recordingPhoneVerified";
        assert.ok(render().includes(t.recordingPhoneVerified || w("Verification complete.","核验完成。")));
        delete draft.choosingSaveFolder;
        draft.phoneStatus="recordingPhoneVerifying";
        assert.ok(render().includes(w("Folder selected","已选好目录")));
        draft.steps.push(click("pending"));
        assert.ok(render().includes(w("Review the steps before saving","这份草稿需要人工核对")));
        assert.doesNotMatch(render(),/data-queue-save="cancel"[^>]* disabled>/);
        delete draft.queuedSaveName;
        assert.match(render(),/data-queue-save="queue"[^>]* disabled>/);
        assert.doesNotMatch(render(),/ readonly|data-queue-save="cancel"/);
        draft.steps.pop();
        assert.doesNotMatch(render(),/data-queue-save="queue"[^>]* disabled>/);
    }
});

test("queue and cancel clicks are bound to one finishing draft and never send the draft's private contents",async()=>{
    const {queueReviewClick}=await loadView("ui/recordingReview");
    const finishId="drain-1",sent=[];
    const input={value:"  核对 Payment-2026  "};
    const root={querySelector:selector=>{
        assert.equal(selector,"#recording-name");
        return input;
    }};
    const draft={steps:[],finishing:true,finishId,private:"private content"};
    const model={tool:"recordings",draft,busy:true,recording:false};
    const invoke=(queueSave,changes={},state=model)=>queueReviewClick(
        {dataset:{queueSave,finishId,...changes}},state,root,message=>sent.push(message));
    assert.equal(invoke(undefined),false);
    invoke("cancel");
    invoke("unknown");
    invoke("queue",{finishId:"old"});
    for (const change of [{finishing:false},{phoneWarning:true},{review:{}},{uncertain:"pending"},
        {steps:[click("pending")]},{steps:[{command:"deviceGesture",input:{kind:"unsupported"}}]}])
        invoke("queue",{},{...model,draft:{...draft,...change}});
    invoke("queue",{},{...model,recording:true});
    invoke("queue",{},{...model,tool:"inspect"});
    assert.deepEqual(sent,[]);
    assert.equal(invoke("queue"),true);
    assert.deepEqual(sent,[{type:"queueRecordingSave",finishId,recordingName:"核对 Payment-2026"}]);
    draft.queuedSaveName=sent[0].recordingName;
    invoke("queue");
    invoke("cancel",{finishId:"old"});
    assert.equal(sent.length,1);
    draft.phoneWarning=true;
    assert.equal(invoke("cancel"),true);
    assert.deepEqual(sent[1],{type:"cancelRecordingSave",finishId});
});

test("invalid queued names get local feedback under the same rules as case creation",async()=>{
    const {queueReviewClick}=await loadView("ui/recordingReview");
    const model={tool:"recordings",draft:{steps:[step],finishing:true,finishId:"drain"}};
    const button={dataset:{queueSave:"queue",finishId:"drain",nameError:"invalid"}};
    for (const value of [" ","../outside","NUL","com1.txt","a  b","a".repeat(71),"A.b","x".repeat(70)," 保存 1-2 "]) {
        const valid=safeCaseName(value.trim());
        let sent,shown,clear;
        const input={value,setCustomValidity(message){this.issue=message;},reportValidity(){shown=this.issue;},
            addEventListener(event,listener){assert.equal(event,"input");clear=listener;}};
        queueReviewClick(button,model,{querySelector:()=>input},message=>sent=message);
        assert.equal(sent?.recordingName,valid ? value.trim() : undefined);
        assert.equal(shown,valid ? undefined : "invalid");
        if (!valid) {
            clear();
            assert.equal(input.issue,"");
        }
    }
});

test("recording save shortcuts stay blocked through finalization and resume on the editable draft",async()=>{
    const {saveReview}=await loadView("ui/recordingReview");
    let prevented=0,clicks=0;
    const root={querySelector:selector=>{
        assert.equal(selector,"#recording-save-case");
        return {click:()=>clicks++};
    }};
    const invoke=(draft,busy=false,repeat=false)=>saveReview({repeat,preventDefault:()=>prevented++},{draft,busy},root);
    invoke({finishing:true},true);
    invoke({finishing:true});
    invoke({},true);
    invoke({review:{}});
    invoke({},false,true);
    assert.equal(clicks,0);
    invoke({});
    assert.equal(clicks,1);
    assert.equal(prevented,6);
});

test("review uses the current selection from history and never sends raw coordinates or selectors",async()=>{
    const {reviewPanel,reviewMessage}=await loadView("ui/recordingReview");
    const draft=fixture(), render=()=>reviewPanel(draft,info,zh,false,"<untrusted>");
    const output=render();
    assert.match(output,/Gallery &lt;button&gt;/);
    assert.match(output,/Row &amp; title/);
    assert.doesNotMatch(output,/<untrusted>|data-type="action"|saveRecordingCase/);
    assert.match(output,/允许保存这次位置/);
    draft.review.range={first:1,last:2};
    assert.match(render(),/第 1–2 步的结果都无法确认/);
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

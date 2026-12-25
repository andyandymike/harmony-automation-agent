"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {CaseRepair,sourceDigest}=require("../src/caseRepair");
const {runView}=require("../src/model");
const {renderReport}=require("../src/caseRunReportView");
const loadWebview=require("../test-support/loadWebview");

const check=id=>({selector:{id},property:"visible",equals:true});
function fixture(command="press") {
    const plan={version:"1",preconditions:[check("home")],goals:[check("done")],steps:[
        {command:"press",input:{target:{bundleName:"sample",id:"start"}}},
        {command,input:{target:{bundleName:"sample",id:"previous"},
            ...(command==="scroll" && {direction:"down"}),...(command==="fill" && {text:"test"})},before:[check("title")]},
        {command:"back",input:{}}]};
    const initial=JSON.stringify(plan);
    const doc={uri:{toString:()=>"file:///sample.json"},getText:()=>initial};
    const entry={id:"original",device:"phone",status:"failed",cleanup:"detached",
        plan:{name:"Sample",uri:doc.uri.toString()},sourceDigest:sourceDigest(initial)};
    const run={entry,...runView({result:{status:"failed",observation:{frameId:"failed"}},receipts:[
        {kind:"precondition",path:"preconditions[0]",status:"completed",result:{status:"passed"}},
        {kind:"command",command:"press",path:"steps[0]",status:"completed",result:{action:{dispatched:"acknowledged"}}},
        {kind:"command",command,path:"steps[1]",status:"failed",error:{code:"TARGET_NOT_FOUND",
            details:{selector:plan.steps[1].input.target,dispatched:"no"}}},
    ]})};
    const state={mode:"run",tool:"recordings",run,runs:[entry],plan:entry.plan,planDigest:entry.sourceDigest,
        device:"phone",devices:["phone"]};
    const before={frameId:"failed",quality:{complete:true},nodes:[{ref:"@1",id:"next",text:"Next",type:"Button",bundleName:"sample",
        pagePath:"pages/Start",clickable:command==="press",editable:command==="fill",scrollable:command==="scroll",
        visible:true,enabled:true,bounds:{left:0,right:100,top:0,bottom:50}}]};
    const live=structuredClone(before);
    live.frameId="live";
    live.nodes[0].ref="@4";
    const calls=[],drafts=[];
    const b={state,actionController:new AbortController(),language:"en",networks:{bindings:{}},
        reportAgent:()=>({call:async (command,params)=>{
            assert.equal(command,"inspect");
            assert.equal(params.frame_id,"failed");
            assert.equal(params.run_id,"original");
            return before;
        }}),
        readRepairObservation:async device=>{assert.equal(device,"phone");return live;},
        executePlan:async (fromRun,trial)=>{
            assert.equal(fromRun,true);
            calls.push(trial);
            const result={...entry,id:"trial",status:"passed",compositionTrial:true,resumeFrom:trial.resumeFrom};
            state.run={entry:result,status:result.status,steps:[]};
            state.runs.unshift(result);
            await repair.show(state.run);
            return result;
        },
        caseAuthoring:{beginRepair:async draft=>drafts.push(draft)},
    };
    const v={Uri:{parse:()=>doc.uri},workspace:{openTextDocument:async()=>doc},
        window:{showQuickPick:async choices=>choices[0]}};
    const repair=new CaseRepair(b,v);
    const view=()=>repair.reportState(state.run).resume;
    const send=(phase,ref,id="original")=>repair.resume.handle({phase,ref,id});
    return {b,v,run,state,plan,live,before,calls,drafts,doc,initial,view,send,resume:repair.resume};
}

for (const command of ["press","fill","scroll"]) test("resume "+command+" only after choosing and confirming, then review the full correction",async()=>{
    const {run,state,view,send,calls,drafts,doc,initial,plan}=fixture(command);
    const original=structuredClone(run);
    assert.deepEqual(view(),{id:"original",step:2});
    await send("choose");
    const {token,remaining}=view();
    assert.equal(remaining,2);
    assert.ok(token);
    assert.equal(calls.length,0);
    await Promise.all([send("continue",token),send("continue",token)]);
    assert.equal(calls.length,1);
    const trial=calls[0];
    assert.deepEqual(trial.resumeFrom,{id:"original",step:2});
    assert.equal(trial.compositionTrial,true);
    const tail=JSON.parse(trial.contents);
    const target={bundleName:"sample",id:"next",type:"Button",pagePath:"pages/Start"};
    const corrected=structuredClone(plan);
    corrected.steps[1].input.target=target;
    assert.deepEqual(tail,{...plan,steps:[{...corrected.steps[1],refresh:true},plan.steps[2]],
        preconditions:[{selector:target,property:"visible",equals:true}]});
    assert.deepEqual(run,original);
    assert.equal(state.runs[1].status,"failed");
    assert.equal(state.run.status,"completed");
    assert.equal(state.run.entry.status,"completed");
    assert.deepEqual(view(),{trial:"trial"});
    assert.equal(drafts.length,0);
    await send("draft",undefined,"trial");
    assert.deepEqual(drafts[0].plan,corrected);
    assert.equal(doc.getText(),initial);
    state.run=run;
    assert.equal(view(),undefined);
});

test("a failure at step one retains the original starting checks",async()=>{
    const {run,send,view,calls,plan}=fixture();
    run.steps.splice(1,1);
    run.steps.at(-1).path="steps[0]";
    run.steps.at(-1).selector=plan.steps[0].input.target;
    await send("choose");
    await send("continue",view().token);
    const replay=JSON.parse(calls[0].contents);
    assert.equal(replay.steps.length,plan.steps.length);
    assert.deepEqual(replay.preconditions[0],plan.preconditions[0]);
    assert.equal(replay.preconditions[1].selector.id,"next");
});

test("continuation is unavailable for uncertain dispatch, acknowledged actions and unrelated failures",async()=>{
    for (const update of [
        {dispatched:undefined},{dispatched:"unknown"},{dispatched:"acknowledged"},{status:"unknown"},
        {errorCode:"ASSERTION_TIMEOUT"},{kind:"goal"},{path:"steps[0].then[1]"},{path:"steps[3]"},{before:undefined},
    ]) {
        const {run,view,send,calls}=fixture();
        Object.assign(run.steps.at(-1),update);
        assert.equal(view(),undefined);
        await send("choose");
        assert.equal(calls.length,0);
    }
    for (const change of [
        s=>s.run.steps[1].dispatched="unknown",s=>s.run.steps[0].status="failed",s=>s.run.entry.status="unknown",
        s=>s.run.entry.repairOf="trial",s=>s.run.entry.compositionTrial=true,s=>s.run.entry.cleanup="failed",
        s=>s.run.entry.source="pytest",s=>s.device="other",s=>s.devices=[],s=>s.planDigest="changed",s=>s.draft={},
        s=>s.planSummary={controlFlow:["repeat"]},s=>s.caseBdd={steps:[{reference:{}}]},
    ]) {
        const {state,view}=fixture();
        change(state);
        assert.equal(view(),undefined);
    }
});

test("changed document, stale controls, or a changed rule group prevent execution and consume the confirmation",async()=>{
    for (const change of [
        f=>f.doc.getText=()=>f.initial+" ",f=>f.live.nodes[0].bounds.left=10,
        f=>f.live.nodes[0].bundleName="other",f=>f.live.nodes[0].pagePath="pages/Else",
        f=>f.live.nodes[0].enabled=false,f=>f.live.quality.complete=false,f=>f.live.device="other",
        f=>f.live.nodes.push({...f.live.nodes[0],type:"Dialog",id:"overlay",ref:"@5",clickable:false}),
        f=>f.live.nodes.push({...f.live.nodes[0],ref:"@5"}),f=>f.b.networks.bindings[f.state.plan.uri]={},
    ]) {
        const f=fixture();
        await f.send("choose");
        const {token}=f.view();
        change(f);
        await assert.rejects(f.send("continue",token),/differs|matching control|linear workbench/,String(change));
        assert.equal(f.view().token,undefined);
        assert.equal(f.calls.length,0);
    }
});

test("reopening the source revalidates the chosen case, including late edits and new bindings",()=>{
    const f=fixture();
    const check=()=>f.resume.requireOriginal({id:"original",step:2},f.state.plan,f.doc,f.initial);
    assert.doesNotThrow(check);
    f.doc.getText=()=>f.initial+" ";
    assert.throws(check,/changed/);
    f.doc.getText=()=>f.initial;
    f.b.networks.bindings[f.state.plan.uri]={};
    assert.throws(check,/changed/);
});

test("delivery conflicts cannot be treated as explicit non-dispatch",()=>{
    for (const action of [{dispatched:"acknowledged"},{dispatched:"unknown"},{status:"completed"}]) {
        const view=runView({receipts:[{kind:"command",status:"failed",error:{code:"TARGET_NOT_FOUND",details:{action,dispatched:"no"}}}]});
        assert.equal(view.steps[0].dispatched,"unknown");
    }
});

test("cancel, stale token and controls missing from the recorded frame cannot dispatch a command",async()=>{
    const {view,send,calls,v,before}=fixture();
    await send("choose");
    const {token}=view();
    await send("continue","forged");
    await send("continue",token);
    v.window.showQuickPick=async()=>undefined;
    await send("choose");
    assert.equal(view().token,undefined);
    before.nodes=[];
    await assert.rejects(send("choose"),/matching control/);
    assert.equal(calls.length,0);
});

test("the failure card separates picking from execution and partial runs are not reported as passing",async()=>{
    const {failureView}=await loadWebview("caseFailure");
    const {caseRunStatus}=await loadWebview("caseLibrary");
    const resume={id:"original",step:2};
    const choose=failureView({kind:"locator"},"original","en",{resume});
    assert.match(choose,/data-phase="choose"/);
    assert.doesNotMatch(choose,/data-phase="continue"/);
    const confirmed=failureView({kind:"locator"},"original","zh-CN",{resume:{...resume,label:"<Next>",token:"approved",remaining:2}});
    assert.match(confirmed,/从第 2 步继续/);
    assert.match(confirmed,/data-target="approved"/);
    assert.match(confirmed,/&lt;Next&gt;/);
    assert.doesNotMatch(failureView({kind:"page"},"original","en",{resume}),/caseResume/);
    const entry={id:"trial",plan:{name:"Demo"},status:"completed",resumeFrom:{id:"original",step:2}};
    assert.match(caseRunStatus(entry,"zh"),/第 2 步起续跑/);
    const report=renderReport({entry,steps:[]},[],0,[],"en");
    assert.match(report,/Continued from step 2/);
    assert.doesNotMatch(report,/Case passed|Run passed/);
});

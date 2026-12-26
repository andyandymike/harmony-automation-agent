"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const load=require("../test-support/loadWebview");
const zh=(_,text)=>text;

test("operation stages and late touches keep a single clock with an honest start",async()=>{
    const {waitInfo}=await load("ui/waitFeedback");
    const model={waitTask:{id:"a",kind:"stopRecord",startedAt:42},draft:{finishing:true}};
    const info=()=>waitInfo(model,zh);
    assert.equal(info().label,"正在接收最后几步");
    model.draft.phoneStatus="recordingPhoneVerifying";
    assert.equal(info().kind,"verifying");
    assert.equal(info().start,42);
    assert.equal(info().key,"a");
    model.draft.phoneStatus="recordingPhoneVerified";
    assert.ok(info().manual);
    delete model.draft;
    model.waitTask.stage="indexCase";
    model.caseProgress={done:28,total:91};
    assert.equal(info().label,"正在更新用例库 · 28 / 91");
    model.waitTask.stage="untrusted<script>";
    assert.equal(info().kind,"work");
});

test("a pending decision, a paused recording, sampling and dedicated task strips do not start another spinner",async()=>{
    const {waitInfo}=await load("ui/waitFeedback");
    const busy={waitTask:{kind:"gesture",id:"sample"}};
    assert.equal(waitInfo(busy,zh,true),undefined);
    assert.equal(waitInfo({draft:{paused:true}},zh),undefined);
    for (const part of [{draft:{uncertain:{}}},{activeRun:{}},{flowDebug:{}},{explorationWorking:true},
        {caseComposition:{working:true}},{aiResults:{phone:{status:"running"}}},{waitTask:{kind:"elementSample"}}])
        assert.equal(waitInfo({...busy,...part},zh),undefined);
    assert.equal(waitInfo({draft:{pausePhase:"resuming"},waitTask:{stage:"resumeMonitor"}},zh).kind,"resumeMonitor");
    assert.equal(waitInfo({draft:{pausePhase:"pausing"}},zh).kind,"pauseRecord");
});

test("discovery distinguishes scheduled retries from actual reads and offers cancellation only when available",async()=>{
    const {waitInfo,timeText}=await load("ui/waitFeedback");
    const waiting={connectionPhase:"waiting",nextLookupAt:8800,lookupCancellable:true};
    const info=waitInfo(waiting,zh);
    assert.ok(info.cancel);
    assert.equal(info.label,"下次检查设备");
    assert.equal(timeText(1,0,info.end),"0:09");
    assert.equal(timeText(9999,0,info.end),"0:00");
    assert.equal(timeText(1000,1100),"0:00");
    assert.equal(timeText(67000,1000),"1:06");
    delete waiting.nextLookupAt;
    assert.equal(waitInfo(waiting,zh).kind,"discovery");
    assert.ok(!waitInfo({...waiting,lookupCancellable:false},zh).cancel);
    assert.equal(waitInfo({connectionPhase:"controls"},zh).kind,"observe");
    assert.equal(waitInfo({connectionPhase:"snapshot"},zh).kind,"snapshot");
    assert.equal(waitInfo({nextDisplayAt:9900},zh).end,9900);
});

test("one local tick updates timers without rebuilding content, hidden and idle pages stop ticking",async t=>{
    const {createFeedback}=await load("ui/waitFeedback");
    t.mock.timers.enable({apis:["Date","setTimeout"],now:1000});
    const nodes={span:{},time:{setAttribute(){}},small:{},button:{}};
    const bar={dataset:{},querySelector:key=>nodes[key]};
    let clocks=[],calls=0,visibility;
    const doc={hidden:false,querySelectorAll(){calls++;return clocks;},getElementById(){return bar;},
        addEventListener(event,cb){assert.equal(event,"visibilitychange");visibility=cb;}};
    const render=createFeedback(doc);
    const model={waitTask:{id:"a",kind:"observe",startedAt:1000}};
    render(model,zh);
    t.mock.timers.tick(240);
    assert.ok(bar.hidden);
    render({},zh);
    let previous=calls;
    t.mock.timers.tick(1000);
    assert.equal(calls,previous);
    render(model,zh);
    assert.equal(nodes.time.textContent,"0:01");
    assert.equal(nodes.span.textContent,"正在读取屏幕控件");
    clocks=[{dataset:{activityClock:"ai:1"}},{dataset:{activityClock:"capture:1",activityEnd:"6200"}}];
    render({},zh);
    assert.ok(bar.hidden);
    assert.equal(clocks[1].textContent,"0:04");
    t.mock.timers.tick(1000);
    clocks[0]={dataset:{activityClock:"ai:1"}};
    render({},zh);
    assert.equal(clocks[0].textContent,"0:01");
    doc.hidden=true;
    visibility();
    previous=calls;
    t.mock.timers.tick(4000);
    assert.equal(calls,previous);
    doc.hidden=false;
    visibility();
    assert.equal(clocks[0].textContent,"0:05");
    assert.equal(clocks[1].textContent,"0:00");
    clocks=[];
    render({},zh);
    previous=calls;
    t.mock.timers.tick(4000);
    assert.equal(calls,previous);
});

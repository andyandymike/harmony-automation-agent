"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const {setTimeout:wait} = require("node:timers/promises");
const load = require("../test-support/loadWebview");
const {AgentClient} = require("../src/agent");
const {messagesFor} = require("../src/strings");

test("Copilot picker is available from settings and exploration, shows the actual model and locks during tasks",async()=>{
    const {copilotModelButton,resultModelMarkup} = await load("copilotModel");
    for (const language of ["en","zh-CN"]) {
        const t = messagesFor(language);
        const state = {aiProvider:"copilot",tool:"exploration",devices:[]};
        assert.ok(copilotModelButton(state,t).includes(t.stationSelectModel));
        assert.equal(copilotModelButton({...state,tool:"network"},t),"");
        const menu = copilotModelButton({...state,tool:"network"},t,true);
        assert.ok(menu.includes(t.stationSelectCopilotModel));
        assert.match(menu,/data-type="selectCopilotModel"/);
        for (const inMenu of [true,false]) {
            assert.equal(copilotModelButton({...state,aiProvider:"codex"},t,inMenu),"");
            assert.match(copilotModelButton({...state,busy:true},t,inMenu),/disabled/);
            assert.match(copilotModelButton({...state,explorationWorking:true},t,inMenu),/disabled/);
            assert.match(copilotModelButton({...state,caseReview:{organization:{working:true}}},t,inMenu),/disabled/);
        }
        const modelName = 'Model "custom" <v2>';
        for (const html of [copilotModelButton({...state,copilotModel:modelName},t),resultModelMarkup({provider:"copilot",modelName})]){
            assert.match(html,/Model &quot;custom&quot; &lt;v2&gt;/);
            assert.doesNotMatch(html,/<v2>/);
        }
        const running = copilotModelButton({...state,tool:"network",activeCopilotModel:"Actual",copilotModel:"Next"},t);
        assert.match(running,/disabled/);
        assert.match(running,/Actual/);
        assert.doesNotMatch(running,/Next/);
        assert.equal(resultModelMarkup({provider:"copilot"}),"");
    }
});

test("each workspace tab keeps the actual task owner and independent stop controls",async()=>{
    const {stationActivity}=await load("stationActivity");
    const word=(en,zh)=>zh;
    for (const tool of ["recordings","inspect","network","exploration"]) {
        const state={device:"A",tool};
        assert.equal(stationActivity(state,word),"");
        const render=extra=>stationActivity({...state,...extra},word);
        const run={id:"r",device:"A",name:"<checkout>",source:"pytest",canStop:true};
        const capture={id:"n",status:"recording",mode:"manual",device:"A",bundle:"example.app"};
        const both=render({activeRun:run,nativeCapture:capture,busy:true});
        assert.match(both,/pytest/);
        assert.match(both,/A · &lt;checkout&gt;/);
        assert.match(both,/A · example.app/);
        assert.match(both,/data-type="stopRun" data-id="r"/);
        assert.match(both,/data-type="networkNativeStop" data-id="n"/);
        const local=render({nativeCapture:capture,network:{capturing:true,capture}});
        assert.equal(local.includes('data-type="networkNativeStop"'),tool!=="network");
        assert.match(render({nativeCapture:capture,network:{capturing:true,capture:{...capture,id:"stale"}}}),/networkNativeStop/);
        assert.doesNotMatch(both,/disabled|<checkout>/);
        assert.doesNotMatch(render({nativeCapture:{...capture,mode:"timed"}}),/networkNativeStop/);
        assert.match(render({activeRun:{...run,canStop:false,stopping:true}}),/disabled>正在停止/);
        assert.match(render({flowDebug:{status:"paused",id:"d"}}),/data-type="flowDebugStop" data-id="d"/);
        assert.match(render({explorationWorking:true,exploration:{id:"e",status:"running"}}),/data-type="explorationPause" data-id="e"/);
        assert.doesNotMatch(render({explorationWorking:true,explorationRetest:"f",exploration:{id:"e",status:"running"}}),/explorationPause/);
        const recording={recording:true,draft:{steps:[]}};
        assert.doesNotMatch(render(recording),/data-type="stopRecord"/);
        assert.match(stationActivity({...state,...recording},word,{previewHidden:true}),/data-type="stopRecord"/);
        assert.match(render({aiResults:{phone:{status:"running"}}}),/data-type="cancelAI"/);
        assert.equal(render({aiResults:{phone:{status:"error"}},explorationWorking:false}),"");
    }
});

test("replay shows the matching receipt, session time and cancellation without claiming the next step",async()=>{
    const {stationActivity}=await load("stationActivity");
    const activeRun={id:"run-1",canStop:true,name:"Checkout",device:"phone",startedAt:1700000000123};
    const render=(step,last,id="run-1",extra={})=>stationActivity({tool:"inspect",activeRun:{...activeRun,step,...extra},
        run:{entry:{id},steps:[last]}},en=>en);
    const start=render();
    assert.match(start,/Waiting for first result/);
    assert.match(start,/data-activity-clock="run:run-1" data-activity-start="1700000000123"/);
    const path="steps[1]",done={path,status:"completed"};
    assert.match(render(path,done),/Step 2 · Completed/);
    assert.match(render(path,{path,status:"unknown"}),/Step 2 · Unconfirmed/);
    assert.doesNotMatch(render(path,done,"older"),/Completed/);
    assert.doesNotMatch(render("goals[0]",done),/Completed|Step 2/);
    assert.match(render("goals[0]",{path:"goals[0]",status:"passed"}),/Final check · Passed/);
    const stopping=render(path,{path,status:"running"},"run-1",{canStop:false,stopping:true});
    assert.match(stopping,/disabled>Stopping/);
    assert.doesNotMatch(stopping,/Step 3|Completed|data-type="stopRun"/);
});

test("the AI clock survives model waits and retry, with no prompts, model replies or user data in the strip",async()=>{
    const {stationActivity}=await load("stationActivity");
    const render=fields=>stationActivity({tool:"network",device:"other phone",aiResults:{phone:{
        key:"original",id:"job",startedAt:1900,status:"running",provider:"codex",
        goal:"private",steps:["private"],answer:"private",...fields}}},en=>en);
    for (const [fields,detail] of [
        [{waitingForModel:true},"Waiting for Codex"],[{waitingForModel:"retry"},"Retrying model request"],
        [{evidence:[{text:"private"}]},"Evidence updates · 1"],
    ]) {
        const html=render(fields);
        assert.match(html,/data-activity-clock="ai:job" data-activity-start="1900"/);
        assert.match(html,/data-type="cancelAI"/);
        assert.ok(html.includes("original · "+detail));
        assert.doesNotMatch(html,/private|other phone/);
    }
    const stopping=render({status:"stopping",waitingForModel:true});
    assert.match(stopping,/disabled>Stopping/);
    assert.doesNotMatch(stopping,/Waiting for/);
    assert.equal(render({status:"cancelled"}),"");
});

test("exploration, retest and debug use their own task identities and observed states",async()=>{
    const {stationActivity}=await load("stationActivity");
    const report={id:"session",device:"original",status:"running",createdAt:"2021-01-01",steps:[{}]};
    const render=extra=>stationActivity({tool:"inspect",explorationWorking:true,exploration:report,...extra},(en,zh)=>zh);
    const pending=render({exploration:{...report,pending:{label:"private"}}});
    assert.match(pending,/original · 等待步骤结果/);
    assert.match(pending,/data-activity-clock="exploration:session"/);
    assert.doesNotMatch(pending,/private|data-activity-start/); // A resumed report can be months old.
    assert.match(render(),/已记录 1 步/);
    const retest=render({explorationRetest:"finding"});
    assert.match(retest,/data-activity-clock="retest:session:finding"/);
    assert.doesNotMatch(retest,/explorationPause|已记录 1 步/);
    assert.doesNotMatch(render({explorationStopping:true}),/explorationPause/);
    const debug=status=>stationActivity({flowDebug:{id:"debug",status,path:"steps[1]",last:"steps[0]"},
        runs:[{id:"debug",time:"2026-01-01T00:00:00Z"}]},en=>en);
    assert.match(debug("paused"),/Step 2 · Choose Step or Continue/);
    assert.match(debug("running"),/Last update · Step 1/);
    assert.match(debug("running"),/data-activity-clock="debug:debug" data-activity-start="1767225600000"/);
    assert.doesNotMatch(debug("running"),/Step 2/);
});

test("a background recording distinguishes a pause from finishing and editable review",async()=>{
    const {stationActivity}=await load("stationActivity");
    const render=(draft,recording=true)=>stationActivity({tool:"inspect",recording,draft:{steps:[],...draft}},en=>en);
    assert.match(render({pausePhase:"pausing"}),/Pausing recording/);
    assert.match(render({paused:true}),/Recording paused/);
    assert.match(render({paused:true,pausePhase:"resuming"}),/Resuming recording/);
    assert.equal(render({finishing:true},false),"");
    assert.match(render({},false),/Recording to review/);
});

test("only the same uniquely identified editable field can inherit in-flight replacement text",async()=>{
    const {replacementTarget}=await load("stationActivity");
    const field={ref:"old",type:"Input",bundle:"demo",selector:{id:"email"},editable:true};
    const next={...field,ref:"new"};
    const state=(...nodes)=>({device:"a",tool:"inspect",page:{complete:true,nodes}});
    const match=after=>replacementTarget(state(field),after,"old");
    assert.equal(match(state(next)),"new");
    assert.equal(match(state(next,{...next,ref:"other"})),undefined);
    assert.equal(match({...state(next),device:"b"}),undefined);
    assert.equal(match({...state(next),deviceDisconnected:true}),undefined);
    assert.equal(match({...state(next),page:{complete:false,nodes:[next]}}),undefined);
    for (const change of [{editable:false},{type:"Button"},{bundle:"other"},{selector:{id:"password"}}])
        assert.equal(match(state({...next,...change})),undefined);
});

test("cancelling a CLI run terminates the local launcher before another step and removes its request", {timeout:10000},async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),"ha-cli-stop-"));
    t.after(()=>fs.rm(dir,{force:true,recursive:true,maxRetries:3}));
    const script=path.join(dir,"fake.cjs");
    const marker=path.join(dir,"started");
    const body="const fs=require('node:fs');fs.writeFileSync("+JSON.stringify(marker)+",'ready');"+
        "setTimeout(()=>fs.writeFileSync("+JSON.stringify(marker)+",'unexpected'),1800);";
    const code=process.platform==="win32" ?
        "require('node:child_process').spawn(process.execPath,['-e',"+JSON.stringify(body)+"],{windowsHide:true,stdio:'inherit'});" : body;
    await fs.writeFile(script,code);
    const agent=new AgentClient({executable:process.execPath,prefix:[script],stateDir:dir});
    const controller=new AbortController();
    const pending=assert.rejects(agent.call("run",{},{signal:controller.signal}),{name:"AbortError"});
    for(let attempt=0;attempt<150 && !(await fs.stat(marker).catch(()=>false));attempt++) await wait(20);
    controller.abort();
    await pending;
    assert.deepEqual(await fs.readdir(path.join(dir,"requests")),[]);
    await wait(1900);
    assert.equal(await fs.readFile(marker,"utf8"),"ready");
});

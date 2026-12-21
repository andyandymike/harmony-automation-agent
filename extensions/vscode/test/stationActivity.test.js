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

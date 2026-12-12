"use strict";

const assert = require("node:assert/strict");
const {EventEmitter, getEventListeners} = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {startPytest} = require("../src/pytestCase");
const {finishPytest, loadPytestRun} = require("../src/pytestReport");
const load = require("../test-support/loadWebview");

const plan = {name:"Counter",uri:"file:///Counter/workflow.json"};
const device = "fixture-phone";
const time = "2026-12-12T01:00:00Z";

async function temporary(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(),"ha-pytest-interaction-"));
    t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:4}));
    return directory;
}

// Keep VS Code task creation, process exit, task exit and cancellation independently controllable.
async function runner(t) {
    const directory = await temporary(t);
    for (const name of ["HARMONY_ARTIFACT_DIR","HARMONY_STATE_DIR"]) {
        const old = process.env[name];
        process.env[name] = path.join(directory,name);
        t.after(()=>{ if (old === undefined) delete process.env[name]; else process.env[name]=old; });
    }
    const events = new EventEmitter(), controller = new AbortController();
    const started = Promise.withResolvers(), launched = Promise.withResolvers();
    const listen = name=>fn=>{
        events.on(name,fn);
        return {dispose:()=>events.off(name,fn)};
    };
    const errors = [], calls = [];
    const vscode = {
        workspace:{isTrusted:true,getWorkspaceFolder:()=>undefined},
        window:{showErrorMessage:message=>errors.push(message)},
        Uri:{file:name=>({toString:()=>name})}, TaskScope:{Global:1}, TaskGroup:{Test:2}, TaskRevealKind:{Never:0},
        Task:class {constructor(definition,scope,name,source,execution){Object.assign(this,{definition,execution});}},
        ProcessExecution:class {constructor(file,args,options){this.options=options;}},
        tasks:{onDidEndTaskProcess:listen("process"), onDidEndTask:listen("task"),
            executeTask(task) {
                calls.push("execute");
                started.resolve({task,terminate:()=>calls.push("terminate")});
                return launched.promise;
            }}
    };
    const bench = {state:{plan,device,devices:[device]},storage:{fsPath:directory},config:{get(){}},
        async detach(){calls.push("detach");},
        reportAgent:({pytest})=>({call:async (command,params)=>calls.push([command,params,pytest.stateDir])})};
    const run = options => startPytest(vscode,bench,{folder:directory,filename:"test_counter.py"},{
        signal:controller.signal, onRunning:()=>()=>calls.push("stop progress"),...options,
    });
    const verifyDisposed = () => {
        assert.deepEqual(events.eventNames(),[]);
        assert.equal(getEventListeners(controller.signal,"abort").length,0);
    };
    return {directory,bench,events,controller,run,calls,errors,started:started.promise,launched,verifyDisposed};
}

test("pytest refuses a missing, stale or disconnected selection before preparation and honours pre-launch stop", async t=>{
    const {bench,run,controller,calls,verifyDisposed} = await runner(t);
    bench.projectRuntime = {ready(){ calls.push("prepare"); }};
    for (const state of [{devices:[device]}, {device,devices:["another"]}, {device,devices:[device],deviceDisconnected:true}]) {
        bench.state={plan,...state};
        await assert.rejects(run(),/connect a phone/i);
    }
    bench.state={plan,device,devices:[device]};
    controller.abort();
    await assert.rejects(run(),{name:"AbortError"});
    assert.deepEqual(calls,[]);
    verifyDisposed();
});

test("a stop during VS Code launch waits for the matching exit and retains interrupted journal evidence", async t=>{
    const {run,started,launched,controller,events,calls,verifyDisposed} = await runner(t);
    const pending = run();
    const execution = await started;
    const directory = execution.task.execution.options.env.HARMONY_ARTIFACT_DIR;
    const state = process.env.HARMONY_STATE_DIR;
    const id = "be1de8d3-f621-482e-8000-a85f5643cc99";
    const journal = path.join(state,"runs",id,"run.json");
    await fs.mkdir(path.join(directory,id));
    await fs.mkdir(path.dirname(journal),{recursive:true});
    const record = {runId:id,status:"running",
        receipts:[{path:"steps[0]",kind:"command",command:"press",status:"completed",afterFrameId:"saved"}],
        activeStep:{path:"steps[1]",kind:"command",command:"press",beforeFrameId:"saved"}};
    await fs.writeFile(journal,JSON.stringify(record));
    controller.abort();
    launched.resolve(execution);
    const other = {execution:{task:{definition:{invocation:"another-task"}}},exitCode:0};
    events.emit("process",other);
    events.emit("task",other);
    await new Promise(setImmediate);
    assert.deepEqual(calls,["detach","execute","terminate"]);
    events.emit("process",{execution,exitCode:1});
    const {entry} = await pending;
    assert.deepEqual(calls,["detach","execute","terminate","stop progress",["detach",{session:"pytest-"+id},state]]);
    verifyDisposed();
    assert.equal(entry.id,id);
    assert.equal(entry.status,"cancelled");
    for (const language of ["en","zh-CN"]) {
        const report = await loadPytestRun(entry,language);
        assert.equal(report.status,"cancelled");
        assert.equal(report.cleanup,"detached");
        assert.deepEqual(report.steps.map(step=>[step.path,step.status]),[["steps[0]","completed"],["steps[1]","unknown"]]);
        assert.equal(report.steps[0].after,"saved");
        assert.equal(report.steps[1].before,"saved");
        assert.match(report.steps[1].error,language==="en" ? /outcome unknown/ : /结果未知/);
    }
    assert.deepEqual(JSON.parse(await fs.readFile(journal,"utf8")),record);
});

test("cancelling a pytest repair before execution.json preserves the unfinished input and cancellation",async t=>{
    const {directory,run,started,launched,controller,events,verifyDisposed}=await runner(t);
    const workflowOverride=path.join(directory,"workflow.json");
    const check={selector:{id:"title"},property:"visible",equals:true};
    const repairPlan={version:"1",preconditions:[check],steps:[{command:"press",input:{target:{id:"fixed"}}}],goals:[check]};
    await fs.writeFile(workflowOverride,JSON.stringify(repairPlan));
    const pending=run({workflowOverride,repairPlan});
    const execution=await started;
    const id="22908b55-9a3c-4675-b84a-566015951076";
    const folder=path.join(execution.task.execution.options.env.HARMONY_ARTIFACT_DIR,id);
    const journal=path.join(process.env.HARMONY_STATE_DIR,"runs",id,"run.json");
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder,"plan.json"),JSON.stringify(repairPlan));
    await fs.mkdir(path.dirname(journal),{recursive:true});
    await fs.writeFile(journal,JSON.stringify({runId:id,status:"running",receipts:[],
        activeStep:{path:"steps[0]",kind:"command",command:"press",basisFrameId:"before-stop"}}));
    launched.resolve(execution);
    await new Promise(setImmediate);
    controller.abort();
    events.emit("process",{execution,exitCode:1});
    const {entry}=await pending;
    verifyDisposed();
    assert.equal(entry.status,"cancelled");
    assert.equal(entry.pytest.launchError,undefined);
    const report=await loadPytestRun(entry,"en");
    assert.deepEqual(report.steps.map(row=>[row.path,row.status,row.before]),[["steps[0]","unknown","before-stop"]]);
    assert.equal(report.cleanup,"detached");
});

test("a running pytest stop terminates once and waits for task exit when no process event arrives", async t=>{
    const {run,started,launched,controller,events,calls,verifyDisposed} = await runner(t);
    const pending = run();
    const execution = await started;
    launched.resolve(execution);
    await new Promise(setImmediate);
    controller.abort();
    controller.abort();
    await new Promise(setImmediate);
    assert.deepEqual(calls,["detach","execute","terminate"]);
    events.emit("task",{execution});
    const {entry} = await pending;
    assert.equal(entry.status,"cancelled");
    assert.deepEqual(calls,["detach","execute","terminate","stop progress"]);
    verifyDisposed();
});

test("a rejected termination keeps pytest progress alive and reports the actual result on exit", async t=>{
    const {run,started,launched,controller,events,calls,errors,verifyDisposed} = await runner(t);
    const pending = run();
    const execution = await started;
    execution.terminate = ()=>{throw new Error("cannot terminate");};
    launched.resolve(execution);
    await new Promise(setImmediate);
    controller.abort();
    assert.deepEqual(errors,["cannot terminate"]);
    assert.deepEqual(calls,["detach","execute"]);
    events.emit("task",{execution});
    events.emit("process",{execution,exitCode:1});
    assert.equal((await pending).entry.status,"failed");
    verifyDisposed();
});

test("pytest configuration, history and report use the same outcome including skipped, unknown and failed teardown", async t=>{
    const root = await temporary(t);
    const {pytestWorkflow} = await load("pytestCase");
    const {caseRunHistory,caseRunStatus} = await load("caseLibrary");
    const setup = {phase:"setup",outcome:"passed"};
    const call = {phase:"call",outcome:"passed"};
    const success = {phase:"teardown",outcome:"passed"};
    const cases = [
        ["passed",0,[setup,call,success],"passed","通过"],
        ["failed",1,[setup,{phase:"call",outcome:"failed"},success],"failed","失败"],
        ["skipped",0,[{phase:"setup",outcome:"skipped"},success],"skipped","已跳过"],
        ["cancelled",2,[setup,{phase:"interrupted",outcome:"failed"}],"cancelled","已取消"],
        ["unknown",0,[setup],"unknown","未知"],
        ["failed",0,[setup,call,{phase:"teardown",outcome:"failed"}],"failed","失败"],
        ["unknown",0,undefined,"unknown","未知"],
    ];
    for (const [index,[status,code,phases,en,zh]] of cases.entries()) {
        const invocation = "fixture-"+index;
        const directory = path.join(root,invocation);
        await fs.mkdir(directory);
        if (phases) await fs.writeFile(path.join(directory,"pytest.json"),JSON.stringify({exitCode:code,phases}));
        const {entry} = await finishPytest({directory,invocation,plan,device,time,code});
        assert.equal(entry.status,status,invocation);
        const recent = {id:entry.id,uri:plan.uri,digest:"v1",status:entry.status,code};
        for (const [lang,label] of [["en",en],["zh-CN",zh]]) {
            const report = await loadPytestRun(entry,lang);
            assert.equal(report.status,status);
            assert.deepEqual(report.pytest.phases,phases || []);
            const history = caseRunHistory([entry],lang,{id:"recent",label:"History"});
            assert.ok(caseRunStatus(entry,lang).toLowerCase().includes(label));
            assert.ok(history.includes('data-status="'+status+'">'+caseRunStatus(entry,lang)+'</span>'));
            const render = pytestOutcome=>pytestWorkflow({plan,planSummary:{},planDigest:"v1",pytestCase:{filename:"test_counter.py"},
                pytestOutcome},lang,()=>"",String);
            const message = render(recent).match(/<p role="status">([^<]+)<\/p>/)?.[1];
            assert.ok(message?.toLowerCase().includes(label),invocation+" "+message);
            if (status!=="passed") assert.doesNotMatch(message,/passed|通过/i);
            assert.doesNotMatch(render({...recent,digest:"old"}),/role="status"/);
            assert.doesNotMatch(render({...recent,uri:"file:///other"}),/role="status"/);
        }
    }
});

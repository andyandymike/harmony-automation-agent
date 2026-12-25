"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { Environment } = require("../src/environment");
const { ProjectRuntime, projectHdc, toolPath } = require("../src/projectRuntime");
const { getMcpLaunch } = require("../src/aiIntegration");
const { stageRuntime } = require("../scripts/stageRuntime");

async function fixture(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Company Mac ")));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const settings = { hdcPath: "", cliPath: "", mcpPythonPath: "" };
    const writes = [], messages = [], probes = [];
    const storage = () => {
        const data = new Map();
        return { get: (k, def) => data.get(k) ?? def, async update(k,v) { data.set(k,v); } };
    };
    const globalState = storage(), workspaceState = storage();
    const extensionPath = path.join(root, "Extension");
    await fs.mkdir(extensionPath);
    const context = {extensionPath, globalState, workspaceState, subscriptions: []};
    const f = { root, settings, writes, messages, probes, context, home: path.join(root, "User") };
    const config = { get: k => settings[k], async update(key,value,target) {
        assert.equal(target, 1);
        if (f.locked) throw new Error("managed profile");
        writes.push([key,value]); settings[key] = value ?? "";
    } };
    const api = { workspace: {isTrusted:true, workspaceFolders:[], getConfiguration: () => config },
        ConfigurationTarget: {Global:1},
        Uri: { joinPath: (uri,...parts) => ({fsPath:path.join(uri.fsPath,...parts)}) },
        window: {
            async showQuickPick(options) { f.asked = (f.asked || 0) + 1; if (f.accept) return options[0]; },
            async showInformationMessage(...args) {messages.push(args);}
        } };
    f.options = {platform:"darwin", home:f.home, systemRoot:root, env:{},
        brewPrefixes:[path.join(root,"opt/homebrew")], frameworkRoots:[],developerRoots:[],
        run:async command=>{probes.push(command);return {stdout:"3.12\n"};}};
    f.api = api;
    f.create=()=>{
        const manager = new ProjectRuntime(api,context,()=>"en");
        const tools = new Environment(api,context,()=>"en",()=>api.workspace.isTrusted &&
            manager.current.kind==="settings" && manager.next.kind==="settings",f.options);
        manager.tools = tools;
        f.manager = manager;
        f.tools = tools;
        f.bench = { projectRuntime:manager, config, stateDir:root,
            get agent() {return {executable:toolPath(f.bench, "cliPath"),hdcPath:projectHdc(f.bench)};} };
        return tools;
    };
    f.create();
    f.file=async (...parts)=>{
        const file=path.join(...parts);
        await fs.mkdir(path.dirname(file),{recursive:true});
        await fs.writeFile(file,"fixture",{mode:0o755});
        return file;
    };
    f.hdc = await f.file(root,"Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc");
    return f;
}

test("a Finder launch with empty PATH saves HDC and Python, runs the bundled CLI and shares paths with MCP",async t=>{
    const f = await fixture(t);
    stageRuntime(f.context.extensionPath);
    const python = await f.file(f.root,"opt/homebrew/bin/python3");
    await f.manager.ready(false,true);
    assert.deepEqual(f.writes,[],"MCP discovery must not edit settings");
    assert.equal(f.context.globalState.get("verifiedBundledPython"),undefined);
    await Promise.all([f.manager.ready(true,true),f.manager.ready(true,true)]);
    assert.deepEqual(f.probes,[python],"the first interactive use reuses the MCP version check");
    assert.deepEqual(f.settings,{cliPath:"",hdcPath:f.hdc,mcpPythonPath:python});
    assert.equal(f.writes.length,2);
    const runtime = f.manager.configuration;
    assert.equal(runtime.cli,path.join(f.context.extensionPath,"dist/runtime/start.py"));
    assert.equal(projectHdc(f.bench),f.hdc);
    const launch=await getMcpLaunch(f.bench);
    assert.equal(launch.command,python);
    assert.equal(launch.env.PYTHONPATH.split(path.delimiter)[0],runtime.src);
    assert.deepEqual(launch.args.slice(-2),["--hdc",f.hdc]);
    f.create();
    await f.manager.ready(true,true);
    assert.equal(f.manager.configuration.python,python);
    assert.equal(f.writes.length,2);
    assert.deepEqual(f.probes,[python],"reopening uses the verified interpreter when the file is unchanged");
});

test("a changed interpreter and a manual rescan each require a fresh successful probe",async t=>{
    const f=await fixture(t);
    stageRuntime(f.context.extensionPath);
    const python=await f.file(f.root,"opt/homebrew/bin/python3");
    await f.manager.ready(true,true);
    await fs.appendFile(python," replacement");
    await f.manager.ready(true,true);
    assert.deepEqual(f.probes,[python,python]);
    await f.manager.ready(true,true,true);
    assert.equal(f.probes.length,3);
    f.options.run=async command=>{f.probes.push(command);return {stdout:"3.8\n"};};
    await f.manager.ready(true,true,true);
    assert.equal(f.manager.configuration,undefined);
    f.create();
    await f.manager.ready(true,true);
    assert.equal(f.manager.configuration,undefined);
    assert.equal(f.probes.length,5,"an unsuccessful forced check cannot leave a valid cache");
});

test("opening the workbench after MCP still offers a local CLI instead of silently changing the runtime",async t=>{
    const f=await fixture(t);
    stageRuntime(f.context.extensionPath);
    const python=await f.file(f.root,"opt/homebrew/bin/python3");
    const folder=path.join(f.root,"App");
    const cli=await f.file(folder,".venv/bin/harmony-agent");
    f.api.workspace.workspaceFolders=[{name:"App",uri:{scheme:"file",fsPath:folder}}];
    f.options.env.PATH=path.dirname(cli);
    await f.manager.ready(false,true);
    assert.equal(f.asked,undefined);
    assert.equal(f.manager.configuration.python,python);
    f.accept=true;
    await f.manager.ready(true,true);
    assert.equal(f.asked,1);
    assert.equal(f.bench.agent.executable,cli);
    assert.equal(f.manager.configuration,undefined);
    assert.deepEqual(f.writes,[["hdcPath",f.hdc]]);
});

test("device enumeration can start before slow settings writes, and a concurrent manual edit wins",async t=>{
    const f=await fixture(t);
    stageRuntime(f.context.extensionPath);
    const python=await f.file(f.root,"opt/homebrew/bin/python3");
    const other=await f.file(f.root,"Other/python3");
    const config=f.api.workspace.getConfiguration();
    const update=config.update;
    let finish;
    const blocked=new Promise(resolve=>{finish=resolve;});
    config.update=async (...args)=>{await blocked;return update(...args);};
    await f.manager.ready(true,true,false,{deferSave:true});
    assert.ok(f.tools.pending);
    assert.equal(f.manager.configuration.python,python);
    assert.equal(projectHdc(f.bench),f.hdc);
    assert.deepEqual(f.writes,[]);
    const queued=f.manager.ready(true,true);
    f.settings.mcpPythonPath=other;
    finish();
    await queued;
    assert.deepEqual(f.writes,[["hdcPath",f.hdc]]);
    assert.equal(f.manager.configuration.python,other);
    assert.equal(f.settings.mcpPythonPath,other);
    assert.deepEqual(f.probes,[python,other]);
});

test("a verified system interpreter is excluded if the workspace now owns it",async t=>{
    const f=await fixture(t);
    stageRuntime(f.context.extensionPath);
    const python=await f.file(f.root,"opt/homebrew/bin/python3");
    await f.manager.ready(true,true);
    assert.equal(f.manager.configuration.python,python);
    f.api.workspace.workspaceFolders=[{name:"App",uri:{scheme:"file",fsPath:path.dirname(python)}}];
    await f.manager.ready(true,true);
    assert.equal(f.manager.configuration,undefined);
    assert.deepEqual(f.probes,[python]);
});

test("a configured interpreter pointing to a new installation is verified again",async t=>{
    const f=await fixture(t);
    stageRuntime(f.context.extensionPath);
    const first=await f.file(f.root,"Python A/python3");
    const second=await f.file(f.root,"Python B/python3");
    const alias=path.join(f.root,"current");
    const link=target=>fs.symlink(path.dirname(target),alias,process.platform==="win32"?"junction":"dir");
    await link(first);
    f.settings.mcpPythonPath=path.join(alias,"python3");
    await f.manager.ready(true,true);
    assert.equal(f.manager.configuration.python,first);
    await fs.unlink(alias);
    await link(second);
    await f.manager.ready(false,true);
    assert.equal(f.manager.configuration.python,second);
    assert.deepEqual(f.probes,[first,second]);
    assert.equal(f.settings.mcpPythonPath,path.join(alias,"python3"));
});

test("a locked profile can still use all discovered tools without saving a single path",async t=>{
    const f=await fixture(t);
    f.locked=true;
    const cli=await f.file(f.home,".local/bin/harmony-agent");
    await f.manager.ready(true,true);
    assert.equal(f.settings.hdcPath,"");
    assert.equal(f.settings.cliPath,"");
    assert.equal(f.bench.agent.executable,cli);
    assert.equal(projectHdc(f.bench),f.hdc);
    await f.tools.show();
    assert.match(f.messages[0][1].detail,/read-only/);
    f.settings.hdcPath="manual";
    assert.equal(projectHdc(f.bench),"manual");
});

test("existing manual paths and project manifests take precedence, even if unavailable",async t=>{
    const f=await fixture(t);
    const manual={hdcPath:"mine",cliPath:"my-cli",mcpPythonPath:"my-python"};
    Object.assign(f.settings,manual);
    await f.manager.ready(true,true);
    assert.deepEqual(f.settings,manual);
    assert.deepEqual(f.writes,[]);
    const folder=path.join(f.root,"App");
    const file=await f.file(folder,".harmony-agent/runtime.json");
    await fs.writeFile(file,"{}");
    f.api.workspace.workspaceFolders=[{name:"App",uri:{scheme:"file",fsPath:folder}}];
    Object.assign(f.settings,{hdcPath:"",cliPath:"",mcpPythonPath:""});
    await f.manager.ready(true,true);
    assert.equal(f.manager.current.kind,"invalid");
    assert.deepEqual(f.writes,[]);
    f.api.workspace.workspaceFolders=[];
    f.api.workspace.isTrusted=false;
    await f.manager.ready(true,true);
    assert.deepEqual(f.writes,[]);
});

test("project venv requires a choice and remains workspace-only",async t=>{
    const f=await fixture(t);
    const folder=path.join(f.root,"App");
    const cli=await f.file(folder,".venv/bin/harmony-agent");
    f.api.workspace.workspaceFolders=[{name:"App",uri:{scheme:"file",fsPath:folder}}];
    await f.manager.ready(false,true);
    assert.equal(f.asked,undefined);
    await f.manager.ready(true,true);
    assert.equal(f.asked,1);
    assert.ok(!f.bench.agent.executable);
    f.accept=true;
    await f.manager.ready(true,true,true);
    assert.equal(f.bench.agent.executable,cli);
    assert.equal(f.settings.cliPath,"");
    assert.deepEqual(f.writes,[["hdcPath",f.hdc]]);
    f.create();
    await f.manager.ready(true,true);
    assert.equal(f.asked,2);
    assert.equal(f.bench.agent.executable,cli);
    f.api.workspace.workspaceFolders=[];
    await f.manager.ready(true,true);
    assert.ok(!f.bench.agent.executable);
});

test("a removed automatic SDK path is rediscovered while manual configuration survives a rescan", async t=>{
    const f=await fixture(t);
    const cli=await f.file(f.home,".local/bin/harmony-agent");
    await f.manager.ready(true,true);
    assert.equal(f.settings.cliPath,cli);
    await fs.unlink(f.hdc);
    const moved=await f.file(f.home,"Applications/DevEco Studio 6.app/Contents/sdk/default/openharmony/toolchains/hdc");
    await f.manager.ready(true,true);
    assert.equal(f.settings.hdcPath,moved);
    f.settings.hdcPath="explicit";
    await f.manager.ready(true,true,true);
    assert.equal(f.settings.hdcPath,"explicit");
});

test("on a managed Mac, picking the app in a custom folder finds HDC without typing a path",async t=>{
    const f=await fixture(t);
    await fs.unlink(f.hdc);
    const app=path.join(f.root,"Company Apps/DevEco Studio.app");
    const hdc=await f.file(app,"Contents/sdk/default/openharmony/toolchains/hdc");
    f.api.window.showInformationMessage=async (_message,_options,choose)=>choose;
    f.api.window.showOpenDialog=async()=>[{scheme:"file",fsPath:app}];
    f.api.window.showWarningMessage=async message=>f.messages.push(message);
    f.locked=true;
    await f.manager.ready(true,true);
    assert.ok(!projectHdc(f.bench));
    await f.tools.show(f.manager.configuration);
    assert.equal(projectHdc(f.bench),hdc);
    assert.equal(f.settings.hdcPath,"");
    assert.match(f.messages[0],/this window/);
    f.locked=false;
    f.create();
    await f.manager.ready(true,true);
    await f.tools.show(f.manager.configuration);
    assert.equal(f.settings.hdcPath,hdc);
});

test("a native CLI installation also fills the matching interpreter",async t=>{
    const f=await fixture(t);
    const win=process.platform==="win32";
    const bin=path.join(f.root,"Tool",win?"Scripts":"bin");
    const cli=await f.file(bin,win?"harmony-agent.exe":"harmony-agent");
    const python=await f.file(bin,win?"python.exe":"python");
    await f.file(f.root,"Tool/pyvenv.cfg");
    Object.assign(f.options,{platform:process.platform,env:{HARMONY_AGENT_CLI:cli,HARMONY_HDC:f.hdc+(win?".exe":"")}});
    if(win) await f.file(f.options.env.HARMONY_HDC);
    await f.manager.ready(true,true);
    assert.deepEqual(f.settings,{hdcPath:f.options.env.HARMONY_HDC,cliPath:cli,mcpPythonPath:python});
    assert.equal((await getMcpLaunch(f.bench)).command,python);
});

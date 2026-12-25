"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {setTimeout:delay} = require("node:timers/promises");
const {discoverDevices} = require("../src/deviceDiscovery");

const reply = (stdout = "", stderr = "") => ({stdout:Buffer.from(stdout), stderr:Buffer.from(stderr)});

async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),"harmony discovery-"));
    t.after(() => fs.rm(root,{recursive:true,force:true}));
    const previous = process.env.HARMONY_AGENT_CLI;
    delete process.env.HARMONY_AGENT_CLI;
    t.after(() => {
        if (previous === undefined) delete process.env.HARMONY_AGENT_CLI;
        else process.env.HARMONY_AGENT_CLI = previous;
    });
    const file = path.join(root, process.platform === "win32" ? "hdc.exe" : "hdc");
    await fs.writeFile(file,"fixture");
    const paths = {hdcPath:file};
    const workspace = {isTrusted:true,workspaceFolders:[]};
    const portable = {src:"included"};
    const manager = {
        configuration:portable,portable,vscode:{workspace},
        tools:{paths,value:key => paths[key]},
    };
    const calls = [], commands = [];
    const bench = {
        projectRuntime:manager,
        agent:{async call(...args){calls.push(args);return {devices:[{id:"cli"}]};}},
    };
    const controller = new AbortController();
    const opts = {timeout:20000,signal:controller.signal};
    const discover = (effect,options=opts) => discoverDevices(bench, options, async (...args) => {
        commands.push(args);
        return typeof effect === "function" ? effect() : effect;
    });
    return {bench,manager,paths,workspace,calls,commands,opts,controller,discover,file,root};
}

test("the bundled interpreter uses the confirmed HDC without launching Python and preserves target order",async t=>{
    const f = await fixture(t);
    const devices = [{id:"USB-1"},{id:"192.0.2.1:1234"}];
    assert.deepEqual(await f.discover(reply(" \r\nUSB-1\tUSB\n192.0.2.1:1234 TCP\r\nUSB-1\n")),{devices});
    assert.equal(f.commands.length,1);
    const [file,args,options] = f.commands[0];
    assert.equal(file,await fs.realpath(f.file));
    assert.deepEqual(args,["list","targets"]);
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    assert.equal(options.signal,f.opts.signal);
    assert.ok(options.timeout>0 && options.timeout<=10000);
    for (const empty of [""," \n","[Empty]\r\n"]) assert.deepEqual(await f.discover(reply(empty)),{devices:[]});
    assert.equal(f.calls.length,0);
});

test("custom runtimes, untrusted workspaces and unresolved executable choices retain the CLI path",async t=>{
    const f = await fixture(t);
    for (const change of [
        ()=>{ f.manager.portable=undefined; },
        ()=>{ f.manager.configuration={hdc:f.file}; },
        ()=>{ f.workspace.isTrusted=false; },
        ()=>{ f.paths.hdcPath="hdc"; },
        ()=>{ f.paths.hdcPath=undefined; },
        ()=>{ f.manager.tools.paths={hdcPath:"stale"}; },
        ()=>{ f.workspace.workspaceFolders=[{uri:{scheme:"file",fsPath:f.root}}]; },
        ()=>{ process.env.HARMONY_AGENT_CLI="custom-agent"; },
    ]) {
        f.manager.portable=f.manager.configuration={src:"included"};
        f.paths.hdcPath=f.file;
        f.manager.tools.paths=f.paths;
        f.workspace.isTrusted=true;
        f.workspace.workspaceFolders=[];
        change();
        assert.deepEqual(await f.discover(reply("direct")),{devices:[{id:"cli"}]});
        assert.equal(f.calls.length,1);
        const [verb,input,{signal,timeout}] = f.calls.pop();
        assert.equal(verb,"devices");
        assert.deepEqual(input,{});
        assert.equal(signal,f.opts.signal);
        assert.ok(timeout>0 && timeout<=f.opts.timeout);
    }
    assert.equal(f.commands.length,0);
});

test("a symlink from an SDK into the workspace cannot enable direct execution",async t=>{
    const f = await fixture(t);
    const sdk = path.join(f.root,"sdk"), project = path.join(f.root,"project");
    await fs.mkdir(project);
    await fs.rename(f.file,path.join(project,path.basename(f.file)));
    await fs.symlink(project,sdk,process.platform==="win32" ? "junction" : "dir");
    f.workspace.workspaceFolders=[{uri:{scheme:"file",fsPath:project}}];
    f.paths.hdcPath=path.join(sdk,path.basename(f.file));
    assert.deepEqual(await f.discover(reply("direct")),{devices:[{id:"cli"}]});
    assert.equal(f.commands.length,0);
});

test("a changed runtime cannot publish an earlier HDC result or suppress a trust error",async t=>{
    const f = await fixture(t);
    const result = await f.discover(()=>{
        f.manager.configuration={hdc:f.file};
        return reply("previous-device");
    });
    assert.deepEqual(result,{devices:[{id:"cli"}]});
    assert.equal(f.calls.length,1);
    Object.defineProperty(f.manager,"configuration",{get(){throw new Error("Trust required");}});
    await assert.rejects(f.discover(reply("forbidden")),/Trust required/);
    assert.equal(f.commands.length,1);
    assert.equal(f.calls.length,1);
});

test("HDC status messages, invalid UTF-8 and subprocess errors use one bounded read-only fallback",async t=>{
    const f = await fixture(t);
    for (const result of [
        reply("dev1\n[Fail] Not connected\n"),
        reply("dev1\n","  [ERROR]denied"),
        reply("dev1\n","hdc: error"),
        reply("Error: unavailable"),
        reply("[Unexpected]\n"),
        reply("-x\n"),
        reply("a\0b"),
        reply([0xff]),
        reply("dev1",[0xfe]),
        async()=>{await delay(10);throw new Error("process failed");},
    ]) {
        assert.deepEqual(await f.discover(result),{devices:[{id:"cli"}]});
        assert.equal(f.calls.length,1);
        const [verb,input,options] = f.calls.pop();
        assert.equal(verb,"devices");
        assert.deepEqual(input,{});
        assert.equal(options.signal,f.opts.signal);
        assert.ok(options.timeout>0 && options.timeout<=f.opts.timeout);
        if (typeof result==="function") assert.ok(options.timeout<f.opts.timeout);
    }
    f.bench.agent.call=async()=>{throw Object.assign(new Error("failure"),{code:"HDC_COMMAND_FAILED"});};
    await assert.rejects(f.discover(reply("[Fail]")), {code:"HDC_COMMAND_FAILED"});
});

test("cancellation and a spent time budget never trigger a second lookup",async t=>{
    const f = await fixture(t);
    await assert.rejects(f.discover(async()=>{await delay(40);return reply("late");},
        {...f.opts,timeout:15}),{code:"DEVICE_DISCOVERY_TIMEOUT"});
    await assert.rejects(f.discover(()=>{f.controller.abort();return reply("stale");}),{name:"AbortError"});
    const count=f.commands.length;
    await assert.rejects(f.discover(reply("unused")),{name:"AbortError"});
    assert.equal(f.commands.length,count);
    assert.equal(f.calls.length,0);
});

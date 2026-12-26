"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const {mkdir,writeFile} = require("node:fs/promises");
const Module = require("node:module");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { after, mock, test } = require("node:test");
const { recordedPlan, pageView } = require("../src/model");
const { controlTarget, phoneControlStep } = require("../src/controlRecording");
const { summarizePlan } = require("../src/planSummary");
const { validateGesture, validateRecording } = require("../src/deviceRecorder");

const workbenchFixtures = mkdtempSync(path.join(tmpdir(), "harmony-recording-"));
after(() => rmSync(workbenchFixtures, { recursive: true, force: true }));

function latch() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

// Deliberately cancel unless the test opts in to a particular fallback.
function coordinateChoices(...answers) {
    const prompts = [];
    const host = vscode => {
        vscode.window.showWarningMessage = async (message,options,choice,remember) => {
            prompts.push({message,options,choice,remember});
            const answer = await answers.shift();
            return answer === "remember" ? remember : answer ? choice : undefined;
        };
    };
    return {prompts,host};
}

// Drive the same commands and webview messages as an installed extension.
function openWorkbench(agent, recorder = {}, display, selectedPlan, runs = [], configureHost, {openOnStart = true} = {}) {
    const commands = new Map();
    const hostCommands = [];
    const storage = new Map();
    const storagePath = mkdtempSync(path.join(workbenchFixtures, "workspace-"));
    storage.set("runs", runs);
    if (selectedPlan) storage.set("plan", selectedPlan);
    let state, navigation, launcher, receive, disposePanel, saved, panel, notifyView, notifyEdit, notifyLauncher, panelCount = 0;
    const live = { messages: [] };
    const uri = { fsPath: path.join(storagePath, "recording.json"), path: "/recording.json", toString: () => "file:///recording.json" };
    const vscode = {
        env: { language: "en" }, ViewColumn: { Active: 1 }, StatusBarAlignment: { Left:1 }, RelativePattern: class {},
        Uri: { joinPath: () => uri, file: () => uri, parse: () => uri },
        commands: {
            registerCommand: (key, handler) => commands.set(key, handler),
            async executeCommand(key,...args) {
                hostCommands.push(key);
                return commands.get(key)?.(...args);
            },
        },
        workspace: {
            getConfiguration: () => ({ get: (key, fallback) => fallback }),
            onDidChangeConfiguration() {},
            textDocuments: [],
            onDidChangeTextDocument(fn) { notifyEdit = fn; },
            createFileSystemWatcher: () => ({ onDidCreate() {}, onDidChange() {}, onDidDelete() {}, dispose() {} }),
            fs: { async writeFile(_, bytes) { saved = JSON.parse(bytes.toString()); },
                async readFile() { return Buffer.from(JSON.stringify(saved)); } },
            openTextDocument: async () => ({ getText: () => JSON.stringify(saved) }),
        },
        window: {
            createTreeView(id, {treeDataProvider}) {
                assert.equal(id,"harmonyAgent.launcher");
                assert.deepEqual(treeDataProvider.getChildren(),[]);
                return {visible:false,dispose(){},onDidChangeVisibility(fn){notifyLauncher=fn;return {dispose(){}};}};
            },
            createStatusBarItem(id, alignment) {
                assert.equal(id, "harmonyAgent.workbenchLauncher");
                assert.equal(alignment,vscode.StatusBarAlignment.Left);
                launcher = {visible:false, show(){this.visible=true;}, dispose(){this.visible=false;}};
                return launcher;
            },
            showSaveDialog: async () => uri,
            createWebviewPanel(type) {
                assert.equal(type, "harmonyAgent.workbench");
                panelCount++;
                panel = {
                    visible: true, reveal() {
                        if (this.visible) return;
                        this.visible = true;
                        notifyView();
                    },
                    onDidChangeViewState(fn) { notifyView = fn; },
                    onDidDispose(fn) { disposePanel = fn; }, dispose() { disposePanel(); },
                    webview: { asWebviewUri: () => "", onDidReceiveMessage(fn) { receive = fn; },
                        postMessage(event) {
                            if (!event.state) { live.messages.push(structuredClone(event)); return; }
                            state = structuredClone(event.state);
                            navigation = structuredClone(event.navigation);
                        } },
                };
                return panel;
            },
        },
    };
    configureHost?.(vscode, storage);
    const loader = Module._load;
    const stub = mock.method(Module, "_load", function (id, ...args) {
        if (id === "vscode") return vscode;
        if (id === "./deviceRecorder") return { validateGesture, validateRecording, ...recorder };
        if (id === "./liveDisplay" && display) return { async openLiveDisplay(options) {
            display.onOpen?.(options);
            return {async drain() {},...display};
        } };
        if (id === "./agent") return { AgentClient: class { call(...params) { return agent(...params); } } };
        return loader.call(this, id, ...args);
    });
    const entry = require.resolve("../src/extension");
    delete require.cache[entry];
    delete require.cache[require.resolve("../src/liveDevicePanel")];
    let extension;
    try { extension = require(entry); } finally { stub.mock.restore(); }
    extension.activate({ globalStorageUri: { fsPath: storagePath }, extensionUri: uri, subscriptions: [],
        workspaceState: { get: (k, fallback) => storage.get(k) ?? fallback,
            async update(k, v) { storage.set(k, structuredClone(v)); } },
    });
    if (openOnStart) commands.get("harmonyAgent.openWorkbench")();
    live.send = message => receive({ ...message, channel: "live" });
    return {
        live,
        screenshotPath: filename => path.join(storagePath, "agent", filename),
        get navigation() { return navigation; },
        launcher, hostCommands,
        showActivityLauncher(visible) { return notifyLauncher({visible}); },
        clickLauncher() { return commands.get(launcher.command)(); },
        send(type, fields) { return receive({ type, ...fields }); },
        openLive() { commands.get("harmonyAgent.openLiveDevice")(); return live; },
        runCommand(key) { return commands.get(key)(); }, get panelCount() { return panelCount; },
        setVisible(visible) { panel.visible = visible; notifyView(); },
        editFile(text) {
            vscode.workspace.textDocuments = [{ isDirty: true, uri, getText: () => text }];
            notifyEdit({ document: vscode.workspace.textDocuments[0] });
        },
        get state() { return state; }, get saved() { return saved; }, close: () => disposePanel(),
        deactivate: () => extension.deactivate(),
    };
}

test("changing runtimes after disconnect does not re-open the preview or read a phone automatically",async t=>{
    const {ProjectRuntime}=require("../src/projectRuntime");
    let runtimeName="first";
    t.mock.method(ProjectRuntime.prototype,"evaluate",()=>({kind:"settings",name:runtimeName}));
    const calls=[];
    const bench=openWorkbench(async command=>{
        calls.push(command);
        if (command==="devices") return {devices:[{id:"phone"}]};
        if (command==="start") return {observation:{frameId:"connected",nodes:[]}};
        if (command==="screenshot") return {path:bench.screenshotPath("captured.png")};
        return {};
    });
    t.after(()=>bench.deactivate());
    const latest=()=>bench.live.messages.findLast(message=>message.type==="state");
    await bench.live.send({type:"ready"});
    await bench.send("workspaceTab",{view:"inspect"});
    await bench.send("elementMode",{picking:false});
    await bench.live.send({type:"disconnect",epoch:latest().epoch});
    assert.equal(bench.state.deviceDisconnected,true);
    calls.length=0;
    runtimeName="second";
    await bench.send("devices");
    assert.equal(bench.state.runtimeName,"second");
    assert.equal(bench.state.device,"phone");
    assert.equal(bench.state.deviceDisconnected,true);
    assert.equal(latest().streaming,false);
    assert.deepEqual(calls,["devices"]);
    await bench.live.send({type:"reconnect",epoch:latest().epoch});
    assert.deepEqual(calls,["devices","start"]);
    assert.equal(latest().streaming,true);
});

test("an unplugged phone retains its recording and watches but loses stale controls and cannot be sampled",async t=>{
    let devices=["A"];
    const calls=[];
    const bench=openWorkbench(async command=>{
        calls.push(command);
        if (command==="devices") return {devices:devices.map(id=>({id}))};
        if (command==="start") return {observation:{frameId:"first",quality:{complete:true},
            nodes:[{ref:"@item",id:"item",clickable:true,visible:true}]}};
        if (command==="screenshot") return {path:bench.screenshotPath("captured.png")};
        return {};
    });
    t.after(()=>bench.deactivate());
    await bench.live.send({type:"ready"});
    await bench.send("startRecord",{location:"preview",stepFormat:"coordinates"});
    await bench.send("workspaceTab",{view:"inspect"});
    await bench.send("elementMode",{picking:false});
    await bench.send("elementWatch",{frameId:"first",locator:{id:"item"},property:"visible"});
    await bench.send("screenshot");
    assert.ok(bench.state.page && bench.state.elements.picture && bench.state.liveImage);
    const draft=bench.state.draft;
    devices=["B"];
    calls.length=0;
    await bench.send("devices");
    assert.equal(bench.state.device,"A");
    assert.deepEqual(bench.state.draft,draft);
    assert.equal(bench.state.page,undefined);
    assert.equal(bench.state.liveImage,undefined);
    assert.equal(bench.state.elements.picture,undefined);
    assert.equal(bench.state.elements.watches.length,1);
    await bench.send("elementSample");
    await bench.send("elementMode",{picking:true});
    assert.equal(bench.state.elements.picking,false);
    assert.deepEqual(calls,["devices"]);
    devices=["A"];
    await bench.send("devices");
    await bench.send("elementSample");
    assert.deepEqual(calls,["devices","devices","start"]);
    assert.equal(bench.state.page.frameId,"first");
    assert.deepEqual(bench.state.draft,draft);
});

function fixtureCaseFolder(v) {
    const fs = require("node:fs/promises");
    const {pathToFileURL,fileURLToPath} = require("node:url");
    const folder = mkdtempSync(path.join(workbenchFixtures,"cases-"));
    const uri = file=>({scheme:"file",fsPath:file,path:file.replaceAll("\\","/"),toString:()=>pathToFileURL(file).href});
    v.Uri.file=uri;
    v.Uri.parse=value=>uri(fileURLToPath(value));
    v.window.showOpenDialog=async()=>[uri(folder)];
    v.workspace.fs.readFile=file=>fs.readFile(file.fsPath);
    v.workspace.fs.writeFile=(file,data)=>fs.writeFile(file.fsPath,data);
    v.workspace.openTextDocument=async file=>({getText:()=>require("node:fs").readFileSync(file.fsPath,"utf8")});
    return folder;
}

function assistantWorkbench(t, configure) {
    const screen = id=>({frameId:id, quality:{complete:true}, nodes:[{
        ref:"@"+id,id,text:id,type:"Button",visible:true,clickable:true,enabled:true,bundleName:"fixture.app"}]});
    const calls=[], decisions=[];
    const bench=openWorkbench(async command=>{
        calls.push(command);
        if (command==="devices") return {devices:[{id:"one"},{id:"two"}]};
        if (command==="start") return {observation:screen("menu")};
        if (command==="observe") return screen("menu");
        if (command==="press") return {action:{dispatched:"acknowledged"},observation:screen("language")};
        return {};
    },{},undefined,undefined,[],v=>{
        const folder=fixtureCaseFolder(v);
        v.window.showSaveDialog=async()=>v.Uri.file(path.join(folder,"assistant.json"));
        v.window.showInputBox=async()=>"Assistant case";
        v.LanguageModelChatMessage={User:text=>text};
        v.CancellationTokenSource=class { cancel() {} dispose() {} };
        v.lm={selectChatModels:async()=>[{async sendRequest() {
            const item=decisions.shift();
            if (typeof item==="function") return item();
            assert.ok(item,"Unexpected model request");
            return {text:[JSON.stringify(item)]};
        }}]};
        configure?.(v);
    });
    t.after(()=>bench.deactivate());
    const start=async()=>{
        await bench.live.send({type:"ready"});
        await bench.send("workspaceTab",{view:"exploration"});
        await bench.send("device",{device:"one"});
    };
    const latest=()=>bench.live.messages.findLast(message=>message.type==="state");
    const task=async goal=>{
        decisions.push({action:"press",node:1},{action:"done",text:"Opened"});
        await bench.live.send({type:"phoneTask",device:"one",goal});
        assert.equal(latest().task.canSave,true,latest().task.answer);
        return latest().task.id;
    };
    return {bench,latest,start,task,decisions,calls};
}

function copilotWorkbench(t,{readOnly=false}={}) {
    const saved={}, queries=[], warnings=[], writes=[], requests=[], choices=[];
    const catalog=[{name:"First",id:"first"},{name:"Second",id:"second"}];
    let notify;
    const fixture=assistantWorkbench(t,v=>{
        v.ConfigurationTarget={Global:1};
        v.workspace.getConfiguration=()=>({
            get:(key,fallback)=>saved[key] ?? fallback,
            async update(key,value,target) {
                if (readOnly) throw new Error("settings locked");
                writes.push([key,value,target]);
                saved[key]=value;
                notify(key);
            },
        });
        const listeners=[];
        v.workspace.onDidChangeConfiguration=fn=>{listeners.push(fn);return {dispose(){}};};
        notify=key=>listeners.forEach(fn=>fn({affectsConfiguration:name=>name==="harmonyAgent."+key}));
        v.window.showQuickPick=async items=>items[choices.shift()];
        v.window.showWarningMessage=v.window.showInformationMessage=async msg=>{warnings.push(msg);};
        const original=v.lm.selectChatModels;
        v.lm.selectChatModels=async selector=>{
            queries.push(selector);
            const [stub]=await original();
            return catalog.map(entry=>({...entry,sendRequest(...args) {
                requests.push(entry.id);
                return stub.sendRequest(...args);
            }}));
        };
    });
    return {...fixture,saved,queries,warnings,writes,requests,choices,catalog,notify};
}

test("Copilot selection persists from the workbench and the command palette, and finished tasks keep their own model",async t=>{
    const {bench,latest,start,task,queries,writes,requests,choices,catalog,decisions}=copilotWorkbench(t);
    await start();
    assert.deepEqual(queries,[]); // Opening a tab must not request Copilot permissions.
    assert.equal(bench.state.copilotModel,"");
    choices.push(1);
    await bench.send("selectCopilotModel");
    assert.deepEqual(writes,[["copilotModel","second",1]]);
    assert.equal(bench.state.copilotModel,"Second");
    assert.equal(latest().copilotModel,"Second");
    assert.deepEqual(requests,[]);
    await task("Open menu");
    assert.deepEqual(queries,[{vendor:"copilot"},{vendor:"copilot",id:"second"}]);
    assert.deepEqual(requests,["second","second"]);
    assert.equal(latest().task.modelName,"Second");
    assert.equal(bench.state.activeCopilotModel,undefined);
    choices.push(0);
    await bench.runCommand("harmonyAgent.selectCopilotModel");
    assert.equal(bench.state.copilotModel,"First");
    assert.equal(latest().task.modelName,"Second");
    catalog.shift();
    await bench.live.send({type:"phoneTask",device:"one",goal:"Review page"});
    assert.equal(latest().task.status,"error");
    assert.match(latest().task.answer,/unavailable/);
    assert.equal(latest().task.modelMissing,true);
    assert.deepEqual(requests,["second","second"]);
    assert.deepEqual(decisions,[]);
    assert.equal(bench.state.copilotModel,"First");
});

test("first-use cancellation makes no model request and a running task cannot change models",async t=>{
    const {bench,latest,start,choices,requests,decisions,writes,warnings,queries}=copilotWorkbench(t);
    await start();
    const run=()=>bench.live.send({type:"phoneTask",device:"one",goal:"Look around"});
    await run();
    assert.equal(latest().task.status,"cancelled");
    assert.deepEqual(requests,[]);
    assert.deepEqual(writes,[]);
    choices.push(1);
    const pending=latch(), entered=latch();
    decisions.push(()=>{entered.resolve();return pending.promise;});
    const running=run();
    await entered.promise;
    assert.equal(bench.state.activeCopilotModel,"Second");
    assert.equal(latest().task.modelName,"Second");
    await bench.runCommand("harmonyAgent.selectCopilotModel");
    assert.equal(queries.length,2);
    assert.match(warnings[0],/Finish the current task/);
    pending.resolve({text:[JSON.stringify({action:"done",text:"Finished"})]});
    await running;
    assert.deepEqual(writes,[["copilotModel","second",1]]);
    assert.equal(bench.state.activeCopilotModel,undefined);
});

test("managed settings keep a window-only preference and a configuration change clears it",async t=>{
    const {bench,start,task,choices,warnings,writes,requests,saved,notify}=copilotWorkbench(t,{readOnly:true});
    await start();
    choices.push(1);
    await bench.send("selectCopilotModel");
    assert.match(warnings[0],/this window only/);
    assert.deepEqual(writes,[]);
    await task("Open menu");
    assert.deepEqual(requests,["second","second"]);
    saved.copilotModel="first";
    notify("copilotModel");
    assert.equal(bench.state.copilotModel,"first");
    await task("Open menu again");
    assert.deepEqual(requests,["second","second","first","first"]);
});

test("assistant tasks save as control workflows with both boundaries through recording and case review",async t=>{
    const {bench,start,task}=assistantWorkbench(t);
    await start();
    const checks={startRef:"@menu",goalRef:"@language",property:"text",expected:"language"};
    const read=async()=>JSON.parse(await require("node:fs/promises").readFile(require("node:url").fileURLToPath(bench.state.plan.uri),"utf8"));
    for (const entry of ["savePlan","caseReview"]) {
        await bench.send("workspaceTab",{view:"exploration"});
        const id=await task("Open the menu");
        await bench.live.send({type:"reviewTask",id,device:"one"});
        assert.equal(bench.state.draft.stepFormat,"controls");
        assert.equal(bench.state.draft.location,"ai");
        assert.equal(bench.state.draft.originAI,true);
        await bench.send(entry,checks);
        if (entry==="caseReview") {
            assert.equal(bench.state.caseReview.coordinates,false);
            assert.equal(bench.state.caseReview.source,"exploration");
            await bench.send("caseSave",{id:bench.state.caseReview.id});
        }
        assert.equal(bench.state.error,"");
        assert.equal(bench.state.draft,undefined);
        const plan=await read();
        assert.equal(require("../src/pytestCase").readiness(plan),undefined);
        assert.equal(bench.state.planSummary.hasGoal,true);
        assert.deepEqual(plan.steps,[{command:"press",input:{target:{bundleName:"fixture.app",id:"menu"}}}]);
        assert.equal(plan.preconditions[0].selector.id,"menu");
        assert.deepEqual(plan.goals[0],{selector:{bundleName:"fixture.app",id:"language"},property:"text",equals:"language"});
    }
});

test("recording quick save keeps checks, cancels back to the same draft, and never prompts twice",async t=>{
    let folders=0, names=0;
    const {bench,start}=assistantWorkbench(t,v=>{
        const choose=v.window.showOpenDialog;
        v.window.showOpenDialog=async()=>++folders===1 ? undefined : choose();
        v.window.showInputBox=async()=>{names++;};
    });
    await start();
    await bench.send("workspaceTab",{view:"recordings"});
    const record=async()=>{
        await bench.send("startRecord",{location:"preview",stepFormat:"controls"});
        await bench.send("action",{command:"press",ref:"@menu",frameId:"menu"});
        await bench.send("stopRecord");
    };
    await record();
    const draft=bench.state.draft;
    assert.equal(draft.steps.length,1);
    const save=overrides=>bench.send("saveRecordingCase",{recordingName:"Open menu",revision:0,
        startRef:"@menu",goalRef:"@language",property:"visible",expected:true,...overrides});
    await save({revision:1});
    await save({recordingName:"../outside"});
    assert.equal(folders,0);
    assert.ok(bench.state.error);
    await save();
    assert.equal(folders,1);
    assert.deepEqual(bench.state.draft,draft);
    assert.equal(bench.state.caseReview,undefined);
    await save();
    assert.equal(bench.state.error,"");
    assert.equal(bench.state.draft,undefined);
    assert.equal(bench.state.caseReview,undefined);
    assert.equal(bench.state.planSummary.hasGoal,true);
    assert.equal(bench.state.pytestReadiness.issue,undefined);
    assert.match(decodeURI(bench.state.plan.uri),/Open menu\/workflow\.json$/);
    await record();
    await save();
    assert.equal(bench.state.error,"");
    assert.match(decodeURI(bench.state.plan.uri),/Open menu-2\/workflow\.json$/);
    assert.equal(bench.state.draft,undefined);
    assert.equal(bench.state.caseReview,undefined);
    assert.equal(names,0);
});

test("finish empty recordings directly and confirm before dropping undoable steps",async t=>{
    const discard=coordinateChoices(false,true);
    const {bench,start}=assistantWorkbench(t,discard.host);
    await start();
    await bench.send("workspaceTab",{view:"recordings"});
    const begin=()=>bench.send("startRecord",{location:"preview",stepFormat:"controls"});
    await begin();
    await bench.send("stopRecord");
    assert.equal(bench.state.draft,undefined);
    await begin();
    await bench.send("action",{command:"press",ref:"@menu",frameId:"menu"});
    await bench.send("stopRecord");
    await bench.send("removeStep",{index:0,revision:0});
    await bench.send("discardRecord");
    assert.equal(bench.state.draft.removedSteps.length,1);
    await bench.send("undoRecordedRemoval",{revision:1});
    assert.equal(bench.state.draft.steps.length,1);
    await bench.send("discardRecord");
    assert.equal(discard.prompts.length,2);
    assert.equal(bench.state.draft,undefined);
});

test("read-only, failed, cancelled and other-phone tasks preserve pending assistant drafts without reusing them",async t=>{
    const {bench,latest,start,task,decisions,calls}=assistantWorkbench(t);
    await start();
    await bench.live.send({type:"disconnect",epoch:latest().epoch});
    assert.equal(bench.state.deviceDisconnected,true);
    const before=calls.length;
    await bench.live.send({type:"phoneTask",device:"one",goal:"Open the menu"});
    await bench.live.send({type:"phoneTask",device:"one",readOnly:true});
    await bench.send("explorationStart",{mode:"free"});
    assert.equal(calls.length,before);
    await bench.live.send({type:"reconnect",epoch:latest().epoch});
    const first=await task("First");
    decisions.push({action:"done",text:"Screen summary"});
    await bench.live.send({type:"phoneTask",readOnly:true});
    assert.equal(latest().task.canSave,false);
    assert.deepEqual(latest().task.pending,[{id:first,goal:"First",count:1}]);
    decisions.push(()=>{throw new Error("Unavailable model");});
    await bench.live.send({type:"phoneTask",goal:"Fail"});
    assert.equal(latest().task.status,"error");
    const started=latch();
    decisions.push(()=>{started.resolve();return new Promise(()=>{});});
    const pending=bench.live.send({type:"phoneTask",goal:"Cancel"});
    await started.promise;
    await bench.live.send({type:"cancelAI"});
    await pending;
    assert.equal(latest().task.status,"cancelled");
    assert.equal(latest().task.pending[0].id,first);
    await task("Second");
    await bench.send("device",{device:"two"});
    assert.equal(latest().task,undefined);
    await bench.live.send({type:"reviewTask",device:"two",id:first});
    assert.equal(bench.state.draft,undefined);
    await bench.send("device",{device:"one"});
    assert.equal(latest().task.pending[0].id,first);
    await bench.live.send({type:"reviewTask",device:"one",id:first});
    assert.equal(bench.state.draft.goal,"First");
    assert.equal(latest().task.pending.length,0);
    assert.equal(latest().task.canSave,true);
    assert.equal(calls.filter(item=>item==="press").length,2);
});

test("panel creation starts one device lookup before either webview is ready",async t=>{
    const started=latch(), devices=latch();
    let calls=0;
    const bench=openWorkbench(async cmd=>{
        assert.equal(cmd,"devices");
        calls++;
        started.resolve();
        return devices.promise;
    });
    t.after(()=>bench.deactivate());
    assert.equal(bench.state.connectionPhase,"environment");
    await started.promise;
    assert.equal(bench.state.connectionPhase,"discovery");
    devices.resolve({devices:[{id:"phone"}]});
    await new Promise(setImmediate);
    await Promise.all([bench.send("ready"),bench.live.send({type:"ready"})]);
    assert.equal(calls,1);
    assert.equal(bench.state.device,"phone");
    assert.equal(bench.state.connectionPhase,undefined);
});

test("stopping device lookup ignores late results and stays stopped until manual refresh",async t=>{
    const started=latch(),late=latch();
    let calls=0;
    const bench=openWorkbench(async command=>{
        if (command==="detach") return {};
        assert.equal(command,"devices");
        if (++calls===1) { started.resolve();return late.promise; }
        return {devices:calls===2 ? [] : [{id:"phone"}]};
    });
    t.after(()=>bench.deactivate());
    await started.promise;
    const pending=bench.send("ready");
    assert.equal(bench.state.lookupCancellable,true);
    await bench.send("cancelDeviceLookup");
    assert.equal(bench.state.discoveringDevices,false);
    late.resolve({devices:[{id:"old"}]});
    await pending;
    assert.equal(bench.state.device,undefined);
    assert.equal(bench.state.lookupCancellable,false);
    await bench.send("devices");
    assert.ok(Number.isFinite(bench.state.nextLookupAt));
    assert.equal(bench.state.lookupCancellable,true);
    await bench.send("cancelDeviceLookup");
    assert.equal(bench.state.nextLookupAt,undefined);
    bench.setVisible(false);
    bench.setVisible(true);
    await new Promise(setImmediate);
    assert.equal(calls,2);
    await bench.send("devices");
    assert.equal(bench.state.device,"phone");
    assert.equal(bench.state.lookupCancellable,false);
});

test("empty device probes back off, pause when hidden, and stop after authorization or explicit disconnect", async t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    let calls=0, devices=[];
    const bench=openWorkbench(async command=>{
        if (command==="detach") return {};
        assert.equal(command,"devices");
        calls++;
        return {devices};
    });
    t.after(()=>bench.deactivate());
    const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
    const state=()=>bench.live.messages.findLast(m=>m.type==="state");
    await bench.live.send({type:"ready"});
    assert.equal(state().connectionPhase,"waiting");
    await tick(790);
    assert.equal(calls,1);
    await tick(100);
    assert.equal(calls,2);
    await tick(1100);
    assert.equal(calls,2);
    bench.setVisible(false);
    await tick(20000);
    assert.equal(calls,2);
    bench.setVisible(true);
    await tick(1);
    assert.equal(calls,3);
    devices=[{id:"only"}];
    await tick(850);
    assert.equal(calls,4);
    assert.equal(state().device,"only");
    assert.equal(state().streaming,true);
    await tick(18000);
    assert.equal(calls,4);
    await bench.live.send({type:"disconnect",epoch:state().epoch});
    devices=[];
    await bench.send("devices");
    bench.setVisible(false);
    bench.setVisible(true);
    await tick(18000);
    assert.equal(calls,5);
    assert.equal(state().disconnected,true);
    assert.equal(state().streaming,false);
});

test("a display failure on a connected phone exposes the retry deadline and clears it on recovery", async t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const bench=openWorkbench(async command=>{
        if (command==="detach") return {};
        assert.equal(command,"devices");
        return {devices:[{id:"phone"}]};
    },{},{async nextFrame(){throw new Error("not ready");},async close(){}});
    t.after(()=>bench.deactivate());
    await bench.live.send({type:"ready"});
    const state=()=>bench.live.messages.findLast(m=>m.type==="state");
    await bench.live.send({type:"nextFrame",epoch:state().epoch});
    await new Promise(setImmediate);
    assert.ok(Number.isFinite(bench.state.nextDisplayAt));
    assert.ok(state().error);
    t.mock.timers.tick(1001);
    await new Promise(setImmediate);
    assert.equal(bench.state.nextDisplayAt,undefined);
    assert.ok(state().streaming);
});

test("a lost display verifies unplug before resuming discovery, without sending input",async t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const calls=[];
    let devices=[{id:"phone"}];
    const bench=openWorkbench(async command=>{
        calls.push(command);
        return {devices};
    },{},{
        async nextFrame(){ throw new Error("lost"); },
        async close(){}
    });
    t.after(()=>bench.deactivate());
    const state=()=>bench.live.messages.findLast(m=>m.type==="state");
    await bench.live.send({type:"ready"});
    devices=[];
    await bench.live.send({type:"nextFrame",epoch:state().epoch});
    await new Promise(setImmediate);
    assert.equal(state().connectionPhase,"waiting");
    assert.equal(state().device,undefined);
    devices=[{id:"phone"},{id:"other"}];
    t.mock.timers.tick(1000);
    await new Promise(setImmediate);
    assert.equal(state().device,undefined);
    assert.equal(state().streaming,false);
    assert.equal(state().devices.length,2);
    assert.deepEqual(calls,["devices","devices","devices"]);
});

test("a hidden inspector postpones capture and reopens on the same selected device without stale pixels",async t=>{
    const devices=latch(), painted=latch(), calls=[];
    let sequence=0;
    const bench=openWorkbench(async command=>{
        calls.push(command);
        if(command==="devices")return devices.promise;
        if(command==="start")return {observation:{frameId:"screen"+(++sequence),nodes:[],quality:{complete:true}}};
        if(command==="screenshot"){ painted.resolve(); return {path:bench.screenshotPath("ok.png")}; }
        assert.fail(command);
    },{},undefined,undefined,[],undefined,{openOnStart:false});
    t.after(()=>bench.deactivate());
    await bench.runCommand("harmonyAgent.inspect");
    const opening=bench.live.send({type:"ready"});
    bench.setVisible(false);
    devices.resolve({devices:[{id:"only"}]});
    await opening;
    assert.deepEqual(calls,["devices"]);
    bench.setVisible(true);
    await painted.promise;
    await new Promise(setImmediate);
    assert.equal(bench.state.elements.picture.frameId,"screen1");
    assert.deepEqual(calls,["devices","start","screenshot"]);
});

test("an unauthorized display gets bounded read-only retries even when HDC already lists one target",async t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const calls=[];
    let allowed=false;
    const bench=openWorkbench(async cmd=>{
        calls.push(cmd);
        return {devices:[{id:"phone"}]};
    },{},{
        async nextFrame(){
            if (!allowed) throw new Error("display unavailable");
            return {data:Buffer.from([1]),width:100,height:200,mime:"image/jpeg"};
        },
        async close(){}
    });
    t.after(()=>bench.deactivate());
    const state=()=>bench.live.messages.findLast(m=>m.type==="state");
    await bench.live.send({type:"ready"});
    const original=state().epoch;
    await bench.live.send({type:"nextFrame",epoch:original});
    await new Promise(setImmediate);
    assert.ok(state().error);
    assert.equal(state().streaming,false);
    allowed=true;
    t.mock.timers.tick(1100);
    assert.equal(state().streaming,true);
    assert.notEqual(state().epoch,original);
    await bench.live.send({type:"nextFrame",epoch:state().epoch});
    assert.equal(bench.live.messages.at(-1).type,"frame");
    assert.deepEqual(calls,["devices","devices"]);
});

test("initial inspector shows one non-interactive preview then binds a fresh image to the tree",async t=>{
    const fs=require("node:fs/promises"), phase=latch(), tree=latch();
    const calls=[], frames=[];
    const bench=openWorkbench(async command=>{
        calls.push(command);
        if (command==="devices") return {devices:[{id:"phone"}]};
        if (command==="start") { phase.resolve();return tree.promise; }
        assert.fail(command);
    },{},{
        async nextFrame(options) {
            frames.push(options);
            return {data:Buffer.from([frames.length]),width:100,height:200,mime:"image/jpeg"};
        },
        async close(){}
    },undefined,[],v=>{
        const open=v.window.createWebviewPanel;
        v.Uri.file=file=>({fsPath:file});
        v.window.createWebviewPanel=(...args)=>{
            const panel=open(...args);
            panel.webview.asWebviewUri=uri=>uri.fsPath;
            return panel;
        };
    },{openOnStart:false});
    t.after(()=>bench.deactivate());
    await bench.runCommand("harmonyAgent.inspect");
    const {live}=bench, state=()=>live.messages.findLast(m=>m.type==="state");
    const init=live.send({type:"ready"});
    await phase.promise;
    assert.equal(state().connectionPhase,"controls");
    assert.ok(!state().picking && state().streaming);
    const {epoch}=state();
    await live.send({type:"nextFrame",epoch});
    const frame=live.messages.findLast(m=>m.type==="frame");
    assert.equal(new Uint8Array(frame.data)[0],1);
    await live.send({type:"nextFrame",epoch,drawnImage:frame.imageId});
    assert.equal(frames.length,1);
    await live.send({type:"gesture",epoch,geometry:frame.geometry,input:{kind:"click",x:25,y:25}});
    assert.ok(live.messages.at(-1).error);
    tree.resolve({observation:{frameId:"current",nodes:[],quality:{complete:true}}});
    await init;
    assert.ok(live.messages.some(m=>m.connectionPhase==="snapshot" && !m.picking));
    assert.equal(state().picking,true);
    assert.equal(state().streaming,false);
    assert.equal(bench.state.elements.picture.frameId,"current");
    const file=bench.state.elements.picture.src;
    assert.deepEqual(await fs.readFile(file),Buffer.from([2]));
    assert.ok(frames.length===2 && frames.every(f=>f.discardBuffered && f.single));
    assert.deepEqual(calls,["devices","start"]);
    bench.close();
    await bench.deactivate();
    await assert.rejects(fs.stat(file),{code:"ENOENT"});
});

test("losing visibility during a tree read does not trigger a fallback screenshot on the hidden panel",async t=>{
    const reading=latch(), answer=latch(), calls=[];
    const bench=openWorkbench(async cmd=>{
        calls.push(cmd);
        if(cmd==="devices")return {devices:[{id:"phone"}]};
        if(cmd==="start"){ reading.resolve();return answer.promise; }
        if(cmd==="screenshot")return {path:bench.screenshotPath("snapshot.png")};
        assert.fail(cmd);
    },{},undefined,undefined,[],undefined,{openOnStart:false});
    t.after(()=>bench.deactivate());
    await bench.runCommand("harmonyAgent.inspect");
    const opening=bench.live.send({type:"ready"});
    await reading.promise;
    bench.setVisible(false);
    answer.resolve({observation:{frameId:"tree",nodes:[],quality:{complete:true}}});
    await opening;
    assert.deepEqual(calls,["devices","start"]);
    assert.equal(bench.state.elements.picture,undefined);
    bench.setVisible(true);
    await new Promise(setImmediate);
    assert.deepEqual(calls,["devices","start","start","screenshot"]);
    assert.equal(bench.state.elements.picture.frameId,"tree");
});

test("opening a local workflow does not wait for startup case indexing or phone detection", async () => {
    const discovery = latch(), index = latch(), probeStarted = latch(), indexStarted = latch();
    const plan = { version: "1", steps: [{ command: "back", input: {} }] };
    let signal;
    const bench = openWorkbench(async (command, _input, options) => {
        assert.equal(command, "devices");
        signal = options.signal;
        probeStarted.resolve();
        return discovery.promise;
    }, {}, undefined, undefined, [], vscode => {
        const root = vscode.Uri.file("/fixture");
        root.scheme = "file";
        vscode.workspace.workspaceFolders = [{ name: "slow project", uri: root }];
        vscode.workspace.findFiles = async () => { indexStarted.resolve(); return index.promise; };
        vscode.window.showOpenDialog = async () => [vscode.Uri.file("/fixture/recording.json")];
        vscode.workspace.fs.readFile = async () => Buffer.from(JSON.stringify(plan));
    });
    const initializing = bench.send("ready");
    try {
        await Promise.all([probeStarted.promise, indexStarted.promise]);
        assert.equal(bench.state.discoveringDevices, true);
        assert.equal(bench.state.casesLoading, true);
        assert.equal(Boolean(bench.state.busy), false);
        await bench.send("openPlan");
        assert.equal(bench.state.plan.name, "recording.json");
        assert.equal(bench.state.planSummary.stepCount, 1);
        assert.equal(bench.state.discoveringDevices, true);
        assert.equal(bench.state.casesLoading, true);
    } finally {
        bench.close();
        assert.equal(signal?.aborted, true);
        index.resolve([]);
        discovery.resolve({ devices: [{ id: "late-device" }] });
        await initializing;
        await bench.deactivate();
    }
    assert.deepEqual(bench.state.devices, []);
});

test("recording and existing workflow actions generate editable pytest cases and keep a cancelled draft", async t => {
    const fs = require("node:fs/promises");
    const os = require("node:os");
    const path = require("node:path");
    const {pathToFileURL, fileURLToPath} = require("node:url");
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "harmony-workbench-case-"));
    t.after(() => fs.rm(parent, {recursive:true, force:true}));
    const uri = file => ({scheme:"file", path:file.replaceAll("\\","/"), fsPath:file, toString:() => pathToFileURL(file).href});
    const observed = {frameId:"frame", nodes:[{ref:"@login", id:"login", clickable:true}]};
    let name, opened, activeDocument, storage;
    const bench = openWorkbench(async command => {
        if (command === "devices") return {devices:[{id:"synthetic"}]};
        return {observation:observed, afterFrameId:"frame"};
    }, {}, undefined, undefined, [], (vscode, localState) => {
        storage = localState;
        vscode.Uri.file = uri;
        vscode.Uri.parse = text => uri(fileURLToPath(text));
        vscode.window.showOpenDialog = async () => [uri(parent)];
        vscode.window.showInputBox = async () => name;
        vscode.window.showTextDocument = async file => {opened = file;};
        vscode.workspace.fs.readFile = file => fs.readFile(file.fsPath);
        vscode.workspace.openTextDocument = async file => {
            const content = activeDocument ?? await fs.readFile(file.fsPath, "utf8");
            return {getText:() => content};
        };
    });
    t.after(() => bench.deactivate());
    await bench.send("devices");
    await bench.send("startRecord", { location: "preview", stepFormat: "controls" });
    await bench.send("action", {command:"press", ref:"@login", frameId:"frame"});
    await bench.send("stopRecord");
    await bench.send("createPytest");
    assert.match(bench.state.error, /starting precondition/);
    const checks={startRef:"@login",goalRef:"@login",property:"visible",expected:true};
    await bench.send("createPytest", checks);
    assert.ok(bench.state.draft);
    await bench.send("caseReview", checks);
    assert.equal(bench.state.caseReview.source,"recording");
    assert.deepEqual(bench.state.caseReview.bdd.steps.map(step=>step.role),["Given","When","Then"]);
    await bench.send("caseSave",{id:bench.state.caseReview.id});
    assert.ok(bench.state.draft);
    name="first case";
    await bench.send("caseSave",{id:bench.state.caseReview.id});
    assert.equal(bench.state.draft, undefined);
    assert.equal(bench.state.mode, "workflow");
    assert.equal(bench.state.pytestReadiness.issue, undefined);
    assert.deepEqual(bench.state.planSummary.hasGoal, true);
    const first = bench.state.plan.uri;
    await bench.send("openRecordingWorkspace");
    assert.ok(bench.state.cases.some(c=>c.uri === first && c.source==="recording"));
    await bench.send("caseOpen",{id:first});
    assert.equal(bench.state.activeCase.name,"first case");
    const firstEntry = bench.state.pytestCase;
    const firstPlan = JSON.parse(await fs.readFile(fileURLToPath(first), "utf8"));
    assert.deepEqual(firstPlan.preconditions[0].selector, {id:"login"});
    assert.deepEqual(firstPlan.goals[0].equals, true);
    await bench.send("openPytest");
    assert.equal(opened.fsPath, path.join(firstEntry.folder, firstEntry.filename));

    // An existing flow may have a dirty editor and a workspace-bound network dependency.
    name="with group";
    const group = {version:1,name:"network sample",rules:[]};
    storage.set("network.scenarios", {[first]:group});
    activeDocument = JSON.stringify({...firstPlan, goals:[{...firstPlan.goals[0],equals:false}]});
    await bench.send("createPytest");
    assert.equal(bench.state.pytestCase.requiresRuleGroup, true);
    const next = JSON.parse(await fs.readFile(fileURLToPath(bench.state.plan.uri),"utf8"));
    assert.equal(next.scenario.name, group.name);
    assert.equal(next.workflow.goals[0].equals, false);
    assert.deepEqual(JSON.parse(await fs.readFile(fileURLToPath(first),"utf8")),firstPlan);
});

test("workbench commands open the corresponding offline tab without a navigation view", async () => {
    let language = "zh-CN", languageChanged;
    const bench = openWorkbench(async command => {
        assert.equal(command, "devices");
        throw new Error("HDC unavailable");
    }, {}, undefined, undefined, [], vscode => {
        vscode.workspace.getConfiguration = () => ({get:(key,fallback) => key === "language" ? language : fallback});
        vscode.workspace.onDidChangeConfiguration = listener => {
            languageChanged = () => listener({affectsConfiguration:key => key === "harmonyAgent.language"});
        };
    }, {openOnStart:false});
    const labels = ["测试", "元素", "网络调试", "AI 探索"];
    assert.equal(bench.launcher.tooltip,"打开 Harmony Agent 工作台");
    assert.equal(bench.panelCount, 0);
    const openingNetwork = bench.runCommand("harmonyAgent.network");
    assert.equal(bench.state.tool, "network");
    await Promise.all([openingNetwork, bench.send("ready")]);
    assert.equal(bench.state.tool, "network");
    assert.ok(bench.state.network);
    assert.equal(bench.state.error, "");
    assert.deepEqual(bench.navigation.tools.map(item => item.label), labels);
    assert.equal(bench.navigation.selected, "network");
    await bench.runCommand("harmonyAgent.recordings");
    assert.equal(bench.state.tool, "recordings");
    assert.equal(bench.state.error, "");
    await bench.runCommand("harmonyAgent.exploration");
    assert.equal(bench.state.tool, "exploration");
    await bench.runCommand("harmonyAgent.inspect");
    assert.equal(bench.state.tool, "inspect");
    assert.equal(bench.state.device, undefined);
    assert.equal(bench.panelCount, 1);
    language = "en";
    languageChanged();
    assert.deepEqual(bench.navigation.tools.map(item => item.label),
        ["Tests","Elements","Network","AI exploration"]);
    assert.equal(bench.launcher.tooltip,"Open Harmony Agent Workbench");
    assert.deepEqual(bench.hostCommands,[]);
    await bench.deactivate();
});

test("retry on the network tab re-reads the archive without leaving the tab", async t => {
    const bench=openWorkbench(async command=>assert.fail("Unexpected device command: "+command));
    t.after(()=>bench.deactivate());
    const directory=path.resolve(bench.screenshotPath(".."),"network");
    await mkdir(directory,{recursive:true});
    const file=path.join(directory,"evidence.json");
    await writeFile(file,JSON.stringify({records:[],upstream:"http://localhost:8080",scenarioLibrary:{entries:"invalid"}}));
    await bench.runCommand("harmonyAgent.network");
    assert.equal(bench.state.network,undefined);
    assert.match(bench.state.error,/Invalid rule group library/);
    await writeFile(file,JSON.stringify({records:[]}));
    await bench.send("networkOpen");
    assert.equal(bench.state.tool,"network");
    assert.deepEqual(bench.state.network.records,[]);
    assert.equal(bench.state.error,"");
});

test("long workflow previews identify each target and default text assertion without leaking filled values", () => {
    const plan = {steps: [
        {command: "open", input: {app: "com.example.shop"}},
        ...["cart", "product", "add", "checkout"].map(id => ({command: "press", input: {target: {id}}})),
        {command: "fill", input: {target: {id: "address"}, text: "private input"}},
        {assert: {selector: {id: "notice"}, equals: "Saved"}}
    ], preconditions: [{selector: {id: "cart"}, property: "visible", equals: true}],
       goals: [{selector: {id: "password", type: "TextInput"}, equals: "private expectation"}]};
    const preview = summarizePlan(plan);
    assert.equal(preview.commands.length, 5);
    assert.deepEqual(preview.rows.map(row => row.detail), ["com.example.shop", "cart", "product", "add",
        "checkout", "address", 'notice · text = "Saved"']);
    assert.deepEqual(preview.initialChecks, ["cart · visible = true"]);
    assert.deepEqual(preview.finalChecks, ["password · text = ••••"]);
    assert.doesNotMatch(JSON.stringify(preview), /private/);
});

test("the Activity Bar launcher restores Explorer and opens or reveals the same editor", async () => {
    const {views,viewsContainers} = require("../package.json").contributes;
    const icon = viewsContainers.activitybar.find(container=>container.id==="harmony-agent");
    assert.equal(icon?.icon,"media/device.svg");
    assert.equal(views[icon.id][0].id,"harmonyAgent.launcher");
    const bench = openWorkbench(async()=>({devices:[]}),{},undefined,undefined,[],undefined,{openOnStart:false});
    await bench.showActivityLauncher(false);
    assert.equal(bench.panelCount,0);
    await bench.showActivityLauncher(true);
    assert.equal(bench.panelCount,1);
    await bench.showActivityLauncher(false);
    await bench.showActivityLauncher(true);
    assert.equal(bench.panelCount,1);
    assert.deepEqual(bench.hostCommands,["workbench.view.explorer","workbench.view.explorer"]);
    bench.close();
});

test("the status bar launcher opens or reveals one editor without issuing sidebar commands", async () => {
    const calls = [];
    let closed = 0;
    const bench = openWorkbench(async (command) => {
        calls.push(command);
        if (command === "devices") return { devices: [{ id: "phone" }] };
        if (command === "start") return { observation: { frameId: "page", nodes: [] } };
        if (command === "screenshot") return {path:bench.screenshotPath("page.png")};
    }, {}, {
        async nextFrame() { return { data: Buffer.from([1]), width: 30, height: 100, mime: "image/jpeg" }; },
        async close() { closed++; },
    }, undefined, [], undefined, {openOnStart:false});
    assert.equal(bench.panelCount, 0);
    assert.equal(bench.launcher.visible,true);
    assert.equal(bench.launcher.command,"harmonyAgent.openWorkbench");
    bench.clickLauncher();
    assert.equal(bench.panelCount, 1);
    assert.deepEqual(bench.hostCommands,[]);
    const {live} = bench;
    await Promise.all([bench.send("ready"), live.send({ type: "ready" })]);
    assert.deepEqual(calls, ["devices"]);
    assert.equal(bench.state.mode, "recordings");
    assert.equal(bench.state.device, "phone");
    assert.equal(live.messages.at(-1).streaming, true);
    await bench.runCommand("harmonyAgent.openLiveDevice");
    assert.equal(live.messages.at(-1).focusPreview, true);
    assert.equal(bench.state.tool, "recordings");
    const epoch = live.messages.at(-1).epoch;
    await live.send({ type: "nextFrame", epoch });
    assert.equal(live.messages.at(-1).type, "frame");
    bench.setVisible(false);
    assert.equal(live.messages.at(-1).streaming, false);
    const count = live.messages.length;
    await live.send({ type: "nextFrame", epoch });
    assert.equal(live.messages.length, count);
    bench.setVisible(true);
    const visibleEpoch = live.messages.at(-1).epoch;
    await bench.send("view", { view: "history" });
    assert.equal(bench.state.testView, "history");
    assert.equal(live.messages.at(-1).streaming, true);
    await bench.send("view", { view: "inspect" });
    assert.equal(bench.state.page.frameId, "page");
    assert.equal(bench.state.tool, "inspect");
    assert.equal(bench.state.elements.picking, true);
    assert.equal(bench.state.elements.picture.frameId, "page");
    assert.equal(live.messages.at(-1).streaming, false);
    assert.equal(live.messages.at(-1).picking, true);
    assert.notEqual(live.messages.at(-1).epoch,visibleEpoch);
    await bench.send("elementMode", {picking:false});
    assert.equal(live.messages.at(-1).streaming, true);
    const resumedEpoch = live.messages.at(-1).epoch;
    await bench.runCommand("harmonyAgent.askAI");
    assert.equal(bench.panelCount, 1);
    assert.equal(bench.state.tool, "exploration");
    assert.equal(live.messages.at(-1).focusTask, true);
    assert.equal(live.messages.at(-1).streaming, true);
    bench.runCommand("harmonyAgent.openWorkbench");
    assert.equal(bench.state.tool, "exploration");
    assert.deepEqual(bench.hostCommands,[]);
    await bench.send("workspaceTab", {view:"recordings"});
    assert.equal(bench.state.testView, "history");
    assert.equal(live.messages.at(-1).epoch, resumedEpoch);
    assert.equal(live.messages.at(-1).streaming, true);
    bench.setVisible(false);
    bench.clickLauncher();
    assert.equal(bench.panelCount, 1);
    assert.equal(bench.state.testView, "history");
    assert.deepEqual(bench.hostCommands,[]);
    await bench.deactivate();
    assert.equal(closed, 1);
});

test("the preview disconnects both sessions and reconnects Elements on demand", async t => {
    const calls = [];
    const nodes = [{ref:"@item",id:"item",clickable:true,visible:true}];
    let observations = 0, closed = 0, failReconnect = false;
    const bench = openWorkbench(async (command, input) => {
        calls.push({command,session:input.session});
        if (command === "devices") return {devices:[{id:"phone"}]};
        if (command === "start") {
            if (failReconnect) throw new Error("fixture reconnect failed");
            return {observation:{frameId:"read-" + ++observations,nodes,quality:{complete:true}}};
        }
        if (command === "screenshot") return {path:bench.screenshotPath("captured.png")};
        assert.ok(["attach","claim","release","detach"].includes(command),command);
        return {};
    }, {
        async replayGesture() {},
    }, {
        async nextFrame() { return {data:Buffer.from([1]),width:30,height:100,mime:"image/jpeg"}; },
        async close() { closed++; },
    });
    t.after(async () => { bench.close(); await bench.deactivate(); });
    const {live} = bench;
    const liveState = () => live.messages.findLast(message => message.type==="state");
    const sendConnection = (type,epoch=liveState().epoch) => live.send({type,epoch});
    const sessionsReleased = () => calls.filter(call=>call.command==="detach").map(call=>call.session);
    await Promise.all([bench.send("ready"),live.send({type:"ready"})]);
    await bench.runCommand("harmonyAgent.inspect");
    await bench.send("elementMode",{picking:false});
    await bench.send("elementWatch",{frameId:bench.state.page.frameId,locator:{id:"item"},property:"visible"});
    assert.equal(bench.state.elements.watches.length,1);
    const session = calls.find(call=>call.command==="start").session;
    assert.equal(liveState().streaming,true);
    const previewEpoch = liveState().epoch;
    await live.send({type:"nextFrame",epoch:previewEpoch});
    const frame = live.messages.at(-1);
    assert.equal(frame.type,"frame");
    await live.send({type:"gesture",epoch:previewEpoch,geometry:frame.geometry,input:{kind:"back"}});
    assert.equal(live.messages.at(-1).error,undefined);
    const previewSession = calls.find(call=>call.command==="attach").session;
    assert.notEqual(previewSession,session);

    await bench.send("elementMode",{picking:true});
    await bench.send("screenshot");
    assert.equal(liveState().picking,true);
    assert.ok(bench.state.page);
    assert.ok(bench.state.liveImage);
    assert.notEqual(liveState().epoch,previewEpoch);
    await sendConnection("disconnect",previewEpoch);
    assert.deepEqual(sessionsReleased(),[]);
    const disconnectedEpoch = liveState().epoch;
    await sendConnection("disconnect");
    assert.deepEqual(sessionsReleased(),[previewSession,session]);
    assert.equal(closed,1);
    assert.equal(bench.state.page,undefined);
    assert.equal(bench.state.liveImage,undefined);
    assert.equal(bench.state.device,"phone");
    assert.equal(liveState().disconnected,true);
    assert.equal(liveState().streaming,false);
    assert.equal(liveState().picking,false);
    assert.equal(liveState().connected,true);

    const readsAfterDisconnect = observations;
    await sendConnection("reconnect",disconnectedEpoch);
    await bench.send("workspaceTab",{view:"recordings"});
    await bench.send("workspaceTab",{view:"inspect"});
    await bench.send("elementMode",{picking:false});
    await bench.send("elementSample");
    assert.equal(observations,readsAfterDisconnect);
    assert.equal(bench.state.page,undefined);
    assert.equal(bench.state.elements.watches.length,1);
    assert.equal(liveState().disconnected,true);

    failReconnect = true;
    await sendConnection("reconnect");
    assert.equal(bench.state.error,"fixture reconnect failed");
    assert.equal(liveState().disconnected,true);
    failReconnect = false;
    await sendConnection("reconnect");
    assert.equal(bench.state.page.frameId,"read-" + (readsAfterDisconnect + 1));
    assert.equal(liveState().disconnected,false);
    assert.equal(liveState().picking,true);
    assert.equal(bench.state.elements.watches.length,1);

    await bench.send("elementMode",{picking:false});
    assert.equal(liveState().streaming,true);
    await bench.send("startRecord",{location:"preview",stepFormat:"coordinates"});
    assert.equal(liveState().recording,true);
    await sendConnection("disconnect");
    assert.equal(liveState().disconnected,false);
    assert.equal(liveState().recording,true);
    assert.deepEqual(sessionsReleased(),[previewSession,session]);
});

test("the element overlay replaces the live frame, blocks stale touches and restores phone controls", async () => {
    const calls = [];
    const previewModes = [];
    const readingFrame = latch();
    const finishFrame = latch();
    const touching = latch();
    const finishTouch = latch();
    let captures = 0, observations = 0;
    const nodes = [{ ref: "@item", id: "item", clickable: true }];
    const bench = openWorkbench(async command => {
        calls.push(command);
        if (command === "devices") return { devices: [{ id: "phone" }] };
        if (command === "start") return { observation: { frameId: "read-" + ++observations, nodes } };
        if (command === "press") return { observation: { frameId: "pressed", nodes } };
        if (command === "screenshot") return {path:bench.screenshotPath("captured.png")};
    }, {
        async replayGesture({ device }, input) {
            assert.equal(device, "phone");
            assert.deepEqual(input, { kind: "click", x: 5, y: 8 });
            calls.push("touch");
            touching.resolve();
            await finishTouch.promise;
        },
    }, {
        onOpen({ prefetch }) { previewModes.push(prefetch); },
        async nextFrame() {
            if (++captures === 2) {
                readingFrame.resolve();
                await finishFrame.promise;
            }
            return { data: Buffer.from([1]), width: 30, height: 100, mime: "image/jpeg" };
        },
        async close() {},
    });
    const live = bench.openLive();
    await live.send({ type: "ready" });
    const epoch = live.messages.at(-1).epoch;
    await live.send({ type: "nextFrame", epoch });
    const geometry = live.messages.at(-1).geometry;
    const capture = live.send({ type: "nextFrame", epoch });
    await readingFrame.promise;
    const inspect = bench.send("view", { view: "inspect" });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ["devices","start"]);
    finishFrame.resolve();
    await Promise.all([capture, inspect]);
    assert.equal(bench.state.page.frameId, "read-1");
    assert.notEqual(live.messages.at(-1).epoch, epoch);
    assert.equal(bench.state.elements.picking, true);
    assert.deepEqual(calls, ["devices","start","screenshot"]);
    assert.equal(live.messages.at(-1).streaming, false);
    await live.send({type:"nextFrame",epoch:live.messages.at(-1).epoch});
    assert.equal(captures,2);
    const input = {kind:"click",x:5,y:8};
    await live.send({type:"gesture",epoch,geometry,input});
    assert.equal(live.messages.at(-1).type,"gestureResult");
    assert.ok(live.messages.at(-1).error);
    assert.equal(calls.includes("touch"),false);

    await bench.send("elementMode",{picking:false});
    const liveEpoch = live.messages.at(-1).epoch;
    await live.send({type:"nextFrame",epoch:liveEpoch});
    const gesture = live.send({type:"gesture",epoch:liveEpoch,geometry:live.messages.at(-1).geometry,input});
    await touching.promise;
    assert.equal(bench.state.page, undefined);
    assert.equal(bench.state.busy, true);
    await live.send({ type: "nextFrame", epoch:liveEpoch });
    await live.send({ type: "nextFrame", epoch:liveEpoch });
    await bench.send("startRecord", { location: "preview", stepFormat: "controls" });
    await bench.send("view", { view: "history" });
    await bench.send("action", { command: "press", ref: "@item", frameId: "read-1" });
    assert.equal(captures, 5);
    assert.deepEqual(calls, ["devices", "start", "screenshot", "attach", "claim", "touch"]);
    finishTouch.resolve();
    await gesture;
    assert.equal(captures, 5);
    assert.deepEqual(calls.slice(-2), ["release", "start"]);
    assert.equal(bench.state.tool, "inspect");
    assert.equal(bench.state.page.frameId, "read-2");
    await bench.send("action", { command: "press", ref: "@item", frameId: "read-1" });
    assert.equal(calls.at(-1), "start");
    await bench.send("action", { command: "press", ref: "@item", frameId: "read-2" });
    assert.equal(bench.state.page.frameId, "pressed");
    assert.equal(bench.state.draft, undefined);
    assert.deepEqual(bench.state.aiResults, {});
    assert.deepEqual(previewModes, [true]);
    await bench.deactivate();
});

test("leaving element selection during a capture queues the next frame on the same reader", async () => {
    const readStarted = latch(), finishRead = latch(), observationStarted = latch(), finishObservation = latch();
    const reads = [], calls = [];
    let opened = 0;
    const bench = openWorkbench(async command => {
        calls.push(command);
        if (command==="devices") return {devices:[{id:"phone"}]};
        if (command==="start") {
            observationStarted.resolve();
            await finishObservation.promise;
            return {observation:{frameId:"inspect",nodes:[]}};
        }
    },{},{
        onOpen() { opened++; },
        async nextFrame({discardBuffered}) {
            reads.push(discardBuffered);
            if (reads.length===2) {
                readStarted.resolve();
                await finishRead.promise;
            }
            return {data:Buffer.from([1]),width:30,height:100,mime:"image/jpeg"};
        },
        async close() {},
    });
    const live = bench.openLive();
    await live.send({type:"ready"});
    const epoch = live.messages.at(-1).epoch;
    await live.send({type:"nextFrame",epoch});
    const interrupted = live.send({type:"nextFrame",epoch});
    await readStarted.promise;

    const inspecting = bench.send("workspaceTab",{view:"inspect"});
    await observationStarted.promise;
    await bench.send("workspaceTab",{view:"network"});
    const resume = live.messages.at(-1);
    assert.equal(resume.streaming,true);
    assert.notEqual(resume.epoch,epoch);
    const next = live.send({type:"nextFrame",epoch:resume.epoch});
    finishRead.resolve();
    finishObservation.resolve();
    await Promise.all([interrupted,next,inspecting]);
    const frames = live.messages.filter(message=>message.type==="frame");
    assert.deepEqual(frames.map(frame=>frame.epoch),[epoch,resume.epoch]);
    assert.deepEqual(reads,[true,false,true]);
    assert.deepEqual(calls,["devices","start"]);
    assert.equal(opened,1);
    await bench.deactivate();
});

test("returning to element selection reuses the snapshot until live pixels change or the user refreshes", async t => {
    const calls = [];
    let observations = 0, pixel = 1, readers = 0;
    const bench = openWorkbench(async command => {
        calls.push(command);
        if (command === "devices") return {devices:[{id:"phone"}]};
        if (command === "start") return {observation:{frameId:"pick-" + ++observations,nodes:[]}};
        if (command === "screenshot") return {path:bench.screenshotPath(`pick-${observations}.png`)};
        assert.fail("Unexpected device command: " + command);
    },{},{
        onOpen() { readers++; },
        async nextFrame() { return {data:Buffer.from([pixel]),width:30,height:100,mime:"image/jpeg"}; },
        async close() {},
    },undefined,[],vscode => {
        const createPanel = vscode.window.createWebviewPanel;
        vscode.window.createWebviewPanel = (...args) => {
            const panel = createPanel(...args);
            panel.webview.asWebviewUri = () => "file:///test/pick.png";
            return panel;
        };
    });
    t.after(()=>bench.deactivate());
    const live = bench.openLive();
    await live.send({type:"ready"});
    const nextFrame = () => live.send({type:"nextFrame",epoch:live.messages.at(-1).epoch});
    const tab = view => bench.send("workspaceTab",{view});
    const mode = picking => bench.send("elementMode",{picking});
    await nextFrame();
    await tab("inspect");
    assert.equal(bench.state.elements.picture.frameId,"pick-1");
    await mode(false);
    await nextFrame();
    await mode(true);
    assert.equal(bench.state.elements.picture.frameId,"pick-1");
    await tab("network");
    await nextFrame();
    await tab("inspect");
    assert.equal(bench.state.page.frameId,"pick-1");
    assert.deepEqual(calls,["devices","start","screenshot"]);

    await tab("network");
    pixel = 2;
    await nextFrame();
    await tab("inspect");
    assert.equal(bench.state.elements.picture.frameId,"pick-2");
    await bench.send("observe");
    assert.equal(bench.state.elements.picture.frameId,"pick-3");
    assert.deepEqual(calls,["devices","start","screenshot","start","screenshot","start","screenshot"]);
    assert.equal(readers,1);
});

test("a running BDD case follows durable receipts while switching tools", async t => {
    const fs = require("node:fs/promises");
    const os = require("node:os");
    const path = require("node:path");
    const {setTimeout:wait} = require("node:timers/promises");
    const folder = await fs.mkdtemp(path.join(os.tmpdir(),"ha-workbench-journal-"));
    const started = latch(), finish = latch();
    const selected = {name:"Shop",uri:"file:///shop.json"};
    const condition = {selector:{id:"title"},property:"visible",equals:true};
    const plan = {version:"1",preconditions:[condition],steps:[{command:"press",input:{target:{id:"checkout"}}}],goals:[condition]};
    const given = {path:"preconditions[0]",kind:"precondition",result:{status:"passed"}};
    const when = {path:"steps[0]",kind:"command",command:"press",status:"completed"};
    const failed = {path:"goals[0]",kind:"goal",result:{status:"failed"}};
    const bench = openWorkbench(async (command,input)=>{
        if (command === "devices") return {devices:[{id:"fixture"}]};
        assert.equal(command,"execute");
        const directory = path.join(folder,"runs",input.run_id);
        await fs.mkdir(directory,{recursive:true});
        await fs.writeFile(path.join(directory,"run.json"),JSON.stringify({runId:input.run_id,status:"running",
            receipts:[given],activeStep:{...when,status:"started"}}));
        started.resolve();
        await finish.promise;
        return {status:"failed",steps:[given,when,failed],goalVerification:{status:"failed"}};
    },{},undefined,selected,[],vscode=>{
        vscode.workspace.getConfiguration = ()=>({get:(key,fallback)=>key === "stateDir" ? folder : fallback});
        vscode.workspace.openTextDocument = async ()=>({getText:()=>JSON.stringify(plan)});
    });
    let running;
    t.after(async ()=>{
        finish.resolve();
        await running;
        await bench.deactivate();
        await fs.rm(folder,{recursive:true,force:true});
    });
    await bench.live.send({type:"ready"});
    const epoch = bench.live.messages.at(-1).epoch;
    running = bench.send("run");
    await started.promise;
    await bench.send("workspaceTab",{view:"network"});
    assert.equal(bench.state.tool,"network");
    assert.equal(bench.live.messages.at(-1).epoch,epoch);
    for (let attempt=0; attempt<100 && bench.state.run.steps.length<2; attempt++) await wait(15);
    assert.deepEqual(bench.state.run.steps.map(step=>step.status),["passed","running"]);
    assert.equal(bench.state.run.bdd.steps.find(step=>step.path==="steps[0]").text,"Tap checkout");
    finish.resolve();
    await running;
    assert.equal(bench.state.tool,"network");
    await bench.send("workspaceTab",{view:"recordings"});
    assert.equal(bench.state.testView,"run");
    assert.equal(bench.state.run.entry.status,"failed");
    assert.deepEqual(bench.state.run.steps.map(step=>step.status),["passed","completed","failed"]);
});

test("stopping a control run or closing a mixed replay freezes confirmed and uncertain steps without retrying", {timeout:12000},async t=>{
    const condition={selector:{id:"title"},property:"visible",equals:true};
    const press={command:"press",input:{target:{id:"checkout"}}};
    const gesture={command:"deviceGesture",input:{kind:"click",x:5,y:6}};
    for (const mixed of [false,true]) {
        const plan={version:"1",steps:[press,mixed?gesture:press,press],
            ...(!mixed && {preconditions:[condition],goals:[condition]})};
        const started=latch(), commands=[];
        const folder=mkdtempSync(path.join(workbenchFixtures,"interrupt-"));
        let signal;
        const bench=openWorkbench(async (command,input,options)=>{
            commands.push(command);
            if (command==="devices") return {devices:[{id:"fixture"}]};
            if (command==="schema") return {"x-harmony-plan-features":["deviceGesture"]};
            if (["start","detach"].includes(command)) return {};
            assert.equal(command,mixed?"run":"execute");
            const directory=path.join(folder,"runs",input.run_id);
            await mkdir(directory,{recursive:true});
            await writeFile(path.join(directory,"run.json"),JSON.stringify({
                schema:"harmony-run/1",runId:input.run_id,status:"running",frames:[],
                receipts:[{path:"steps[0]",kind:"command",command:"press",status:"completed"}],
                activeStep:{path:"steps[1]",kind:"command",command:plan.steps[1].command,basisFrameId:"pending"}
            }));
            signal=options.signal;
            started.resolve();
            return new Promise((resolve,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true}));
        },{},undefined,{name:"Shop",uri:"file:///shop.json"},[],vscode=>{
            vscode.workspace.getConfiguration=()=>({get:(key,fallback)=>key==="stateDir"?folder:fallback});
            vscode.workspace.openTextDocument=async()=>({getText:()=>JSON.stringify(plan)});
        });
        t.after(()=>bench.deactivate());
        await bench.send("ready");
        const running=bench.send("run");
        await started.promise;
        await bench.send("workspaceTab",{view:"network"});
        const {id,device,canStop}=bench.state.activeRun;
        assert.equal(device,"fixture");
        assert.equal(canStop,true);
        await bench.send("stopRun",{id:"retired"});
        assert.equal(signal.aborted,false);
        if (mixed) bench.close();
        else await bench.send("stopRun",{id});
        await running;
        assert.equal(signal.aborted,true);
        assert.equal(commands.filter(cmd=>cmd==="run"||cmd==="execute").length,1);
        assert.equal(commands.at(-1),"detach");
        if (mixed) await bench.clickLauncher();
        await bench.send("workspaceTab",{view:"recordings"});
        await bench.send("report",{id});
        assert.equal(bench.state.activeRun,undefined);
        assert.equal(bench.state.run.entry.status,"cancelled");
        assert.deepEqual(bench.state.run.steps.map(s=>s.status),["completed","unknown"]);
        assert.equal(bench.state.run.steps[1].before,"pending");
        assert.equal(commands.includes("report"),false);
        await bench.deactivate();
    }
});

test("a stop between session start and the first replay input prevents dispatch", {timeout:8000},async t=>{
    const plan={version:"1",steps:[{command:"back",input:{}}]};
    const starting=latch(),resume=latch(),commands=[];
    const bench=openWorkbench(async command=>{
        commands.push(command);
        if (command==="devices") return {devices:[{id:"fixture"}]};
        if (command==="start") {starting.resolve();await resume.promise;}
        return {};
    },{},undefined,{name:"Back",uri:"file:///back.json"},[],vscode=>{
        vscode.workspace.openTextDocument=async()=>({getText:()=>JSON.stringify(plan)});
    });
    t.after(async()=>{resume.resolve();await bench.deactivate();});
    await bench.send("ready");
    const running=bench.send("run");
    await starting.promise;
    await bench.send("stopRun",{id:bench.state.activeRun.id});
    assert.equal(bench.state.activeRun.stopping,true);
    resume.resolve();
    await running;
    assert.deepEqual(commands,["devices","start","detach"]);
    assert.equal(bench.state.run.entry.status,"cancelled");
});

test("an offline case can select either phone without losing edits or reusing live targets", async t=>{
    let devices=[],confirm=false;
    const reads=[];
    const bench=openWorkbench(async (command,input)=>{
        if (command==="devices") return {devices:devices.map(id=>({id}))};
        if (command==="start") {
            reads.push(input.device);
            return {observation:{frameId:"page-"+input.device,quality:{complete:true},nodes:[
                {ref:"@item",id:"button-"+input.device,text:"Continue",type:"Button",visible:true,enabled:true,clickable:true,
                    bounds:{left:10,right:100,top:20,bottom:60}}
            ]}};
        }
        assert.equal(command,"detach");
        return {};
    },{},undefined,undefined,[],vscode=>{
        vscode.window.showWarningMessage=async (_text,_options,proceed)=>confirm ? proceed : undefined;
    });
    t.after(()=>bench.deactivate());
    await bench.send("ready");
    await bench.send("caseNew");
    const review=()=>bench.state.caseReview;
    const id=review().id;
    await bench.send("caseEdit",{id,revision:review().revision,area:"name",name:"Checkout"});
    const revision=review().revision;
    devices=["first","second"];
    await bench.send("devices");
    assert.equal(bench.state.device,undefined);
    const inspect=()=>bench.send("caseTargets",{id,revision,area:"stepOperation",path:"steps",add:true,command:"press",live:true});
    await bench.send("device",{device:"second"});
    await inspect();
    assert.equal(review().stepTargets.live,true);
    assert.match(JSON.stringify(review().stepTargets.choices),/button-second/);
    await bench.send("device",{device:"first"});
    assert.equal(bench.state.device,"second");
    assert.equal(review().stepTargets.live,true);
    confirm=true;
    await bench.send("device",{device:"first"});
    assert.equal(review().stepTargets,undefined);
    await inspect();
    assert.match(JSON.stringify(review().stepTargets.choices),/button-first/);
    assert.deepEqual(reads,["second","first"]);
    assert.equal(review().name,"Checkout");
    assert.equal(review().revision,revision);
});

test("disconnected workbench rejects phone commands and refresh keeps it offline until explicit reconnect", async t=>{
    const plan={version:"1",steps:[{command:"back",input:{}}]}, commands=[];
    const bench=openWorkbench(async command=>{
        commands.push(command);
        if(command==="devices")return {devices:[{id:"fixture"}]};
        if(command==="run")return {status:"completed",steps:[]};
        return {};
    },{},undefined,{name:"Back",uri:"file:///back.json"},[],vscode=>{
        vscode.workspace.openTextDocument=async()=>({getText:()=>JSON.stringify(plan)});
    });
    t.after(()=>bench.deactivate());
    await bench.live.send({type:"ready"});
    const live=type=>bench.live.send({type,epoch:bench.live.messages.findLast(m=>m.type==="state").epoch});
    await live("disconnect");
    assert.equal(bench.state.deviceDisconnected,true);
    commands.length=0;
    for(const type of ["run","caseRun","startRecord","observe","action","screenshot","openApp","flowDebugStart"])
        await bench.send(type,{command:"back"});
    await bench.live.send({type:"phoneTask",goal:"Check the screen"});
    await bench.send("workspaceTab",{view:"inspect"});
    assert.deepEqual(commands,[]);
    await bench.send("devices");
    assert.deepEqual(commands,["devices"]);
    assert.equal(bench.state.deviceDisconnected,true);
    await bench.send("workspaceTab",{view:"recordings"});
    await live("reconnect");
    await bench.send("run");
    assert.deepEqual(commands,["devices","start","run","detach"]);
});

test("an acknowledged inspector gesture remains successful when controls cannot be read", async () => {
    let reads = 0;
    const bench = openWorkbench(async command => {
        if (command === "devices") return { devices: [{ id: "phone" }] };
        if (command === "screenshot") return {path:bench.screenshotPath("captured.png")};
        if (command === "start") {
            if (++reads === 2) throw new Error("Control tree unavailable");
            return { observation: { frameId: "read-" + reads, nodes: [] } };
        }
    }, { async replayGesture() {} }, {
        async nextFrame() { return { data: Buffer.from([1]), width: 30, height: 100, mime: "image/jpeg" }; },
        async close() {},
    });
    const live = bench.openLive();
    await live.send({ type: "ready" });
    await bench.send("view", { view: "inspect" });
    assert.equal(bench.state.elements.picture.frameId,"read-1");
    await bench.send("elementMode",{picking:false});
    const epoch = live.messages.at(-1).epoch;
    await live.send({ type: "nextFrame", epoch });
    await live.send({ type: "gesture", epoch, geometry: live.messages.at(-1).geometry, input: { kind: "back" } });
    assert.equal(live.messages.at(-1).type, "gestureResult");
    assert.equal(live.messages.at(-1).error, undefined);
    assert.equal(bench.state.error, "Control tree unavailable");
    assert.equal(bench.state.page, undefined);
    await bench.send("observe");
    assert.equal(bench.state.page.frameId, "read-3");
    assert.equal(bench.state.error, "");
    await bench.deactivate();
});

test("device changes in the inspector replace both the feed and the controls", async () => {
    let devices = ["one", "two"];
    const reads = [];
    const bench = openWorkbench(async (command, input) => {
        if (command === "devices") return { devices: devices.map(id => ({ id })) };
        if (command === "screenshot") return {path:bench.screenshotPath("captured.png")};
        if (command === "start") {
            reads.push(input.device);
            return { observation: { frameId: "page-" + input.device, nodes: [] } };
        }
    });
    const live = bench.openLive();
    await live.send({ type: "ready" });
    await bench.send("device", { device: "one" });
    await bench.send("view", { view: "inspect" });
    assert.equal(bench.state.elements.picture.frameId,"page-one");
    await bench.send("elementMode",{picking:false});
    const epoch = live.messages.at(-1).epoch;
    await live.send({ type: "device", device: "two" });
    assert.equal(bench.state.page.frameId, "page-two");
    assert.notEqual(live.messages.at(-1).epoch, epoch);
    assert.equal(live.messages.at(-1).device, "two");
    const count = live.messages.length;
    await live.send({ type: "nextFrame", epoch });
    assert.equal(live.messages.length, count);
    devices = [];
    await live.send({ type: "refresh" });
    assert.equal(bench.state.page, undefined);
    assert.equal(live.messages.at(-1).streaming, false);
    devices = ["one"];
    await live.send({ type: "refresh" });
    assert.equal(live.messages.at(-1).streaming, true);
    assert.equal(bench.state.page.frameId, "page-one");
    assert.deepEqual(reads, ["one", "two", "one"]);
    await bench.deactivate();
});

test("one-click workbench recording retains acknowledged steps across a failed action and page refresh", async () => {
    let starts = 0, replayFails = false;
    const requests = [];
    const observed = { frameId: "current", nodes: [{ ref: "@button", id: "hello", clickable: true }] };
    const bench = openWorkbench(async (command, input) => {
        requests.push([command, input]);
        if (command === "devices") return { devices: [{ id: "test" }] };
        if (command === "start") starts++;
        if (command === "back") throw new Error("Device stopped responding");
        if (command === "run" || command === "report") return {status:replayFails?"failed":"completed",
            goalVerification:{status:"not_requested"}};
        return { observation: observed, afterFrameId: observed.frameId };
    });
    await bench.send("devices");
    await bench.send("startRecord", { location: "preview", stepFormat: "controls" });
    assert.equal(starts, 1);
    await bench.send("action", { command: "press", ref: "@button", frameId: "old" });
    assert.equal(bench.state.draft.steps.length, 0);
    await bench.send("action", { command: "press", ref: "@button", frameId: "current" });
    await bench.send("action", { command: "back", frameId: "current" });
    assert.match(bench.state.error, /stopped responding/);
    assert.equal(bench.state.page, undefined);
    assert.equal(bench.state.draft.steps.length, 1);
    await bench.send("observe");
    await bench.send("stopRecord");
    await bench.send("startRecord", { location: "preview", stepFormat: "controls" });
    assert.equal(bench.state.recording, false);
    assert.equal(bench.state.draft.steps.length, 1);
    await bench.send("savePlan");
    assert.deepEqual(bench.saved, { version: "1", steps: [{ command: "press", input: { target: { id: "hello" } } }] });
    assert.deepEqual(bench.state.planSummary, { source: "workflow", stepCount: 1, commands: ["press"], hasGoal: false, controlFlow: [],
        rows:[{kind:"press",detail:"hello"}],initialChecks:[],finalChecks:[] });
    assert.deepEqual(bench.state.caseExplorationCheckpoints,{"steps[0]":0});
    requests.length = 0;
    await bench.send("run");
    assert.deepEqual(requests.map(([command]) => command), ["start", "run", "detach"]);
    const id = bench.state.run.entry.id;
    assert.equal(requests[1][1].run_id, id);
    assert.equal(bench.state.run.entry.status, "completed");
    await bench.send("report", { id });
    assert.equal(bench.state.run.cleanup, "detached");
    replayFails = true;
    requests.length = 0;
    await bench.send("run");
    assert.deepEqual(requests.map(([command])=>command),["start","run","detach"]);
    const [,run,cleanup] = requests;
    assert.equal(cleanup[1].session,run[1].session);
    assert.equal(bench.state.run.entry.status,"failed");
    assert.equal(bench.state.run.cleanup,"detached");
    await bench.send("report",{id:bench.state.run.entry.id});
    assert.equal(bench.state.run.entry.status,"failed");
    assert.equal(bench.state.run.cleanup,"detached");
});

test("the phone preview records stable actions and lets users cancel unlocatable or unsupported gestures", async t => {
    const {prompts,host} = coordinateChoices();
    let frame = 0, focused = false, overlapped = false;
    const bounds = (left,top,right,bottom)=>({left,top,right,bottom});
    const node = (ref,fields)=>({ref,visible:true,bundleName:"test.phone",...fields});
    const observation = () => ({frameId:"view-"+ ++frame,quality:{complete:true},nodes:[
        node("@root",{type:"Page",bounds:bounds(0,0,100,200)}),
        node("@list",{parent:"@root",id:"items",type:"List",scrollable:true,bounds:bounds(20,40,80,175)}),
        node("@button",{parent:"@list",id:"open",type:"Button",clickable:true,bounds:bounds(28,50,72,75)}),
        node("@caption",{parent:"@button",type:"Text",text:"Open",bounds:bounds(35,55,57,66)}),
        node("@input",{parent:"@root",id:"query",type:"TextInput",editable:true,focused,bounds:bounds(10,8,78,34)}),
        ...(overlapped ? [node("@overlay",{parent:"@root",id:"popup",type:"Button",clickable:true,bounds:bounds(32,52,63,70)})] : []),
    ]});
    const actions = [];
    const bench = openWorkbench(async (command,input)=>{
        if (command === "devices") return {devices:[{id:"phone"}]};
        if (command === "start") return {observation:observation()};
        assert.ok(["press","scroll","fill","back"].includes(command),command);
        actions.push([command,structuredClone(input)]);
        if (command === "press") focused = input.target.ref === "@input";
        return {observation:observation(),action:{dispatched:"acknowledged"}};
    },{
        async replayGesture(){assert.fail("Control recording must dispatch a locator-backed action");}
    },{
        async nextFrame(){return {data:Buffer.from([1]),width:100,height:200,mime:"image/jpeg"};},
        async close(){}
    },undefined,[],host);
    t.after(()=>bench.deactivate());
    const live = bench.openLive();
    await live.send({type:"ready"});
    await bench.send("startRecord", { location: "preview", stepFormat: "controls" });
    const {epoch} = live.messages.at(-1);
    await live.send({type:"nextFrame",epoch});
    const {geometry} = live.messages.at(-1);
    const send = (input,anchor) => live.send({type:"gesture",epoch,geometry,input,anchor});
    const tap = {kind:"click",x:44,y:60};
    await send({kind:"typeText",text:"before focus"});
    assert.match(prompts[0].message,/input field/);
    assert.doesNotMatch(prompts[0].options.detail,/before focus/);
    assert.equal(live.messages.at(-1).cancelled,true);
    overlapped = true;
    await send(tap);
    assert.match(prompts[1].message,/overlap/);
    assert.equal(live.messages.at(-1).cancelled,true);
    overlapped = false;
    await send({...tap,kind:"longClick"});
    assert.match(prompts[2].message,/gesture/);
    assert.equal(live.messages.at(-1).cancelled,true);
    assert.ok(prompts.every(p=>p.options.modal));
    assert.equal(bench.state.draft.steps.length,0);
    assert.deepEqual(actions,[]);
    await send(tap);
    await send({kind:"swipe",x:30,y:188,toX:30,toY:80},{x:30,y:145});
    await send({kind:"click",x:40,y:18});
    await send({kind:"typeText",text:"cart"});
    await send({kind:"back"});
    assert.equal(prompts.length,3);
    assert.deepEqual(actions.map(([command,input])=>[command,input.target?.ref]),[
        ["press","@button"],["scroll","@list"],["press","@input"],["fill","@input"],["back",undefined],
    ]);
    await bench.send("stopRecord");
    await bench.send("savePlan");
    const target = id=>({id,bundleName:"test.phone"});
    assert.deepEqual(bench.saved.steps,[
        {command:"press",input:{target:target("open")}},
        {command:"scroll",input:{target:target("items"),direction:"down"}},
        {command:"press",input:{target:target("query")}},
        {command:"fill",input:{target:target("query"),text:"cart"}},
        {command:"back",input:{}},
    ]);
});

test("start and end checks can each be saved on their own", () => {
    const node = { selector: { id: "hello" } };
    const steps = [{ command: "back", input: {} }];
    const onlyStart = recordedPlan(steps, node);
    const onlyEnd = recordedPlan(steps, undefined, node, "visible", true);
    assert.ok(onlyStart.preconditions);
    assert.equal(onlyStart.goals, undefined);
    assert.equal(onlyEnd.preconditions, undefined);
    assert.deepEqual(onlyEnd.goals, [{ selector: node.selector, property: "visible", equals: true }]);
});

test("recording review reorders executable steps and rejects operations from the old order",async t=>{
    const snapshot={frameId:"draft",nodes:["first","second","third"].map(id=>({ref:"@"+id,id,clickable:true}))};
    const bench=openWorkbench(async command=>command==="devices" ? {devices:[{id:"phone"}]} : {observation:snapshot});
    t.after(()=>bench.deactivate());
    await bench.send("devices");
    await bench.send("startRecord",{location:"preview",stepFormat:"controls"});
    for (const node of snapshot.nodes) await bench.send("action",{command:"press",ref:node.ref,frameId:"draft"});
    await bench.send("moveRecordedStep",{from:0,to:2,revision:0});
    assert.equal(bench.state.draft.steps[0].input.target.id,"first");
    await bench.send("stopRecord");
    await bench.send("moveRecordedStep",{from:0,to:2,revision:0});
    await bench.send("removeStep",{index:0,revision:0});
    await bench.send("moveRecordedStep",{from:2,to:-1,revision:1});
    await bench.send("removeRecordedSteps",{indices:[2,0],revision:0});
    assert.equal(bench.state.draft.steps.length,3);
    await bench.send("removeRecordedSteps",{indices:[2,0],revision:1});
    assert.deepEqual(bench.state.draft.steps.map(step=>step.input.target.id),["third"]);
    await bench.send("undoRecordedRemoval",{revision:2});
    assert.deepEqual(bench.state.draft.steps.map(step=>step.input.target.id),["second","third","first"]);
    await bench.send("savePlan");
    assert.deepEqual(bench.saved.steps.map(step=>step.input.target.id),["second","third","first"]);
});

test("live screen recording rejects obsolete frames and saves only acknowledged gestures", async () => {
    const calls = [];
    const gestures = [];
    let width = 100;
    const bench = openWorkbench(async (command, input) => {
        calls.push([command, input]);
        if (command === "devices") return { devices: [{ id: "phone" }] };
    }, {
        async replayGesture(_, gesture) {
            if (gesture.kind === "longClick") throw new Error("Gesture failed");
            gestures.push(gesture);
        },
    }, {
        async nextFrame() { return { data: Buffer.from([1]), width, height: 200, mime: "image/jpeg" }; },
        async close() {},
    });
    const live = bench.openLive();
    await live.send({ type: "ready" });
    const epoch = live.messages.at(-1).epoch;
    await live.send({ type: "nextFrame", epoch });
    const first = live.messages.at(-1).geometry;
    await bench.send("startRecord", { location: "preview", stepFormat: "coordinates" });
    assert.equal(bench.state.draft.location, "preview");
    assert.equal(bench.state.draft.stepFormat, "coordinates");
    const click = { kind: "click", x: 12, y: 31 };
    const back = { kind: "back" };
    const double = { ...click, kind: "doubleClick" };
    const pinch = { kind: "pinch", fingers: [
        { x: 90, y: 79, toX: 48, toY: 79 }, { x: 110, y: 79, toX: 152, toY: 79 }
    ] };
    const home = { kind: "home" };
    const recents = { kind: "recents", x: 99, y: 198, toX: 99, toY: 120 };
    const typed = { kind: "typeText", text: "工作台 test 'value'" };
    const send = (input, geometry) => live.send({ type: "gesture", epoch, geometry, input });
    await send(click, first);
    await send({ ...click, kind: "longClick" }, first);
    assert.equal(live.messages.at(-1).error, "Gesture failed");
    width = 200;
    await live.send({ type: "nextFrame", epoch });
    const second = live.messages.at(-1).geometry;
    assert.notEqual(first, second);
    await send(back, first);
    assert.equal(bench.state.draft.steps.length, 1);
    await send({ ...pinch, fingers: [{ ...pinch.fingers[0], toX: 200 }, pinch.fingers[1]] }, second);
    assert.equal(bench.state.draft.steps.length, 1);
    await send(back, second);
    for (const action of [double, pinch, typed, home, recents]) await send(action, second);
    assert.deepEqual(gestures, [click, back, double, pinch, typed, home, recents]);
    await live.send({ type: "stopRecord" });
    assert.equal(bench.state.recording, false);
    await bench.send("workspaceTab", { view: "network" });
    assert.equal(bench.state.tool, "network");
    assert.equal(live.messages.at(-1).epoch, epoch);
    assert.deepEqual(bench.state.draft.steps.map(step => step.input), gestures);
    await send(click, second);
    assert.equal(gestures.length, 7);
    await bench.runCommand("harmonyAgent.askAI");
    assert.equal(bench.state.tool, "exploration");
    await bench.send("workspaceTab", { view: "recordings" });
    assert.equal(bench.panelCount, 1);
    await bench.send("savePlan");
    assert.equal(bench.saved.format, "harmony-agent.device-recording");
    assert.deepEqual(bench.state.planSummary, {
        source: "coordinates", stepCount: 7, commands: ["click", "back", "doubleClick", "pinch", "typeText"],
        hasGoal: false, controlFlow: [], initialChecks: [], finalChecks: [],
        rows: [{kind:"click",detail:"(12, 31)"},{kind:"back",detail:""},{kind:"doubleClick",detail:"(12, 31)"},
            {kind:"pinch",detail:""},{kind:"typeText",detail:""},{kind:"home",detail:""},{kind:"recents",detail:""}],
    });
    assert.deepEqual(bench.saved.steps.map(s => s.input), gestures);
    assert.ok(Number.isInteger(bench.saved.steps[1].delayMs));
    await bench.deactivate();
    const sessions = calls.filter(([command]) => command !== "devices");
    assert.deepEqual(sessions.map(([command]) => command),
        ["attach", ...Array.from({length: gestures.length + 1}, () => ["claim", "release"]).flat(), "detach"]);
    assert.equal(new Set(sessions.map(([, input]) => input.session)).size, 1);
});

test("phone gestures flush before saving, replay in order, and remain readable in history", async () => {
    let capture, stopped = 0;
    const discard = coordinateChoices(false,true);
    const replayed = [];
    const step = { command: "deviceGesture", input: { kind: "click", x: 10, y: 20 }, label: "10, 20" };
    const bench = openWorkbench(async () => ({ devices: [{ id: "phone" }] }), {
        async startRecorder(options) {
            capture = options;
            return { async stop() { stopped++; capture.onStep(step); } };
        },
        validateGesture() {},
        async replayGesture(target, input) { target.onDispatch?.(); replayed.push([target.device, input.kind]); },
    }, undefined, undefined, [], discard.host);
    await bench.send("devices");
    await bench.send("startRecord", { location: "phone", stepFormat: "coordinates" });
    assert.equal(bench.state.draft.location, "phone");
    assert.equal(bench.state.draft.stepFormat, "coordinates");
    assert.equal(capture.withControls, true); // Can switch to elements without dropping touches.
    capture.onStep({ command: "deviceGesture", input: { kind: "back" }, label: "" });
    assert.equal(bench.state.draft.steps.length, 1);
    await bench.send("stopRecord");
    assert.equal(stopped, 1);
    assert.equal(bench.state.draft.steps.length, 2);
    await bench.send("savePlan");
    assert.equal(bench.saved.format, "harmony-agent.device-recording");
    await bench.send("run");
    assert.deepEqual(replayed, [["phone", "back"], ["phone", "click"]]);
    assert.equal(bench.state.run.entry.status, "completed");
    assert.equal(bench.state.run.goalStatus, "not_requested");
    await bench.send("report", { id: bench.state.run.entry.id });
    assert.deepEqual(bench.state.run.steps.map(s => s.command), ["back", "click"]);
    bench.saved.steps.push({ command: "deviceGesture", input: { kind: "unsupported" } });
    await bench.send("run");
    assert.equal(bench.state.run.entry.status, "rejected");
    assert.equal(replayed.length, 2);
    await bench.send("startRecord", { location: "phone", stepFormat: "coordinates" });
    await bench.send("discardRecord");
    assert.equal(stopped, 2);
    assert.equal(bench.state.draft.steps.length,1);
    assert.equal(discard.prompts[0].options.modal,true);
    await bench.send("discardRecord");
    assert.equal(bench.state.draft, undefined);
    await bench.send("startRecord", { location: "phone", stepFormat: "coordinates" });
    bench.close();
    await bench.deactivate();
    assert.equal(stopped, 3);
});

test("device history keeps step timing across waits, dispatch errors and cancellation", async t => {
    const plan = {format:"harmony-agent.device-recording",version:1,steps:[
        {command:"deviceGesture",input:{kind:"back"},delayMs:30},
        {command:"deviceGesture",input:{kind:"home"},delayMs:30},
    ]};
    const dispatched = [];
    let claim;
    const bench = openWorkbench(async command=>{
        if (command==="devices") return {devices:[{id:"phone"}]};
        if (command==="claim") claim?.resolve();
        return {};
    },{async replayGesture(target,gesture) {
        target.onDispatch?.();
        dispatched.push(gesture.kind);
        if (gesture.kind==="home") throw new Error("test dispatch error");
    }},undefined,{uri:"file:///recording.json",name:"recording.json"},[],vscode=>{
        vscode.workspace.fs.readFile = async ()=>Buffer.from(JSON.stringify(plan));
        vscode.workspace.openTextDocument = async ()=>({getText:()=>JSON.stringify(plan)});
    });
    t.after(()=>bench.deactivate());
    await bench.send("devices");
    await bench.send("run");
    await bench.send("report",{id:bench.state.run.entry.id});
    assert.deepEqual(dispatched,["back","home"]);
    assert.deepEqual(bench.state.run.steps.map(step=>step.status),["completed","unknown"]);
    for (const receipt of bench.state.run.steps) {
        assert.equal(Date.parse(receipt.at)-Date.parse(receipt.stepStartedAt),receipt.stepElapsedMs);
        assert.ok(receipt.elapsedMs>=0);
        assert.ok(receipt.stepElapsedMs>receipt.elapsedMs);
        assert.equal(receipt.startedAt,undefined);
    }

    plan.steps[0].delayMs=60000;
    claim=latch();
    const active=bench.send("run");
    await claim.promise;
    await new Promise(setImmediate);
    const id=bench.state.run.entry.id;
    assert.equal(bench.state.run.steps[0].status,"running");
    await bench.send("stopRun",{id});
    await active;
    await bench.send("report",{id});
    const [cancelled]=bench.state.run.steps;
    assert.equal(bench.state.run.steps.length,1);
    assert.equal(cancelled.status,"cancelled");
    assert.ok(cancelled.stepElapsedMs>=0 && cancelled.stepElapsedMs<cancelled.delayMs);
    assert.equal(Date.parse(cancelled.at)-Date.parse(cancelled.stepStartedAt),cancelled.stepElapsedMs);
    assert.equal(cancelled.elapsedMs,undefined);
    assert.equal(cancelled.dispatched,undefined);
    assert.deepEqual(dispatched,["back","home"]);
});

test("stopping a coordinate replay during touch discovery prevents dispatch, while a sent input remains unknown", {timeout:8000},async t=>{
    const plan={format:"harmony-agent.device-recording",version:1,steps:[
        {command:"deviceGesture",input:{kind:"recents",x:30,y:98,toX:30,toY:60}},
        {command:"deviceGesture",input:{kind:"home"}},
    ]};
    for (const sent of [false,true]) {
        const waiting=latch(),resume=latch(),dispatched=[];
        const bench=openWorkbench(async command=>command==="devices" ? {devices:[{id:"phone"}]} : {},{
            async replayGesture(target,gesture) {
                const dispatch=()=>{target.onDispatch?.();dispatched.push(gesture.kind);};
                if (sent) dispatch();
                waiting.resolve();
                await resume.promise;
                if (!sent) {
                    if (target.isCurrent && !target.isCurrent()) throw new Error("Stopped before dispatch");
                    dispatch();
                }
                throw new Error("No acknowledgement");
            },
        },undefined,{uri:"file:///recording.json",name:"recording.json"},[],vscode=>{
            vscode.workspace.openTextDocument=async()=>({getText:()=>JSON.stringify(plan)});
        });
        t.after(()=>bench.deactivate());
        await bench.send("devices");
        const running=bench.send("run");
        await waiting.promise;
        const id=bench.state.activeRun.id;
        await bench.send("stopRun",{id});
        resume.resolve();
        await running;
        await bench.send("report",{id});
        assert.deepEqual(dispatched,sent?["recents"]:[]);
        assert.deepEqual(bench.state.run.steps.map(step=>step.status),[sent?"unknown":"cancelled"]);
        assert.equal(Number.isFinite(bench.state.run.steps[0].elapsedMs),sent);
        assert.equal(bench.state.run.steps[0].dispatched,undefined);
        assert.equal(bench.state.activeRun,undefined);
    }
});

test("without native layouts, a change of page needs review and the mixed workflow keeps its order", async t => {
    const {prompts,host} = coordinateChoices(true,true,true);
    const bundleName = "test.phone";
    const bounds = (left,top,right,bottom) => ({left,top,right,bottom});
    const node = (ref,props) => ({ref,bundleName,visible:true,...props});
    const observation = (frameId,nodes) => ({frameId,quality:{complete:true},nodes});
    const openBounds = bounds(0,0,40,40);
    const nextBounds = bounds(30,30,50,50);
    const firstDuplicate = bounds(4,62,28,88);
    let page = observation("first",[
        node("@open",{id:"open",type:"Button",clickable:true,bounds:openBounds}),
    ]);
    const nextPage = observation("second",[
        node("@confirm",{id:"confirm",type:"Button",clickable:true,bounds:nextBounds}),
        node("@repeat1",{id:"repeat",type:"Button",clickable:true,bounds:firstDuplicate}),
        node("@repeat2",{id:"repeat",type:"Button",clickable:true,bounds:bounds(54,62,78,88)}),
    ]);
    let capture;
    const requests = [];
    const tap = (x,y) => ({command:"deviceGesture", input:{kind:"click",x,y}, label:x+", "+y});
    const longPress = {command:"deviceGesture",input:{kind:"longClick",x:40,y:40},label:"40, 40",delayMs:20};
    const bench = openWorkbench(async (command,input) => {
        requests.push([command,input]);
        if (command === "devices") return {devices:[{id:"phone"}]};
        if (command === "start") return {observation:page};
        if (command === "schema") return {"x-harmony-plan-features":["deviceGesture"]};
        if (command === "execute") return {status:"completed",goalVerification:{status:"passed"},
            sessionCleanup:{status:"detached"}};
        assert.fail("Unexpected agent command: "+command);
    },{
        async startRecorder(options) {
            capture = options;
            return {layouts:false,async stop() {capture.onStep(longPress,undefined,unavailable(4));}};
        },
        async replayGesture() {assert.fail("Recording must not dispatch touch input");},
    },undefined,undefined,[],host);
    t.after(()=>bench.deactivate());

    await bench.send("devices");
    await bench.send("startRecord");
    assert.equal(bench.state.draft.location,"auto");
    assert.equal(capture.withControls,true);
    assert.equal(capture.withLayouts,false);
    assert.equal(bench.state.draft.phoneStatus,"recordingLayoutUnavailable");
    const unavailable=sequence=>({bundleName,sequence,issue:"recordingLayoutUnavailable"});
    page = nextPage;
    capture.onStep(tap(15,15),{id:"open",type:"Button",bundleName,bounds:openBounds},unavailable(1));
    assert.equal(bench.state.draft.location,"phone");
    await new Promise(setImmediate);
    capture.onStep(tap(40,40),{id:"confirm",type:"Button",bundleName,bounds:nextBounds},unavailable(2));
    await new Promise(setImmediate);
    capture.onStep(tap(20,70),{id:"repeat",type:"Button",bundleName,bounds:firstDuplicate},unavailable(3));
    assert.equal(requests.filter(([command])=>command==="start").length,1);
    await bench.send("stopRecord");
    assert.equal(requests.filter(([command])=>command==="start").length,2);
    assert.equal(prompts.length,3);
    assert.match(prompts[0].message,/No native layout/);
    assert.ok(prompts.every(p=>p.options.detail.includes("already performed")));
    assert.deepEqual(bench.state.draft.steps.map(step=>step.command),["press","deviceGesture","deviceGesture","deviceGesture"]);
    await bench.send("savePlan",{startRef:"@open",goalRef:"@confirm",property:"visible",expected:true});
    const locator = id => ({bundleName,id});
    assert.deepEqual(bench.saved,{
        version:"1",
        preconditions:[{selector:locator("open"),property:"visible",equals:true}],
        goals:[{selector:locator("confirm"),property:"visible",equals:true}],
        steps:[
            {command:"press",input:{target:locator("open")}},
            {command:"deviceGesture",input:{kind:"click",x:40,y:40}},
            {command:"deviceGesture",input:{kind:"click",x:20,y:70}},
            {command:"deviceGesture",input:{kind:"longClick",x:40,y:40},delayMs:20},
        ],
    });
    await bench.send("run");
    assert.deepEqual(requests.slice(-2).map(([command])=>command),["schema","execute"]);
    assert.deepEqual(requests.at(-1)[1].plan,bench.saved);
    assert.equal(bench.state.run.entry.status,"passed");
});

test("automatic preview recording waits for a clean monitor drain before sending the first action", async t => {
    const {bench,prompts,actions,screen,tap,send}=await previewRecorder(t,true);
    const release=latch();
    screen.stopMonitor=async()=>{actions.push(["stop"]);await release.promise;};
    await bench.send("startRecord");
    assert.equal(bench.state.draft.location,"auto");
    const pending=tap(12);
    await new Promise(setImmediate);
    release.resolve();
    assert.deepEqual(actions,[["stop"]]);
    assert.equal(bench.state.draft.phoneStatus,"recordingPhoneClosing");
    assert.equal(bench.state.recording,true);
    assert.equal(bench.state.draft.finishing,undefined);
    assert.equal((await pending).error,undefined);
    assert.equal(bench.state.draft.location,"preview");
    const unmatched={kind:"click",x:60,y:80};
    await send(unmatched);
    assert.equal(prompts.length,1);
    assert.match(prompts[0].options.detail,/not been sent/);
    assert.equal(bench.state.draft.stepFormat,"controls");
    assert.deepEqual(actions,[["stop"],["press","open"],["gesture",unmatched]]);
    assert.deepEqual(bench.state.draft.steps.map(step=>step.command),["press","deviceGesture"]);
    assert.deepEqual(bench.state.draft.steps[1].input,unmatched);
    await bench.send("stopRecord");
    assert.equal(actions.filter(([action])=>action==="stop").length,1);
});

test("a late physical touch during the switch to preview blocks dispatch and keeps only the phone step",async t=>{
    const {bench,prompts,actions,screen,tap}=await previewRecorder(t,true);
    const lateTouch={command:"deviceGesture",input:{kind:"click",x:91,y:12}};
    screen.stopMonitor=async capture=>{
        await new Promise(setImmediate);
        capture.onStep(lateTouch,undefined,{sequence:1,issue:"recordingLayoutUnavailable"});
    };
    await bench.send("startRecord");
    assert.match((await tap()).error,/No preview action was sent/);
    assert.equal(bench.state.recording,false);
    assert.equal(bench.state.draft.location,"phone");
    assert.deepEqual(bench.state.draft.steps,[lateTouch]);
    assert.equal(prompts.length,1);
    assert.match(prompts[0].options.detail,/already performed/);
    assert.deepEqual(actions,[]);
});

test("an incomplete monitor drain blocks the preview even if no phone step arrived",async t=>{
    const {bench,prompts,actions,screen,tap}=await previewRecorder(t);
    screen.stopMonitor=async()=>({incomplete:true});
    await bench.send("startRecord");
    assert.match((await tap()).error,/last phone action may be missing/);
    assert.equal(bench.state.recording,false);
    assert.deepEqual(prompts,[]);
    assert.deepEqual(actions,[]);
});

test("manual preview pause blocks all input, then requires a fresh tree and frame before resuming",async t=>{
    const {bench,tap,actions,view,prompts}=await previewRecorder(t);
    const {live}=bench;
    const latest=()=>live.messages.findLast(m=>m.type==="state");
    const freshFrame=async()=>{
        const {epoch}=latest();
        await live.send({type:"nextFrame",epoch});
        const {geometry,imageId}=live.messages.at(-1);
        return {epoch,geometry,imageId};
    };
    const gesture=frame=>live.send({type:"gesture",...frame,input:{kind:"click",x:15,y:15}});
    await bench.send("startRecord",{location:"preview"});
    await tap();
    const old=await freshFrame();
    await live.send({type:"pauseRecord",epoch:old.epoch});
    assert.equal(bench.state.draft.paused,true);
    assert.equal(bench.state.recording,true);
    assert.equal(bench.state.page,undefined);
    const paused=await freshFrame();
    assert.notEqual(paused.epoch,old.epoch);
    await gesture(paused);
    assert.match(live.messages.at(-1).error,/paused/);
    await bench.send("action",{command:"back"});
    await bench.send("setRecordingMode",{stepFormat:"coordinates"});
    assert.equal(bench.state.draft.stepFormat,"controls");
    assert.deepEqual(actions,[["press","open"]]);
    view.nodes[0].id="updated";
    view.nodes[0].ref="@updated";
    view.frameId="updated";
    view.quality.complete=false;
    await live.send({type:"resumeRecord",epoch:paused.epoch});
    assert.equal(bench.state.draft.paused,true);
    assert.match(bench.state.error,/still paused/);
    assert.equal(bench.state.page,undefined);
    view.quality.complete=true;
    await live.send({type:"resumeRecord",epoch:paused.epoch});
    assert.equal(bench.state.draft.paused,undefined);
    assert.equal(bench.state.page.frameId,"updated");
    assert.equal(bench.state.draft.start[0].ref,"@open");
    const active=await freshFrame();
    assert.notEqual(active.epoch,paused.epoch);
    await gesture(old);
    await gesture(paused);
    await live.send({type:"pauseRecord",epoch:old.epoch});
    assert.deepEqual(actions,[["press","open"]]);
    await gesture(active);
    assert.deepEqual(actions,[["press","open"],["press","updated"]]);
    assert.deepEqual(prompts,[]);
    assert.deepEqual(bench.state.draft.steps.map(s=>s.input.target.id),["open","updated"]);
    await bench.send("stopRecord");
});

async function previewRecorder(t,...answers) {
    const {prompts,host} = coordinateChoices(...answers);
    const view = {frameId:"page",quality:{complete:true},nodes:[
        {ref:"@open",id:"open",type:"Button",visible:true,clickable:true,bounds:{left:0,top:0,right:40,bottom:40}},
    ]};
    const actions = [];
    const screen = {pixel:1};
    const bench = openWorkbench(async (command,input) => {
        if (command === "devices") return {devices:[{id:"phone"}]};
        if (command === "start") {
            if (screen.readError) throw screen.readError;
            await screen.onRead?.();
            return {observation:view};
        }
        if (command === "press") {
            actions.push(["press",input.target.id]);
            screen.lastTarget=structuredClone(input.target);
            if (screen.pressError) throw screen.pressError;
            return {observation:view};
        }
        if (command==="claim" && screen.claim) await screen.claim();
        if (command === "schema") return {"x-harmony-plan-features":["deviceGesture"]};
        if (command === "run") {
            actions.push(["run",input.plan]);
            return {status:"completed",sessionCleanup:{status:"detached"}};
        }
        assert.ok(["attach","claim","release","detach"].includes(command),command);
    },{
        async startRecorder(capture){return {async stop(){return screen.stopMonitor?.(capture);}};},
        async replayGesture(_,input){actions.push(["gesture",input]);},
    },{
        async nextFrame(){return {data:Buffer.from([screen.pixel]),width:100,height:200,mime:"image/jpeg"};},
        async close(){},
    },undefined,[],host);
    t.after(()=>bench.deactivate());
    const live=bench.openLive();
    await live.send({type:"ready"});
    const {epoch}=live.messages.at(-1);
    const frame=()=>live.send({type:"nextFrame",epoch});
    await frame();
    const {geometry}=live.messages.at(-1);
    const send=async input => {
        await live.send({type:"gesture",epoch,geometry,input});
        return live.messages.at(-1);
    };
    const tap=(x=15)=>send({kind:"click",x,y:15});
    return {bench,tap,send,actions,prompts,screen,view,frame};
}

async function inlineRecorder(t){
    const context=await previewRecorder(t);
    const {bench}=context;
    await bench.live.send({type:"ready",recordingReview:1});
    await bench.send("startRecord",{location:"preview"});
    const state=()=>bench.live.messages.findLast(m=>m.type==="state");
    const decide=async(answer,id=state().decision?.id)=>bench.live.send({type:"recordDecision",id,answer});
    async function prompt(x){
        const result=context.tap(x);
        await new Promise(setImmediate);
        assert.ok(state().decision);
        return {result};
    }
    const review=(action,fields={})=>bench.send("recordingReview",{revision:bench.state.draft.stepRevision||0,
        id:bench.state.draft.review?.id,action,...fields});
    return {...context,state,decide,prompt,review};
}

test("inline consent waits for the exact decision, respects cancellation and does not include UI state in JSON",async t=>{
    const {bench,actions,prompt,decide,state,tap,prompts}=await inlineRecorder(t);
    const first=await prompt(85);
    const old=state().decision.id;
    await decide("cancel");
    assert.equal((await first.result).cancelled,true);
    assert.equal(actions.length,0);
    const second=await prompt(85);
    await decide("once",old);
    assert.notEqual(state().decision.id,old);
    assert.equal(actions.length,0);
    await decide("remember");
    await second.result;
    await tap(88);
    await tap(15);
    assert.equal(prompts.length,0);
    assert.deepEqual(actions.map(a=>a[0]),["gesture","gesture","press"]);
    assert.deepEqual(bench.state.draft.steps.map(s=>s.capture),["position","position",undefined]);
    await bench.send("stopRecord");
    await bench.send("savePlan");
    assert.equal(bench.saved.steps.length,3);
    assert.doesNotMatch(JSON.stringify(bench.saved),/capture|deferred|review|position|pixel|choices/);
});

test("a changed preview rejects a stale inline choice and closing the panel cancels unanswered input",async t=>{
    const {bench,prompt,decide,actions,frame,screen}=await inlineRecorder(t);
    const first=await prompt(70);
    screen.pixel++;
    await frame();
    await decide("remember");
    assert.ok((await first.result).error);
    assert.equal(bench.state.draft.autoCoordinates,undefined);
    const second=await prompt(70);
    bench.close();
    await second.result;
    assert.deepEqual(actions,[]);
});

test("a changing JPEG during lookup permits only the same paired, independently resolved element",async t=>{
    const {bench,tap,screen,view,frame,actions,prompts}=await previewRecorder(t);
    Object.assign(view.nodes[0],{bundleName:"fixture.app",hostWindowId:3,text:"Choose",checked:false});
    await bench.live.send({type:"ready",recordingReview:1});
    await bench.send("startRecord");
    screen.onRead=async()=>{
        screen.pixel++;
        await frame();
        view.nodes[0].ref="@fresh";
        view.frameId="fresh";
    };
    const result=await tap();
    assert.ok(result.waitForImage);
    assert.equal(result.error,undefined);
    assert.equal(screen.lastTarget.ref,"@fresh");
    assert.equal(bench.state.draft.steps.length,1);
    await frame();
    const old=screen.onRead;
    screen.onRead=async()=>{await old();view.nodes[0].checked=true;};
    assert.match((await tap()).error,/preview changed/);
    assert.equal(bench.state.draft.steps.length,1);
    assert.equal(bench.state.draft.uncertain,undefined);
    assert.deepEqual(actions,[["press","open"]]);
    assert.deepEqual(prompts,[]);
});

test("a frame arriving during double-tap detection must prove the same target before dispatch",async t=>{
    const {bench,screen,view,frame,actions,prompts}=await previewRecorder(t);
    Object.assign(view.nodes[0],{bundleName:"fixture.app",hostWindowId:3,text:"Choose"});
    await bench.send("startRecord",{location:"preview"});
    const tapAcrossFrame=async()=>{
        const {epoch,geometry,imageId}=bench.live.messages.findLast(m=>m.type==="frame");
        screen.pixel++;
        await frame();
        await bench.live.send({type:"gesture",epoch,geometry,imageId,input:{kind:"click",x:15,y:15}});
        return bench.live.messages.at(-1);
    };
    assert.equal((await tapAcrossFrame()).error,undefined);
    await frame();
    view.nodes[0].text="Different action";
    const stale=await tapAcrossFrame();
    assert.match(stale.error,/preview changed/);
    assert.ok(stale.waitForImage);
    assert.equal(bench.state.error,"");
    assert.deepEqual(actions,[["press","open"]]);
    assert.equal(prompts.length,0);
    assert.equal(bench.state.draft.steps.length,1);

    // The rejected click was not sent. Its fresh inspector read becomes
    // the baseline for a separate gesture, even across another clock tick.
    await frame();
    assert.equal(bench.state.page.nodes[0].text,"Different action");
    assert.deepEqual(actions,[["press","open"]]);
    assert.equal((await tapAcrossFrame()).error,undefined);
    assert.deepEqual(actions,[["press","open"],["press","open"]]);
    assert.equal(bench.state.draft.steps.length,2);
});

for (const scenario of ["same target","different target","missing proof","wrong proof","wrong drawn image"]) {
    test("a status bar update followed by a frame during tap detection: "+scenario,async t=>{
        const {bench,screen,view,actions,prompts}=await previewRecorder(t);
        Object.assign(view.nodes[0],{bundleName:"fixture.app",hostWindowId:3,text:"Choose"});
        view.nodes[0].bounds.top=10;
        view.nodes.push({ref:"@bar",visible:true,bundleName:"com.ohos.sceneboard",type:"WindowScene",
            bounds:{left:0,right:100,top:0,bottom:10}});
        await bench.send("startRecord",{location:"preview"});
        const live=bench.live;
        const {epoch,imageId:paired}=live.messages.findLast(m=>m.type==="frame");
        screen.pixel++;
        await live.send({type:"nextFrame",epoch,drawnImage:paired});
        const {geometry,imageId,compareBody}=live.messages.at(-1);
        assert.deepEqual(compareBody,{imageId:paired,top:10});

        // The user taps this image. A further frame arrives before the click is sent.
        screen.pixel++;
        await live.send({type:"nextFrame",epoch,drawnImage:scenario==="wrong drawn image" ? paired : imageId,
            ...(scenario!=="missing proof" && {sameBodyAs:scenario==="wrong proof" ? imageId : paired})});
        assert.ok(live.messages.at(-1).imageId>imageId);
        view.nodes[0].ref="@fresh";
        if (scenario==="different target") view.nodes[0].text="Different action";
        await live.send({type:"gesture",epoch,geometry,imageId,input:{kind:"click",x:15,y:15}});
        const result=live.messages.at(-1);
        assert.ok(result.waitForImage);
        if (scenario==="same target") {
            assert.equal(result.error,undefined);
            assert.equal(screen.lastTarget.ref,"@fresh");
            assert.deepEqual(actions,[["press","open"]]);
        } else {
            assert.match(result.error,/preview changed/);
            assert.deepEqual(actions,[]);
        }
        assert.equal(bench.state.draft.steps.length,actions.length);
        assert.deepEqual(prompts,[]);
    });
}

for (const scenario of ["small animation","label","owner overlap","target overlap","touching edge",
    "changed state","missing window","oversized","invalid bounds","separate patches","missing next proof",
    "wrong image","overlap during lookup","continuous changes"]) {
    test("local pixel evidence while recording: "+scenario,async t=>{
        const {bench,screen,view,actions,prompts}=await previewRecorder(t);
        const target=view.nodes[0], live=bench.live;
        Object.assign(target,{bundleName:"fixture.app",hostWindowId:3,checked:false});
        target.bounds.top=10;
        if (scenario==="missing window") delete target.hostWindowId;
        if (scenario==="label" || scenario==="owner overlap") {
            delete target.id;
            view.nodes.push({ref:"@label",parent:target.ref,type:"Text",text:"Select",visible:true,
                bundleName:"fixture.app",hostWindowId:3,bounds:{left:10,top:12,right:25,bottom:26}});
        }
        view.nodes.push({ref:"@bar",visible:true,bundleName:"com.ohos.sceneboard",type:"WindowScene",
            bounds:{left:0,right:100,top:0,bottom:10}});
        await bench.send("startRecord",{location:"preview"});
        const {epoch,geometry,imageId:paired}=live.messages.findLast(m=>m.type==="frame");
        const next=async(drawnImage,proof={})=>{
            await live.send({type:"nextFrame",epoch,drawnImage,...proof});
            return live.messages.at(-1);
        };
        const change=(imageId,left=70,top=90,width=2)=>({bodyChange:{imageId,
            bounds:{left,top,right:left+width,bottom:top+4}}});
        const tap=imageId=>live.send({type:"gesture",epoch,geometry,imageId,input:{kind:"click",x:15,y:15}});
        if (scenario==="overlap during lookup") {
            screen.onRead=async()=>{
                screen.onRead=undefined;
                screen.pixel++;
                const image=await next(paired);
                await next(image.imageId,change(paired,14,14));
            };
            await tap(paired);
        } else {
            screen.pixel++;
            const {imageId}=await next(paired);
            const proof={
                "owner overlap":change(paired,35,30),"target overlap":change(paired,14,14),
                "touching edge":change(paired,40,20),oversized:change(paired,60,90,16),
                "invalid bounds":change(paired,-1,90),"wrong image":change(imageId),
            }[scenario] ?? change(paired);
            // The first comparison extends the candidate. A second image
            // arrives while the click is pending and also needs evidence.
            screen.pixel++;
            let current=await next(imageId,proof);
            if (scenario==="continuous changes") {
                for (let i=1;i<8;i++) {
                    assert.ok(current.compareBody);
                    screen.pixel++;
                    current=await next(current.imageId,change(current.imageId-1));
                }
                assert.equal(current.compareBody,undefined);
                await tap(current.imageId-1);
            } else {
                if (scenario!=="missing next proof")
                    await next(current.imageId,change(imageId,scenario==="separate patches" ? 90 : 71));
                if (scenario==="changed state") target.checked=true;
                if (scenario==="small animation") target.ref="@fresh";
                await tap(imageId);
            }
        }
        const result=live.messages.at(-1);
        assert.ok(result.waitForImage);
        if (scenario==="small animation" || scenario==="label") {
            assert.equal(result.error,undefined);
            assert.equal(screen.lastTarget.ref,scenario==="label" ? "@label" : "@fresh");
            assert.equal(actions.length,1);
        } else {
            assert.match(result.error,/preview changed/);
            assert.deepEqual(actions,[]);
        }
        assert.equal(bench.state.draft.steps.length,actions.length);
        assert.deepEqual(prompts,[]);
    });
}

for (const scenario of ["status bar","small animation","missing proof","wrong proof","changed image",
    "unverified later frame","missing bar","changed target","missing target","target overlap"]) {
    test("early tap during independent lookup: "+scenario,async t=>{
        const {bench,screen,view,actions,prompts,tap,frame}=await previewRecorder(t,"remember");
        const target=view.nodes[0],live=bench.live;
        Object.assign(target,{bundleName:"fixture.app",hostWindowId:3,text:"Choose",checked:false});
        target.bounds.top=10;
        if (scenario!=="missing bar") view.nodes.push({ref:"@bar",visible:true,bundleName:"com.ohos.sceneboard",
            type:"WindowScene",bounds:{left:0,right:100,top:0,bottom:10}});
        await bench.send("startRecord",{location:"preview"});
        await tap(80);
        await frame();
        assert.equal(bench.state.draft.autoCoordinates,true);
        assert.equal(actions.length,1);
        actions.length=prompts.length=0;

        // Isolate the lookup after a queued tap has passed the prior gesture's
        // admission checks. Remembered consent must never replay a stale tap.
        const {LiveDevicePanel}=require("../src/liveDevicePanel");
        const allow=t.mock.method(LiveDevicePanel.prototype,"acceptsNextTap",()=>true);
        const {epoch,geometry,imageId}=live.messages.findLast(m=>m.type==="frame");
        let compared;
        screen.onRead=async()=>{
            screen.onRead=undefined;
            screen.pixel++;
            await live.send({type:"nextFrame",epoch,drawnImage:imageId});
            const image=live.messages.at(-1);
            compared=image.compareBody;
            const change=bounds=>({bodyChange:{imageId,bounds}});
            const proof={
                "missing proof":{},
                "wrong proof":{sameBodyAs:image.imageId},
                "small animation":change({left:70,top:90,right:72,bottom:94}),
                "changed image":change({left:60,top:90,right:80,bottom:110}),
                "target overlap":change({left:14,top:14,right:16,bottom:16}),
            }[scenario] ?? {sameBodyAs:imageId};
            if (scenario==="unverified later frame") screen.pixel++;
            await live.send({type:"nextFrame",epoch,drawnImage:image.imageId,...proof});
            view.frameId="fresh";
            target.ref="@fresh";
            if (scenario==="changed target") target.checked=true;
            if (scenario==="missing target") view.nodes.shift();
        };
        await live.send({type:"gesture",epoch,geometry,imageId,afterGesture:1,gestureId:2,input:{kind:"click",x:15,y:15}});
        const result=live.messages.at(-1);
        assert.equal(allow.mock.callCount(),1);
        assert.deepEqual(compared,scenario==="missing bar" ? undefined : {imageId,top:10});
        assert.ok(result.waitForImage);
        if (scenario==="status bar" || scenario==="small animation") {
            assert.equal(result.error,undefined);
            assert.equal(screen.lastTarget.ref,"@fresh");
            assert.deepEqual(actions,[["press","open"]]);
        } else {
            assert.match(result.error,/preview changed/);
            assert.deepEqual(actions,[]);
        }
        assert.equal(bench.state.draft.steps.length,1+actions.length);
        assert.equal(bench.state.draft.uncertain,undefined);
        assert.deepEqual(prompts,[]);
    });
}

test("recording from the controls list also invalidates the previously drawn phone image",async t=>{
    const {bench,view,frame,actions}=await previewRecorder(t);
    await bench.send("startRecord",{location:"preview"});
    const before=bench.live.messages.findLast(m=>m.type==="frame");
    await bench.send("action",{command:"press",ref:"@open",frameId:view.frameId});
    const status=bench.live.messages.findLast(m=>m.type==="state");
    assert.equal(status.controlImage,before.imageId+1);
    await frame();
    assert.equal(bench.live.messages.at(-1).imageId,status.controlImage);
    await bench.live.send({type:"gesture",epoch:before.epoch,geometry:before.geometry,imageId:before.imageId,
        input:{kind:"click",x:15,y:15}});
    assert.match(bench.live.messages.at(-1).error,/preview changed/);
    assert.deepEqual(actions,[["press","open"]]);
});

test("a pixel change cannot promote an incomplete, moved, ambiguous or unrelated control",()=>{
    const {sameRecordedTarget}=require("../src/controlRecording");
    const n={id:"item",type:"Button",text:"Choose",visible:true,clickable:true,ref:"@one",hostWindowId:2,
        bundleName:"fixture.app",bounds:{left:0,top:0,right:50,bottom:40}};
    const page=(nodes,truncated=false)=>pageView({quality:{complete:true,truncated},nodes},{elements:true});
    const point={x:5,y:5},origin=page([n]);
    const allowed=(p,prev=origin)=>sameRecordedTarget(prev,p,point,controlTarget(p,"press",point));
    assert.equal(allowed(page([{...n,ref:"@two"}])),true);
    for (const edit of [{text:"Pay"},{type:"Row"},{hostWindowId:3},{bounds:{...n.bounds,bottom:31}},
        {enabled:false},{bundleName:"other"},{id:"next"},{checked:true}])
        assert.equal(allowed(page([{...n,...edit}])),false);
    assert.equal(allowed(page([n,{...n,ref:"@second"}])),false);
    assert.equal(allowed(page([n],true)),false);
    assert.equal(allowed(page([n]),null),false);
});

test("a delayed click from another image or a late frame during claim cannot activate a new screen",async t=>{
    const {bench,prompt,decide,actions,frame,screen,state}=await inlineRecorder(t);
    const {epoch,geometry,imageId}=bench.live.messages.findLast(m=>m.type==="frame");
    screen.pixel++;
    await frame();
    await bench.live.send({type:"gesture",epoch,geometry,imageId,input:{kind:"click",x:15,y:15}});
    assert.match(bench.live.messages.at(-1).error,/preview changed/);
    const pending=await prompt(87);
    screen.claim=async()=>{screen.pixel++; await frame();};
    await decide("remember");
    assert.match((await pending.result).error,/preview changed/);
    assert.equal(state().autoCoordinates,false);
    assert.deepEqual(actions,[]);
});

test("historic selection uses the original frame and frozen choices offline, supports undo and rejects stale events",async t=>{
    const {bench,prompt,decide,view,actions,review}=await inlineRecorder(t);
    const pending=await prompt(85);
    await decide("once");
    await pending.result;
    view.nodes[0].id="changed";
    await bench.send("stopRecord");
    await review("open",{index:0});
    const snapshot=bench.state.draft.review;
    assert.equal(snapshot.hasImage,true);
    assert.equal(snapshot.choices[0].label,"open");
    assert.equal(snapshot.choices[0].locator,undefined);
    assert.equal(bench.live.messages.findLast(m=>m.type==="recordedFrame").id,snapshot.id);
    await review("point",{point:{x:81,y:14}});
    assert.equal(bench.state.draft.review.noMatch,true);
    await review("point",{point:{x:17,y:14}});
    assert.equal(bench.state.draft.review.selected,snapshot.choices[0].id);
    await review("apply",{choice:"forged"});
    assert.equal(bench.state.draft.steps[0].capture,"position");
    await review("apply");
    assert.equal(bench.state.draft.steps[0].input.target.id,"open");
    await review("undo");
    assert.equal(bench.state.draft.steps[0].capture,"position");
    await review("open",{index:0});
    await review("keep",{id:snapshot.id});
    assert.ok(bench.state.draft.review);
    await review("keep");
    await bench.send("savePlan");
    assert.equal(actions.length,1);
    assert.deepEqual(bench.saved.steps,[{command:"deviceGesture",input:{kind:"click",x:85,y:15}}]);
});

test("unknown preview outcomes pause the session and confirmation only records a step, never another tap",async t=>{
    const {bench,tap,actions,state,screen}=await inlineRecorder(t);
    screen.pressError=Object.assign(new Error("lost"),{details:{dispatched:"unknown"}});
    assert.ok((await tap()).error);
    const id=state().uncertain;
    assert.ok(id);
    await tap();
    await bench.live.send({type:"stopRecord"});
    assert.equal(bench.state.recording,true);
    await bench.live.send({type:"recordOutcome",id:"wrong",happened:false});
    assert.equal(state().uncertain,id);
    await bench.live.send({type:"recordOutcome",id,happened:true});
    await bench.live.send({type:"recordOutcome",id,happened:true});
    assert.equal(bench.state.draft.steps.length,1);
    assert.equal(bench.state.draft.steps[0].input.target.ref,undefined);
    assert.equal(actions.length,1);
    await tap();
    await bench.live.send({type:"recordOutcome",id:state().uncertain,happened:false});
    assert.equal(bench.state.draft.steps.length,1);
    assert.equal(actions.length,2);
});

test("deferred phone touches stay ordered and require consent before saving with no second dispatch",async t=>{
    let capture;
    const {host,prompts}=coordinateChoices();
    const bench=openWorkbench(async command=>{
        if (command==="devices") return {devices:[{id:"phone"}]};
        if (command==="start") return {observation:{frameId:"view",quality:{complete:true},nodes:[]}};
        assert.ok(["detach","schema"].includes(command));
        return {};
    },{async startRecorder(options){capture=options;return {async stop(){}};},
        async replayGesture(){assert.fail("no phone input expected");}},undefined,undefined,[],host);
    t.after(()=>bench.deactivate());
    await bench.live.send({type:"ready",recordingReview:1});
    await bench.send("startRecord");
    const touch=x=>capture.onStep({command:"deviceGesture",input:{kind:"click",x,y:10}});
    touch(1);touch(2);
    assert.deepEqual(bench.state.draft.steps.map(s=>s.capture),["pending","pending"]);
    const epoch=bench.live.messages.findLast(m=>m.type==="state").epoch;
    await bench.live.send({type:"keepPhonePositions",epoch,count:2});
    touch(3);
    await bench.send("restoreCoordinatePrompts");
    touch(4);
    await bench.send("stopRecord");
    assert.equal(prompts.length,0);
    assert.deepEqual(bench.state.draft.steps.map(s=>s.capture),["position","position","position","pending"]);
    await bench.send("savePlan");
    assert.equal(bench.saved,undefined);
    await bench.send("recordingReview",{action:"open",revision:0,index:3});
    const {id}=bench.state.draft.review;
    await bench.send("recordingReview",{action:"skip",revision:0,id});
    await bench.send("savePlan");
    assert.deepEqual(bench.saved.steps.map(s=>s.input.x),[1,2,3]);
    assert.doesNotMatch(JSON.stringify(bench.saved),/capture|pending|position/);
});

test("a verified combination can optimize an authorized fallback on stop and undo restores its original coordinates",async t=>{
    const {bench,prompt,decide,review,view}=await inlineRecorder(t);
    view.nodes=[["item","Blue"],["item","Green"],["another","Blue"]].map(([id,text],i)=>({
        id,text,ref:"@b"+i,type:"Button",clickable:true,visible:true,enabled:true,bundleName:"demo",
        bounds:{left:i*30,top:0,right:i*30+30,bottom:30}}));
    const pending=await prompt(15);
    await decide("once");
    await pending.result;
    await bench.send("stopRecord");
    assert.equal(bench.state.draft.steps[0].capture,"optimized");
    await review("undo");
    assert.equal(bench.state.draft.steps[0].capture,"position");
    assert.equal(bench.state.draft.steps[0].input.x,15);
});

function compositeControls() {
    const bounds=(left,right)=>({left,top:0,right,bottom:35});
    const make=(ref,type,props)=>({ref,type,bundleName:"demo",visible:true,enabled:true,...props});
    return [
        make("@row","Row",{id:"filter",clickable:true,checkable:true,bounds:bounds(0,35)}),
        make("@title","Text",{id:"filter",text:"On sale",parent:"@row",bounds:bounds(8,35)}),
        make("@button","Button",{clickable:true,bounds:bounds(40,80)}),
        make("@group","Row",{parent:"@button",bounds:bounds(50,70)}),
        make("@caption","Text",{parent:"@group",text:"Browse",bounds:bounds(50,70)}),
        make("@other","Button",{id:"home",clickable:true,bounds:bounds(80,100)}),
        make("@outside","Text",{text:"Browse",bounds:{left:0,top:50,right:100,bottom:80}}),
    ];
}

test("preview taps and list selection save the actionable row or scoped button caption with the correct live ref",async t=>{
    const {bench,tap,actions,prompts,view,screen}=await previewRecorder(t);
    view.nodes=compositeControls();
    const row={bundleName:"demo",id:"filter",type:"Row"};
    const label={bundleName:"demo",type:"Text",text:"Browse",within:{bundleName:"demo",type:"Button",clickable:true}};
    await bench.send("startRecord");
    await tap(3);
    assert.deepEqual(screen.lastTarget,{...row,ref:"@row"});
    await tap(15);
    assert.deepEqual(screen.lastTarget,{...row,ref:"@row"});
    await tap(45);
    assert.deepEqual(screen.lastTarget,{...label,ref:"@caption"});
    await tap(60);
    assert.deepEqual(screen.lastTarget,{...label,ref:"@caption"});
    await bench.send("action",{command:"press",ref:"@button",frameId:view.frameId});
    assert.deepEqual(screen.lastTarget,{...label,ref:"@caption"});
    assert.deepEqual(prompts,[]);
    assert.equal(actions.length,5);
    await bench.send("stopRecord");
    await bench.send("savePlan");
    assert.deepEqual(bench.saved.steps,[row,row,label,label,label].map(target=>({command:"press",input:{target}})));
});

test("native touch evidence must belong to the same row or custom button, including shared IDs",()=>{
    const nodes=compositeControls(), page=pageView({quality:{complete:true},nodes},{elements:true});
    const touch=(x,control)=>phoneControlStep(page,{command:"deviceGesture",input:{kind:"click",x,y:15}},control);
    assert.deepEqual(touch(15,{id:"filter"}).step.input.target,{bundleName:"demo",id:"filter",type:"Row"});
    const caption={text:"Browse",type:"Text",bundleName:"demo",bounds:nodes[4].bounds};
    assert.equal(touch(60,caption).step.input.target.within.type,"Button");
    const button={...caption,type:"Button",bounds:nodes[2].bounds};
    assert.equal(touch(45,button).step.input.target.text,"Browse");
    assert.equal(touch(45,{...button,text:"Changed"}).issue,"recordingPickControl");
    assert.equal(touch(60,{...caption,text:"Changed"}).issue,"recordingPickControl");
    assert.equal(touch(60,{...caption,bounds:nodes[2].bounds}).issue,"recordingPickControl");
    assert.equal(touch(60,undefined).issue,"recordingMissingTouch");
    nodes.push({...nodes[1],ref:"@other-caption",parent:undefined,bounds:{...nodes[1].bounds,right:34}});
    const changed=pageView({quality:{complete:true},nodes},{elements:true});
    assert.ok(phoneControlStep(changed,{input:{kind:"click",x:15,y:15}},{id:"filter"}).issue);
});

test("ambiguous, hidden, cross-window or obstructed captions never cause a guessed button press",async t=>{
    const {bench,tap,actions,prompts,view}=await previewRecorder(t);
    view.nodes=compositeControls();
    await bench.send("startRecord");
    for (const change of [
        n=>n.push({...n[4],ref:"@copy",parent:"@other",bounds:n[5].bounds}),
        n=>n.push({...n[4],ref:"@second",text:"Another"}),
        n=>n[4].visible=false, n=>n[4].editable=true, n=>n[4].text="secret code",
        n=>n[3].enabled=false, n=>n[4].hostWindowId="different",
        n=>n[4].bounds=n[5].bounds,
        n=>n.push({...n[5],ref:"@overlay",id:"blocking",bounds:n[4].bounds}),
    ]) {
        view.nodes=compositeControls();
        change(view.nodes);
        assert.equal((await tap(45)).cancelled,true);
    }
    assert.equal(prompts.length,9);
    assert.deepEqual(actions,[]);
    assert.deepEqual(bench.state.draft.steps,[]);
});

test("duplicate IDs of the same type remain ambiguous without a stable scope",()=>{
    const nodes=compositeControls();
    nodes.push({...nodes[0],ref:"@duplicate",bounds:nodes[5].bounds});
    const page=pageView({quality:{complete:true},nodes},{elements:true});
    assert.equal(controlTarget(page,"press",{x:3,y:10}).issue,"recordingPickControl");
});

function modalControls() {
    const bounds={left:0,top:0,right:240,bottom:300};
    const node=(ref,parent,type,fields)=>({ref,parent,type,bounds,visible:true,enabled:true,bundleName:"demo",...fields});
    const option={left:0,top:60,right:240,bottom:120};
    const text={left:12,top:70,right:178,bottom:110};
    const radio={left:180,top:65,right:230,bottom:115};
    return [
        node("old",null,"Button",{id:"old",clickable:true,bounds:option}),
        node("oldLabel","old","Text",{text:"Blue",bounds:text}),
        node("modal",null,"Dialog",{clickable:true}),
        node("stack","modal","Stack"),
        node("shade","stack","Column",{clickable:true}),
        node("sheet","stack","Column"),
        node("close","sheet","Column",{id:"close",clickable:true,bounds:{left:190,top:0,right:240,bottom:50}}),
        node("item","sheet","ListItem",{bounds:option}),
        node("choice","item","Row",{checkable:true,checked:true,clickable:true,bounds:option}),
        node("color","choice","Text",{text:"Blue",bounds:text}),
        node("radio","choice","Button",{clickable:true,bounds:radio}),
        node("mark","radio","Circle",{bounds:radio}),
    ];
}

test("recording a modal keeps the caption, close control and boundaries on the foreground layer",()=>{
    const {boundaryControls}=require("../src/controlRecording");
    const {selectNodes}=require("../media/elementsLocator");
    const view=nodes=>pageView({quality:{complete:true},nodes},{elements:true});
    const page=view(modalControls());
    const tap=(x,y)=>controlTarget(page,"press",{x,y});
    assert.equal(tap(210,20).node.ref,"close");
    const target=tap(10,65);
    assert.equal(target.node.ref,"color");
    assert.equal(target.owner.ref,"choice");
    assert.deepEqual(target.locator,tap(60,85).locator);
    assert.equal(target.locator.within.within.type,"Dialog");
    assert.deepEqual(boundaryControls(page).find(n=>n.ref==="color").selector,target.locator);
    assert.deepEqual(selectNodes(view(modalControls().slice(0,2)).nodes,target.locator),[]);
    assert.equal(tap(205,92).issue,"recordingPickControl");
    assert.ok(tap(100,270).issue);
    const touch=phoneControlStep(page,{input:{kind:"click",x:60,y:85}},{type:"Text",text:"Blue",bounds:page.nodes[9].bounds});
    assert.deepEqual(touch.step.input.target,target.locator);
});

test("a competing modal, duplicate option, interactive mask or foreign window still prevents recording",()=>{
    for (const change of [
        n=>n.push({...n[2],ref:"other"}),
        n=>n.push({...n[8],ref:"second"},{...n[9],ref:"extra",parent:"second"}),
        n=>n[4].id="named",
        n=>n[0].hostWindowId="other",
        n=>n.push({...n[6],ref:"sibling",bounds:n[9].bounds}),
        n=>n[11].clickable=true,
    ]) {
        const nodes=modalControls();change(nodes);
        const page=pageView({quality:{complete:true},nodes},{elements:true});
        assert.ok(controlTarget(page,"press",{x:65,y:95}).issue);
    }
});

for (const scenario of ["matched","new target","layout missing"]) {
    test("claimed hover cannot silently use coordinates with remembered consent: "+scenario,async t=>{
        const {ProjectRuntime}=require("../src/projectRuntime");
        const runtime={src:path.resolve(__dirname,"../dist/runtime"),python:"fake"};
        t.mock.getter(ProjectRuntime.prototype,"portable",()=>runtime);
        const calls=[],selected=[],release=latch();
        let view;
        class Worker {
            constructor({device,session}) { Object.assign(this,{device,session,ready:Promise.resolve(true)}); }
            close() {}
            async request(command,fields,choose,notify) {
                calls.push(command);
                if (command==="start") return {observation:structuredClone(view)};
                if (command==="press" && !choose(structuredClone(view))) return {skipped:true};
                if (command!=="preparePress") throw new Error("Unexpected second request");
                this.pending=true;
                await release.promise;
                this.pending=false;
                if (scenario==="layout missing") return {skipped:true};
                const observation=structuredClone(view);
                observation.frameId="fresh";
                if (scenario==="new target") observation.nodes[0].text="Changed";
                const selection=choose(observation);
                if (!selection) return {skipped:true};
                selected.push(selection);
                notify();
                return {observation,action:{dispatched:"acknowledged"}};
            }
        }
        t.mock.method(require("../src/recordingWorker"),"RecordingWorker",function(options){return new Worker(options);});
        const preview=await previewRecorder(t,"remember");
        view=preview.view;
        Object.assign(view.nodes[0],{bundleName:"fixture.app",hostWindowId:3,text:"Open"});
        const {bench,prompts,actions}=preview;
        await bench.send("startRecord",{location:"preview"});
        await preview.tap(80);
        await preview.frame();
        assert.equal(bench.state.draft.autoCoordinates,true);
        assert.equal(actions.length,1);
        calls.length=actions.length=prompts.length=0;
        const live=bench.live;
        const {epoch,geometry,imageId}=live.messages.findLast(m=>m.type==="frame");
        const frame={epoch,geometry,imageId};
        const point={x:15,y:15};
        await live.send({type:"hoverTarget",...frame,point,userMove:true,hoverId:1});
        assert.equal(live.messages.at(-1).status,"element");
        const tap={...frame,gestureId:1,input:{kind:"click",...point}};
        await live.send({type:"prepareTap",...tap});
        const pending=live.send({type:"gesture",...tap});
        await new Promise(setImmediate);
        release.resolve();
        await pending;
        const ok=scenario==="matched";
        assert.equal(selected.length,ok?1:0);
        assert.equal(bench.state.draft.steps.length,ok?2:1);
        assert.equal(calls.filter(x=>x==="preparePress").length,1);
        assert.ok(!calls.includes("press"));
        assert.deepEqual(actions,[]);
        assert.deepEqual(prompts,[]);
        assert.equal(bench.state.draft.uncertain,undefined);
        if (!ok) assert.match(live.messages.at(-1).error,/preview changed/);
    });
}

test("bundled preview refreshes provisional refs on cancel and never replays an uncertain press",async t=>{
    const {ProjectRuntime}=require("../src/projectRuntime");
    const runtime={src:path.resolve(__dirname,"../dist/runtime"),python:"fake"};
    t.mock.getter(ProjectRuntime.prototype,"portable",()=>runtime);
    const calls=[];
    let view, lost=false, closed=0;
    class Worker {
        constructor({device,session}) { Object.assign(this,{device,session,ready:Promise.resolve(true)}); }
        close(){ closed++; }
        async request(command,fields,choose){
            calls.push(command);
            const observation={...view,frameId:"page-"+calls.length};
            if (command==="start") return {observation};
            const selection=choose(observation);
            if (!selection) return {skipped:true};
            assert.equal(selection.frameId,observation.frameId);
            assert.equal(selection.locator.id,"open");
            if (lost) throw Object.assign(new Error("Lost reply"),{dispatched:"unknown"});
            return {observation,action:{dispatched:"acknowledged"}};
        }
    }
    t.mock.method(require("../src/recordingWorker"),"RecordingWorker",function(options){return new Worker(options);});
    const preview=await previewRecorder(t,false);
    view=preview.view;
    const {bench,tap,prompts,actions}=preview;
    await bench.send("startRecord",{location:"preview"});
    assert.equal((await tap(80)).cancelled,true);
    assert.equal(bench.state.page.frameId,"page-3");
    await tap();
    assert.equal(bench.state.draft.steps[0].input.target.id,"open");
    lost=true;
    assert.match((await tap()).error,/Check the phone/);
    assert.equal(bench.state.draft.steps.length,1);
    assert.deepEqual(calls,["start","press","start","press","press"]);
    assert.equal(prompts.length,1);
    assert.deepEqual(actions,[]);
    await bench.send("stopRecord");
    assert.equal(closed,1);
});

test("default preview asks before dispatch, cancellation skips and a one-off choice leaves elements on", async t=>{
    const choice = latch();
    const {bench,tap,actions,prompts,view,screen} = await previewRecorder(t,false,choice.promise,false);
    await bench.send("startRecord");
    assert.equal(bench.state.draft.stepFormat,"controls");
    view.quality.complete=false;
    assert.equal((await tap()).cancelled,true);
    assert.match(prompts[0].message,/incomplete UI tree/);
    assert.equal(bench.state.draft.steps.length,0);
    view.quality.complete=true;
    const unmatched=tap(80);
    await new Promise(setImmediate);
    assert.deepEqual(actions,[]);
    assert.equal(prompts[1].options.modal,true);
    assert.match(prompts[1].message,/No interactive element/);
    assert.match(prompts[1].options.detail,/80, 15/);
    choice.resolve(true);
    assert.equal((await unmatched).error,undefined);
    await tap();
    screen.readError=Object.assign(new Error("Bad layout"),{code:"INVALID_LAYOUT"});
    assert.equal((await tap()).cancelled,true);
    assert.equal(prompts.length,3);
    assert.deepEqual(actions,[["gesture",{kind:"click",x:80,y:15}],["press","open"]]);
    assert.deepEqual(bench.state.draft.steps.map(s=>s.command),["deviceGesture","press"]);
    assert.equal(bench.state.draft.stepFormat,"controls");
    assert.ok(!bench.state.error);
});

test("remembered preview fallback always tries elements first and ends with this recording",async t=>{
    const {bench,tap,actions,prompts,screen}=await previewRecorder(t,"remember",false);
    await bench.send("startRecord");
    await tap(80);
    assert.match(prompts[0].remember,/don't ask again/);
    assert.match(prompts[0].options.detail,/this recording.*elements first/);
    assert.equal(bench.live.messages.findLast(m=>m.type==="state").autoCoordinates,true);
    await tap();
    await bench.send("setRecordingMode",{stepFormat:"coordinates"});
    await tap(12);
    await bench.send("setRecordingMode",{stepFormat:"controls"});
    await tap(75);
    await tap(20);
    assert.equal(bench.state.draft.stepFormat,"controls");
    assert.equal(prompts.length,1);
    screen.pressError=new Error("Unknown outcome");
    assert.match((await tap()).error,/Unknown outcome/);
    assert.deepEqual(actions.map(([kind])=>kind),["gesture","press","gesture","gesture","press","press"]);
    await bench.send("stopRecord");
    assert.equal(bench.state.draft.autoCoordinates,undefined);
    await bench.send("savePlan");
    assert.deepEqual(bench.saved.steps.map(s=>s.command),["deviceGesture","press","deviceGesture","deviceGesture","press"]);
    assert.ok(!JSON.stringify(bench.saved).includes("autoCoordinates"));
    await bench.send("startRecord",{location:"preview"});
    assert.equal((await tap(80)).cancelled,true);
    assert.equal(prompts.length,2);
    assert.equal(bench.state.draft.steps.length,0);
});

test("coordinate consent excludes raw text and Home, and restoring prompts takes effect immediately",async t=>{
    const {bench,tap,send,actions,prompts}=await previewRecorder(t,"remember",false,false,false);
    await bench.send("startRecord",{location:"preview"});
    await tap(80);
    assert.equal((await send({kind:"typeText",text:"sensitive"})).cancelled,true);
    assert.equal((await send({kind:"home"})).cancelled,true);
    assert.ok(prompts.slice(1).every(p=>!p.remember && !p.options.detail.includes("sensitive")));
    await send({kind:"longClick",x:10,y:10});
    assert.equal(prompts.length,3);
    await bench.send("restoreCoordinatePrompts");
    assert.equal(bench.live.messages.findLast(m=>m.type==="state").autoCoordinates,false);
    assert.equal((await tap(80)).cancelled,true);
    assert.equal(prompts.length,4);
    assert.deepEqual(actions.map(([,input])=>input.kind),["click","longClick"]);
});

test("a stale decision cannot turn on automatic fallback",async t=>{
    const choice=latch();
    const {bench,tap,actions,prompts,screen,frame}=await previewRecorder(t,choice.promise,false);
    await bench.send("startRecord");
    const pending=tap(90);
    await new Promise(setImmediate);
    screen.pixel++;
    await frame();
    choice.resolve("remember");
    assert.match((await pending).error,/preview changed/);
    assert.equal((await tap(90)).cancelled,true);
    assert.equal(prompts.length,2);
    assert.deepEqual(actions,[]);
});

test("a changed preview invalidates pending coordinates and a failed press never retries by coordinates",async t=>{
    const choice=latch();
    const {bench,tap,actions,prompts,screen,frame}=await previewRecorder(t,choice.promise,true);
    await bench.send("startRecord",{stepFormat:"controls"});
    const pending=tap(90);
    await new Promise(setImmediate);
    assert.equal(prompts.length,1);
    screen.pixel++;
    await frame();
    choice.resolve(true);
    assert.match((await pending).error,/preview changed/);
    assert.deepEqual(actions,[]);
    screen.pressError=new Error("Acknowledgement missing");
    assert.match((await tap()).error,/Acknowledgement missing/);
    assert.deepEqual(actions,[["press","open"]]);
    assert.equal(prompts.length,1);
    assert.equal(bench.state.draft.steps.length,0);
});

test("recording mode switches preserve earlier steps, final checks and replay even when ending on coordinates",async t=>{
    const {bench,tap,actions,prompts}=await previewRecorder(t);
    await bench.send("startRecord",{stepFormat:"coordinates"});
    assert.equal(bench.state.draft.location,"auto");
    await tap();
    await bench.send("setRecordingMode",{stepFormat:"controls"});
    assert.deepEqual(bench.state.draft.start,[]);
    await tap();
    await bench.send("setRecordingMode",{stepFormat:"invalid"});
    assert.equal(bench.state.draft.stepFormat,"controls");
    await bench.send("setRecordingMode",{stepFormat:"coordinates"});
    await tap();
    await bench.send("stopRecord");
    assert.deepEqual(actions.map(a=>a[0]),["gesture","press","gesture"]);
    assert.deepEqual(prompts,[]);
    assert.equal(bench.state.draft.end[0].ref,"@open");
    await bench.send("savePlan",{goalRef:"@open",property:"visible",expected:true});
    assert.deepEqual(bench.saved.steps.map(s=>s.command),["deviceGesture","press","deviceGesture"]);
    assert.deepEqual(bench.saved.steps[1].input.target,{id:"open"});
    assert.deepEqual(bench.saved.goals[0].selector,{id:"open"});
    await bench.send("run");
    assert.deepEqual(actions.at(-1),["run",bench.saved]);
    await bench.send("startRecord");
    assert.equal(bench.state.draft.stepFormat,"controls");
});

// Exercise the bundled path with the same split between live reads and
// offline normalization as the real worker. Never launch Python or HDC.
function phoneLayoutRecorder(t,...answers) {
    const {ProjectRuntime}=require("../src/projectRuntime");
    const runtime={src:path.resolve(__dirname,"../dist/runtime"),python:"fake"};
    t.mock.getter(ProjectRuntime.prototype,"portable",()=>runtime);
    const {prompts,host}=coordinateChoices(...answers);
    const control={id:"open",type:"Button",bundleName:"demo",bounds:{left:0,top:0,right:50,bottom:50}};
    const calls=[];
    let capture,sequence,selected=false;
    const hooks={};
    class Worker {
        constructor({device,session}) { Object.assign(this,{device,session,ready:Promise.resolve(true)}); }
        close() { calls.push("close"); }
        async request(command,fields) {
            calls.push(command);
            if (command==="start") await hooks.read?.();
            if (command==="recordedLayout") await hooks.decode?.(fields.layout);
            const frameId="screen-"+calls.length;
            return {observation:{frameId,quality:{complete:true},nodes:[
                {...control,ref:"@open-"+frameId,hostWindowId:"1",displayId:"0",visible:true,enabled:true,
                    clickable:true,selected:fields?.layout.attributes.selected ?? hooks.liveSelected ?? selected},
            ]}};
        }
    }
    t.mock.method(require("../src/recordingWorker"),"RecordingWorker",function(options){return new Worker(options);});
    const bench=openWorkbench(async command=>{
        if (command==="devices") return {devices:[{id:"phone"}]};
        calls.push(command);
    },{
        async startRecorder(options){
            capture=options;
            sequence=0;
            calls.push(options.withLayouts?"monitor":"no layouts");
            await hooks.start?.(options);
            return {layouts:true,async stop(){calls.push("stop");return hooks.stop?.();}};
        },
        async replayGesture(){calls.push("replay");},
    },{async close(){}},undefined,[],v=>{host(v);hooks.editor=v;});
    t.after(()=>bench.deactivate());
    const touch=(x,hit=false)=>{
        if (hit) selected=!selected;
        const layout={attributes:{selected}};
        capture.onStep({command:"deviceGesture",input:{kind:"click",x,y:15}},hit?control:undefined,
            {layout,bundleName:control.bundleName,sequence:++sequence});
    };
    return {bench,prompts,touch,calls,hooks};
}

test("pausing auto drains a late phone touch and its layout, then restarts only the phone stream",async t=>{
    const {bench,touch,calls,hooks,prompts}=phoneLayoutRecorder(t);
    const release=latch();
    let first;
    hooks.start=capture=>{first??=capture;};
    hooks.stop=()=>touch(15,true);
    hooks.decode=()=>release.promise;
    await bench.send("devices");
    await bench.send("startRecord");
    const pausing=bench.live.send({type:"pauseRecord"});
    await new Promise(setImmediate);
    release.resolve();
    assert.equal(bench.state.draft.pausePhase,"pausing");
    assert.notEqual(bench.state.draft.paused,true);
    assert.deepEqual(calls,["start","monitor","stop","recordedLayout"]);
    await pausing;
    assert.equal(bench.state.draft.location,"phone");
    assert.equal(bench.state.draft.paused,true);
    assert.equal(bench.state.draft.steps.length,1);
    assert.equal(bench.state.draft.phoneStatus,undefined);
    touch(15);
    delete hooks.stop;
    delete hooks.decode;
    const read=latch();
    hooks.read=()=>read.promise;
    const resuming=bench.live.send({type:"resumeRecord"});
    await new Promise(setImmediate);
    read.resolve();
    assert.equal(bench.state.draft.pausePhase,"resuming");
    assert.equal(bench.state.draft.paused,true);
    assert.equal(calls.at(-1),"start");
    await resuming;
    assert.equal(bench.state.draft.location,"phone");
    assert.equal(bench.state.draft.paused,undefined);
    assert.deepEqual(calls.slice(-2),["start","monitor"]);
    first.onStep({command:"deviceGesture",input:{kind:"back"}});
    touch(15,true);
    await bench.send("stopRecord");
    assert.deepEqual(bench.state.draft.steps.map(s=>s.input.target.id),["open","open"]);
    assert.deepEqual(prompts,[]);
    assert.deepEqual(calls,["start","monitor","stop","recordedLayout","start","monitor","recordedLayout","stop","start","close"]);
});

test("an untouched auto recording can retry resume after startup failure and keeps the new first page",async t=>{
    const {bench,calls,hooks}=phoneLayoutRecorder(t);
    await bench.send("devices");
    await bench.send("startRecord");
    const firstRef=bench.state.draft.start[0].ref;
    await bench.live.send({type:"pauseRecord"});
    assert.equal(bench.state.draft.location,"auto");
    hooks.start=()=>{throw new Error("monitor unavailable");};
    await bench.live.send({type:"resumeRecord"});
    assert.equal(bench.state.draft.location,"auto");
    assert.equal(bench.state.draft.paused,true);
    assert.equal(bench.state.draft.start[0].ref,firstRef);
    assert.match(bench.state.error,/monitor unavailable/);
    delete hooks.start;
    await bench.live.send({type:"resumeRecord"});
    assert.equal(bench.state.draft.paused,undefined);
    assert.equal(bench.state.draft.location,"auto");
    assert.notEqual(bench.state.draft.start[0].ref,firstRef);
    assert.deepEqual(calls,["start","monitor","stop","start","monitor","start","monitor"]);
    await bench.send("stopRecord");
});

test("finishing a paused phone draft never records a manually changed end page or restarts capture",async t=>{
    const {bench,calls,touch}=phoneLayoutRecorder(t);
    await bench.send("devices");
    await bench.send("startRecord",{location:"phone"});
    touch(15,true);
    await bench.live.send({type:"pauseRecord"});
    await bench.live.send({type:"pauseRecord"});
    await bench.live.send({type:"stopRecord"});
    assert.equal(bench.state.recording,false);
    assert.equal(bench.state.draft.paused,undefined);
    assert.deepEqual(bench.state.draft.end,[]);
    assert.equal(bench.state.draft.steps.length,1);
    assert.deepEqual(calls,["start","monitor","recordedLayout","stop","close"]);
});

test("an unacknowledged native stop during pause ends capture without another signal or an active read",async t=>{
    const {bench,calls,touch,hooks}=phoneLayoutRecorder(t);
    hooks.stop=()=>{touch(15,true);throw new Error("stop lost");};
    await bench.send("devices");
    await bench.send("startRecord",{location:"phone"});
    await bench.live.send({type:"pauseRecord"});
    assert.equal(bench.state.recording,false);
    assert.equal(bench.state.draft.paused,undefined);
    assert.equal(bench.state.draft.phoneWarning,true);
    assert.equal(bench.state.draft.steps.length,1);
    assert.match(bench.state.error,/stop lost/);
    assert.equal(calls.filter(cmd=>cmd==="stop").length,1);
    assert.equal(calls.filter(cmd=>cmd==="start").length,1);
});

test("queued phone touches use one decision while keeping later element matches and the original order",async t=>{
    const choice=latch();
    const {bench,prompts,touch,calls}=phoneLayoutRecorder(t,choice.promise,false);
    await bench.send("devices");
    await bench.send("startRecord",{location:"phone"});
    touch(70);
    touch(80);
    await new Promise(setImmediate);
    touch(15,true);
    touch(90);
    assert.equal(prompts.length,1);
    assert.match(prompts[0].options.detail,/already performed/);
    assert.equal(bench.state.draft.steps.length,0);
    const stop=bench.send("stopRecord");
    choice.resolve("remember");
    await stop;
    assert.equal(prompts.length,1);
    assert.deepEqual(bench.state.draft.steps.map(s=>s.input.target?.id || s.input.x),[70,80,"open",90]);
    assert.deepEqual(calls.filter(cmd=>cmd!=="recordedLayout"),["start","monitor","stop","start","close"]);
    assert.deepEqual(calls.filter(cmd=>cmd!=="stop"),["start","monitor",...Array(4).fill("recordedLayout"),"start","close"]);
    await bench.send("savePlan");
    await bench.send("startRecord",{location:"phone"});
    touch(85);
    await bench.send("stopRecord");
    assert.equal(prompts.length,2);
    assert.equal(bench.state.draft,undefined);
});

test("phone decisions preserve touch order across a mode change and never replay a skipped touch",async t=>{
    const choice=latch();
    const {bench,prompts,touch,calls}=phoneLayoutRecorder(t,choice.promise,false);
    await bench.send("devices");
    await bench.send("startRecord",{stepFormat:"coordinates"});
    touch(10);
    await bench.send("setRecordingMode",{stepFormat:"controls"});
    touch(15,true);
    await new Promise(setImmediate);
    touch(20);
    touch(30);
    await bench.send("setRecordingMode",{stepFormat:"coordinates"});
    touch(40);
    await new Promise(setImmediate);
    assert.deepEqual(calls,["monitor",...Array(5).fill("recordedLayout")]);
    assert.equal(prompts.length,1);
    assert.equal(bench.state.draft.steps.length,2);
    const stop=bench.send("stopRecord");
    choice.resolve(true);
    await stop;
    assert.equal(prompts.length,2);
    assert.deepEqual(bench.state.draft.steps.map(s=>s.input.target?.id || s.input.x),[10,"open",20,40]);
    assert.deepEqual(calls.slice(6),["stop","start","close"]);
});

function finishingDraft(bench,status,count) {
    const {recording,mode,busy,draft}=bench.state;
    assert.equal(recording,false);
    assert.equal(mode,"workflow");
    assert.equal(busy,true);
    assert.equal(draft.finishing,true);
    assert.equal(draft.phoneStatus,status);
    assert.equal(draft.steps.length,count);
    assert.equal(draft.end,undefined);
}

test("stop shows an empty draft immediately, then verifies after the last native layout is decoded",async t=>{
    const {bench,prompts,touch,calls,hooks}=phoneLayoutRecorder(t);
    const decode=latch(),verify=latch();
    hooks.decode=()=>decode.promise;
    hooks.stop=()=>touch(15,true);
    await bench.send("devices");
    await bench.send("startRecord",{location:"phone"});
    hooks.read=()=>verify.promise;
    const ready=t.mock.method(require("../src/projectRuntime").ProjectRuntime.prototype,"ready");
    const stop=bench.send("stopRecord");
    try {
        await new Promise(setImmediate);
        assert.deepEqual(calls,["start","monitor","stop","recordedLayout"]);
        finishingDraft(bench,"recordingPhoneClosing",0);
        decode.resolve();
        await new Promise(setImmediate);
        assert.deepEqual(calls,["start","monitor","stop","recordedLayout","start"]);
        finishingDraft(bench,"recordingPhoneVerifying",1);
        assert.equal(bench.state.draft.steps[0].input.target.id,"open");
    } finally {
        decode.resolve();
        verify.resolve();
        await stop;
    }
    assert.equal(ready.mock.callCount(),0,"stopping uses the runtime already held by the monitor");
    assert.deepEqual(calls,["start","monitor","stop","recordedLayout","start","close"]);
    assert.deepEqual(prompts,[]);
    assert.equal(bench.state.busy,false);
    assert.deepEqual(bench.state.draft.steps.map(step=>step.input.target.id),["open"]);
    assert.equal(bench.state.draft.start[0].ref,"@open-screen-1");
    assert.equal(bench.state.draft.end[0].ref,"@open-screen-5");
    assert.equal(bench.state.draft.phoneWarning,undefined);
    assert.equal(bench.state.draft.phoneStatus,undefined);
    assert.equal(bench.state.draft.finishing,undefined);
});

for (const pending of [false,true]) {
    test(pending ? "a late unverified tap blocks a queued recording save" :
        "a queued recording save picks a folder once and writes all late steps only after final verification",async t=>{
        const {bench,touch,hooks,calls,prompts}=phoneLayoutRecorder(t);
        const folder=fixtureCaseFolder(hooks.editor);
        const choose=t.mock.method(hooks.editor.window,"showOpenDialog");
        const fs=require("node:fs");
        const drain=latch(), verify=latch();
        await bench.live.send({type:"ready",recordingReview:1});
        await bench.send("startRecord",{location:"phone"});
        touch(15,true);
        await new Promise(setImmediate);
        hooks.stop=()=>drain.promise;
        hooks.read=()=>verify.promise;
        const stop=bench.live.send({type:"stopRecord"});
        let save;
        try {
            await new Promise(setImmediate);
            finishingDraft(bench,"recordingPhoneClosing",1);
            const {finishId}=bench.state.draft;
            assert.ok(finishId);
            await bench.send("queueRecordingSave",{finishId:"expired",recordingName:"Wrong session"});
            assert.equal(choose.mock.callCount(),0);
            save=bench.send("queueRecordingSave",{finishId,recordingName:"Example"});
            await new Promise(setImmediate);
            assert.equal(choose.mock.callCount(),1);
            assert.equal(choose.mock.calls[0].arguments[0].canSelectFolders,true);
            assert.equal(bench.state.draft.queuedSaveName,"Example");
            await bench.send("queueRecordingSave",{finishId,recordingName:"Duplicate"});
            assert.equal(choose.mock.callCount(),1);
            assert.equal(bench.state.draft.queuedSaveName,"Example");
            assert.deepEqual(fs.readdirSync(folder),[]);
            if (pending) touch(80);
            else touch(15,true);
            drain.resolve();
            await new Promise(setImmediate);
            finishingDraft(bench,"recordingPhoneVerifying",2);
            assert.deepEqual(fs.readdirSync(folder),[]);
        } finally {
            drain.resolve();
            verify.resolve();
            await Promise.all([stop,save]);
        }
        assert.equal(choose.mock.callCount(),1);
        assert.deepEqual(prompts,[]);
        assert.equal(calls.includes("replay"),false);
        if (pending) {
            assert.deepEqual(fs.readdirSync(folder),[]);
            assert.equal(bench.state.draft.finishing,undefined);
            assert.deepEqual(bench.state.draft.steps.map(s=>s.capture||s.command),["press","pending"]);
        } else {
            assert.equal(bench.state.draft,undefined,bench.state.error);
            assert.match(decodeURI(bench.state.plan.uri),/Example\/workflow\.json$/);
            const plan=JSON.parse(fs.readFileSync(path.join(folder,"Example","workflow.json"),"utf8"));
            assert.deepEqual(plan.steps.map(s=>s.input.target.id),["open","open"]);
        }
    });
}

test("cancelling after verification releases the draft and a late folder result cannot save it",async t=>{
    const {bench,touch,hooks}=phoneLayoutRecorder(t);
    const folder=fixtureCaseFolder(hooks.editor);
    const picker=latch(),drain=latch();
    hooks.editor.window.showOpenDialog=()=>picker.promise;
    await bench.live.send({type:"ready",recordingReview:1});
    await bench.send("startRecord",{location:"phone"});
    touch(15,true);
    await new Promise(setImmediate);
    hooks.stop=()=>drain.promise;
    const stop=bench.live.send({type:"stopRecord"});
    let save;
    try {
        await new Promise(setImmediate);
        const {finishId}=bench.state.draft;
        save=bench.send("queueRecordingSave",{finishId,recordingName:"Cancelled"});
        await new Promise(setImmediate);
        assert.equal(bench.state.draft.choosingSaveFolder,true);
        drain.resolve();
        await new Promise(setImmediate);
        finishingDraft(bench,"recordingPhoneVerified",1);
        await bench.send("cancelRecordingSave",{finishId});
        await new Promise(setImmediate);
        assert.equal(bench.state.busy,false);
        assert.equal(bench.state.draft.queuedSaveName,undefined);
        assert.equal(bench.state.draft.finishing,undefined);
        assert.equal(bench.state.draft.finishId,undefined);
    } finally {
        drain.resolve();
        picker.resolve([hooks.editor.Uri.file(folder)]);
        await Promise.all([stop,save]);
    }
    assert.deepEqual(require("node:fs").readdirSync(folder),[]);
    assert.equal(bench.state.draft.steps.length,1);
});

test("a finishing phone draft shows late touches but locks saving, review, edits and repeat stops",async t=>{
    const {bench,prompts,touch,calls,hooks}=phoneLayoutRecorder(t);
    const drain=latch(),verify=latch();
    await bench.live.send({type:"ready",recordingReview:1});
    await bench.send("startRecord",{location:"phone"});
    touch(15,true);
    await new Promise(setImmediate);
    hooks.stop=()=>drain.promise;
    hooks.read=()=>verify.promise;
    const locked=async()=>{
        const draft=bench.state.draft,previous=calls.slice();
        await bench.send("savePlan");
        await bench.send("saveRecordingCase",{recordingName:"Early",revision:0});
        await bench.send("moveRecordedStep",{from:1,to:0,revision:0});
        await bench.send("removeStep",{index:0,revision:0});
        await bench.send("recordingReview",{action:"open",index:1,revision:0});
        await bench.send("discardRecord");
        await bench.send("startRecord",{location:"phone"});
        await bench.send("stopRecord");
        assert.equal(bench.saved,undefined);
        assert.equal(bench.state.caseReview,undefined);
        assert.deepEqual(bench.state.draft,draft);
        assert.deepEqual(calls,previous);
        assert.deepEqual(prompts,[]);
    };
    const stop=bench.live.send({type:"stopRecord"});
    try {
        await new Promise(setImmediate);
        finishingDraft(bench,"recordingPhoneClosing",1);
        assert.equal(bench.state.draft.steps[0].command,"press");
        await locked();
        touch(80);
        touch(15,true);
        await new Promise(setImmediate);
        finishingDraft(bench,"recordingPhoneClosing",3);
        assert.deepEqual(bench.state.draft.steps.map(s=>s.capture||s.command),["press","pending","press"]);
        drain.resolve();
        await new Promise(setImmediate);
        finishingDraft(bench,"recordingPhoneVerifying",3);
        await locked();
    } finally {
        drain.resolve();
        verify.resolve();
        await stop;
    }
    assert.equal(bench.state.busy,false);
    assert.equal(bench.state.draft.finishing,undefined);
    assert.equal(bench.state.draft.phoneStatus,undefined);
    assert.equal(bench.state.draft.phoneWarning,undefined);
    assert.equal(calls.filter(c=>c==="stop").length,1);
    assert.equal(calls.filter(c=>c==="start").length,2);
    await bench.send("recordingReview",{action:"open",index:1,revision:0});
    const {id}=bench.state.draft.review;
    await bench.send("recordingReview",{action:"skip",id,revision:0});
    await bench.send("savePlan");
    assert.deepEqual(bench.saved.steps.map(s=>s.command),["press","press"]);
    assert.equal(calls.includes("replay"),false);
});

for (const reason of ["incomplete drain","changed final page","monitor stop failure","final read failure"]) {
    test("phone stop warns and keeps the captured action after "+reason,async t=>{
        const {bench,prompts,touch,calls,hooks}=phoneLayoutRecorder(t);
        hooks.stop=()=>{
            touch(15,true);
            if (reason==="incomplete drain") return {incomplete:true};
            if (reason==="monitor stop failure") throw new Error("monitor stop failed");
            if (reason==="final read failure") {
                hooks.read=()=>{throw new Error("no final page");};
                return;
            }
            hooks.liveSelected=false;
        };
        await bench.send("devices");
        await bench.send("startRecord",{location:"phone"});
        await bench.send("stopRecord");
        assert.deepEqual(prompts,[]);
        assert.equal(bench.state.recording,false);
        assert.equal(bench.state.mode,"workflow");
        assert.equal(bench.state.busy,false);
        assert.equal(bench.state.draft.finishing,undefined);
        assert.equal(bench.state.draft.phoneWarning,true);
        assert.equal(bench.state.draft.phoneStatus,undefined);
        assert.equal(bench.state.draft.end.length,reason.endsWith("failure") ? 0 : 1);
        assert.deepEqual(bench.state.draft.steps.map(step=>step.input.target.id),["open"]);
        assert.deepEqual(calls,["start","monitor","stop","recordedLayout",
            ...(reason==="monitor stop failure"?[]:["start"]),"close"]);
    });
}

for (const reason of ["clean drain","incomplete drain","monitor stop failure"]) {
    test("stopping an empty phone recording leaves no temporary draft after "+reason,async t=>{
        const {bench,hooks}=phoneLayoutRecorder(t);
        hooks.stop=()=>{
            if (reason==="monitor stop failure") throw new Error("monitor stop failed");
            return {incomplete:reason==="incomplete drain"};
        };
        await bench.send("devices");
        await bench.send("startRecord",{location:"phone"});
        await bench.send("stopRecord");
        assert.equal(bench.state.recording,false);
        assert.equal(bench.state.mode,"recordings");
        assert.equal(bench.state.busy,false);
        assert.equal(bench.state.draft,undefined);
        if (reason==="clean drain") assert.equal(bench.state.error,"");
        else if (reason==="incomplete drain") assert.match(bench.state.error,/last phone action may be missing/);
        else assert.match(bench.state.error,/monitor stop failed/);
    });
}

test("automatic recording still offers the preview when phone touch capture is unavailable", async t => {
    const bench = openWorkbench(async command => {
        if (command==="devices") return {devices:[{id:"phone"}]};
        if (command==="start") return {observation:{frameId:"screen",quality:{complete:true},nodes:[]}};
    }, {
        async startRecorder() {throw new Error("Phone recorder unavailable");},
    });
    t.after(()=>bench.deactivate());
    await bench.send("devices");
    await bench.send("startRecord");
    assert.equal(bench.state.recording,true);
    assert.equal(bench.state.draft.location,"preview");
    assert.equal(bench.state.draft.phoneUnavailable,true);
    await bench.send("stopRecord");
    assert.equal(bench.state.recording,false);
});

test("phone recording never backfills stale touch evidence from the final page", async t => {
    const {prompts,host} = coordinateChoices(true,true);
    const bounds = {left:0,top:0,right:50,bottom:50};
    const observation = {frameId:"first",quality:{complete:true},nodes:[
        {ref:"@open",id:"open",type:"Button",clickable:true,visible:true,bounds},
    ]};
    let capture, reads = 0;
    const bench = openWorkbench(async command => {
        if (command === "devices") return {devices:[{id:"phone"}]};
        assert.equal(command,"start");
        reads++;
        return {observation};
    },{
        async startRecorder(options) {
            capture = options;
            return {async stop() {}};
        },
    },undefined,undefined,[],host);
    t.after(()=>bench.deactivate());
    await bench.send("devices");
    await bench.send("startRecord",{location:"phone",stepFormat:"controls"});
    const step = {command:"deviceGesture",input:{kind:"click",x:25,y:25},label:"25, 25"};
    capture.onStep(step,{id:"open",type:"Button",bounds:{...bounds,right:48}},
        {sequence:1,issue:"recordingLayoutUnavailable"});
    capture.onStep(step,{id:"open",type:"Button",bounds},{sequence:2,issue:"recordingLayoutInvalid"});
    assert.equal(reads,1);
    await bench.send("stopRecord");
    assert.equal(reads,2);
    assert.equal(prompts.length,2);
    assert.match(prompts[0].message,/No native layout/);
    assert.match(prompts[1].message,/invalid or out of sequence/);
    await bench.send("savePlan");
    assert.deepEqual(bench.saved,{format:"harmony-agent.device-recording",version:1,steps:[step,step]});
});

test("closing the single editor waits for a pending acknowledged gesture then restores the draft for review", async () => {
    let acknowledge, entered;
    const sent = new Promise(resolve => { entered = resolve; });
    const calls = [];
    const bench = openWorkbench(async command => {
        calls.push(command);
        if (command === "devices") return { devices: [{ id: "phone" }] };
    }, {
        async replayGesture() {
            await new Promise(resolve => { acknowledge = resolve; entered(); });
        },
    }, {
        async nextFrame() { return { data: Buffer.from([1]), width: 100, height: 200, mime: "image/jpeg" }; },
        async close() {},
    });
    const live = bench.openLive();
    await live.send({ type: "ready" });
    const epoch = live.messages.at(-1).epoch;
    await live.send({ type: "nextFrame", epoch });
    const geometry = live.messages.at(-1).geometry;
    await bench.send("startRecord", { location: "preview", stepFormat: "coordinates" });
    const writing = live.send({ type: "gesture", epoch, geometry, input: { kind: "click", x: 20, y: 40 } });
    await sent;
    bench.close();
    const reopening = bench.openLive();
    await reopening.send({ type: "ready" });
    acknowledge();
    await writing;
    // A command finishing on the newly opened editor must see the closed session's complete draft.
    await bench.send("devices");
    assert.equal(bench.state.recording, false);
    assert.equal(bench.state.mode, "workflow");
    assert.equal(bench.state.draft.steps.length, 1);
    assert.equal(calls.filter(command => command === "detach").length, 1);
    await bench.deactivate();
});

test("a historical summary uses its journal and reads only the requested step evidence", async t => {
    const plan = {name:"recording.json",uri:"file:///recording.json"};
    const original = {id:"original",plan,status:"failed",cleanup:"detached"};
    const trial = {id:"trial",plan,status:"passed",repairOf:original.id};
    const legacy = {id:"legacy",plan,status:"failed"};
    const record = {schema:"harmony-run/1",runId:original.id,status:"failed",frames:["frozen"],
        receipts:[{kind:"assert",path:"steps[0]",status:"failed",afterFrameId:"frozen",result:{
            status:"failed",property:"text",expected:"paid",actual:"unpaid"}}],result:{status:"failed"}};
    const calls = [];
    let frameMissing = false;
    const bench = openWorkbench(async (command,input)=>{
        if (command==="devices") return {devices:[]};
        calls.push([command,input.run_id]);
        if (command==="report") return {...record,runId:input.run_id};
        if (command==="inspect") {
            if (frameMissing) throw new Error("archived frame unavailable");
            return {frameId:input.frame_id,nodes:[]};
        }
        assert.fail(command);
    },{},undefined,plan,[original,trial,legacy]);
    t.after(()=>bench.deactivate());
    // A journal for another run must always fall back to the runtime.
    for (const entry of [original,legacy]) {
        const folder = bench.screenshotPath(path.join("runs",entry.id));
        await mkdir(folder,{recursive:true});
        await writeFile(path.join(folder,"run.json"),JSON.stringify(record));
    }
    await bench.send("report",{id:trial.id});
    assert.equal(bench.state.run.entry.id,original.id);
    assert.equal(bench.state.run.steps[0].actual,"unpaid");
    assert.equal(bench.state.failureReview.index,0);
    assert.equal(bench.state.run.phase,undefined);
    assert.deepEqual(calls,[]);
    frameMissing=true;
    await bench.send("step",{id:original.id,index:0});
    assert.match(bench.state.run.frameError,/archived frame unavailable/);
    frameMissing=false;
    await bench.send("step",{id:original.id,index:0});
    assert.equal(bench.state.run.frame.frameId,"frozen");
    assert.equal(bench.state.run.frameError,undefined);
    await bench.send("report",{id:legacy.id});
    await bench.send("step",{id:original.id,index:0});
    assert.equal(bench.state.run.entry.id,legacy.id);
    assert.equal(bench.state.run.frame,undefined);
    assert.deepEqual(calls,[["inspect",original.id],["inspect",original.id],["report",legacy.id]]);
});

test("a case row opens guided setup at its saved boundary without running the phone",async t=>{
    const selected={name:"Languages",uri:"file:///recording.json"};
    const plan={version:"1",steps:[{command:"press",input:{target:{id:"menu"}}},{command:"back"}]};
    let contents=JSON.stringify(plan);
    const calls=[];
    const bench=openWorkbench(async command=>{calls.push(command);return {devices:[]};},{},undefined,selected,[],vscode=>{
        vscode.workspace.fs.readFile=async()=>Buffer.from(contents);
        vscode.workspace.openTextDocument=async()=>({getText:()=>contents});
    });
    t.after(()=>bench.deactivate());
    await bench.send("view",{view:"workflow"});
    const entry={uri:selected.uri,digest:bench.state.planDigest,checkpoint:bench.state.caseExplorationCheckpoints["steps[1]"]};
    await bench.send("explorationFromCase",entry);
    assert.equal(bench.navigation.selected,"exploration");
    assert.equal(bench.state.explorationFlow.name,selected.name);
    assert.deepEqual(bench.state.explorationFlow.defaultCheckpoints,[1]);
    assert.equal(bench.state.exploration,undefined);
    assert.equal(bench.state.device,undefined);
    await bench.send("view",{view:"workflow"});
    contents=JSON.stringify({...plan,steps:plan.steps.slice(1)});
    await bench.send("explorationFromCase",entry);
    assert.match(bench.state.error,/case has changed/i);
    assert.equal(bench.navigation.selected,"recordings");
    assert.ok(calls.every(command=>command==="devices"));
});

test("plans restored from older workspaces get a fresh preview without exposing private inputs", async () => {
    const selected = { name: "recording.json", uri: "file:///recording.json" };
    const recent = { id: "recent-id", plan: { name: "recording.json", uri: "file:///private/recording.json" }, status: "completed" };
    const bench = openWorkbench(async () => ({ devices: [] }), {}, undefined, selected, [recent]);
    const live = bench.openLive();
    await live.send({ type: "ready" });
    assert.equal(bench.state.plan.name, "recording.json");
    assert.deepEqual(bench.state.runs,[recent]);
    await bench.send("view", { view: "workflow" });
    assert.match(bench.state.planSummary.error, /workflow/i);
    assert.deepEqual(bench.state.plan, selected);
    const plan = { version: "2", steps: [
        { command: "fill", input: { text: "private input" } },
        { if: { equals: "private condition" }, then: [{ repeat: { limit: 20, steps: [{ command: "press" }] } }] },
        { command: "untrusted text" },
    ], goals: [{ equals: "private expectation" }] };
    bench.editFile(JSON.stringify(plan));
    assert.deepEqual(bench.state.planSummary, { source: "workflow", stepCount: 3, commands: ["fill", "if", "unknownStep"],
        hasGoal: true, controlFlow: ["if", "repeat"], rows:[{kind:"fill",detail:""},{kind:"if",detail:""},{kind:"unknownStep",detail:""}],initialChecks:[],finalChecks:[] });
    bench.editFile('{"private fragment": !!!}');
    assert.equal(typeof bench.state.planSummary.error, "string");
    assert.doesNotMatch(bench.state.planSummary.error, /private fragment/);
    assert.deepEqual(bench.state.plan, selected);
    await bench.deactivate();
});

test("phone bursts preserve verified steps and read the final page exactly once after the monitor drains",async t=>{
    const btn={id:"menu",type:"Button",bundleName:"demo",bounds:{left:0,top:0,right:80,bottom:40}};
    const step={command:"deviceGesture",input:{kind:"click",x:25,y:20}};
    for (const drainTouch of [false,true]) {
        const release=latch(), stopping=latch();
        const {host,prompts}=coordinateChoices();
        let capture,reads=0;
        const bench=openWorkbench(async command=>{
            if (command==="devices") return {devices:[{id:"phone"}]};
            assert.equal(command,"start");
            reads++;
            const ref="@view"+reads;
            return {observation:{frameId:"frame"+reads,capturedAt:new Date().toISOString(),
                quality:{complete:true},nodes:[{...btn,ref,clickable:true,visible:true}]}};
        },{
            async startRecorder(options){
                capture=options;
                return {layouts:false,async stop(){
                    stopping.resolve();
                    await release.promise;
                    if (drainTouch) capture.onStep(step,btn,{sequence:2,issue:"recordingLayoutUnavailable"});
                }};
            },
            async replayGesture(){assert.fail("Never replay a physical touch");},
        },undefined,undefined,[],host);
        t.after(()=>bench.deactivate());
        await bench.send("devices");
        await bench.send("startRecord",{location:"phone"});
        capture.onStep(step,btn,{sequence:1,issue:"recordingLayoutUnavailable"});
        const stop=bench.send("stopRecord");
        await stopping.promise;
        await new Promise(setImmediate);
        release.resolve();
        assert.equal(reads,1);
        await stop;
        assert.deepEqual(prompts,[]);
        const draft=bench.state.draft;
        assert.deepEqual(draft.steps.map(s=>s.command),drainTouch?["press","press"]:["press"]);
        assert.equal(reads,2);
        assert.equal(draft.phoneWarning,undefined);
        assert.equal(draft.end[0].ref,"@view"+reads);
    }
});

test("a malformed initial tree is retried once before monitoring, and a failed final read warns",async t=>{
    const btn={id:"open",bundleName:"demo",type:"Button",bounds:{left:0,top:0,right:40,bottom:40}};
    const {host,prompts}=coordinateChoices(true);
    let capture,reads=0;
    const calls=[];
    const bench=openWorkbench(async command=>{
        if (command==="devices") return {devices:[{id:"phone"}]};
        assert.equal(command,"start");
        calls.push("read");
        if (++reads!==2) throw Object.assign(new Error("layout"),{code:"INVALID_LAYOUT"});
        return {observation:{frameId:"page",quality:{complete:true},nodes:[{...btn,ref:"@button",visible:true,clickable:true}]}};
    },{
        async startRecorder(options){
            calls.push("monitor");
            capture=options;
            return {layouts:false,async stop(){calls.push("stop");}};
        },
        async replayGesture(){calls.push("replay");},
    },undefined,undefined,[],host);
    t.after(()=>bench.deactivate());
    await bench.send("devices");
    await bench.send("startRecord",{location:"phone"});
    assert.deepEqual(calls,["read","read","monitor"]);
    assert.equal(bench.state.draft.start[0].ref,"@button");
    const step={command:"deviceGesture",input:{kind:"click",x:22,y:22}};
    capture.onStep(step,btn,{sequence:1,issue:"recordingLayoutUnavailable"});
    capture.onStep(step,btn,{sequence:2,issue:"recordingLayoutInvalid"});
    await new Promise(setImmediate);
    assert.deepEqual(calls,["read","read","monitor"]);
    await bench.send("stopRecord");
    assert.deepEqual(calls,["read","read","monitor","stop","read"]);
    assert.equal(prompts.length,1);
    assert.match(prompts[0].message,/invalid or out of sequence/);
    assert.deepEqual(bench.state.draft.steps.map(s=>s.command),["press","deviceGesture"]);
    assert.equal(bench.state.draft.phoneWarning,true);
    assert.deepEqual(bench.state.draft.end,[]);
});

for (const [code,attempts] of [["LAYOUT_INVALID",2],["DEVICE_UNAVAILABLE",1]]) {
    test("initial read failure "+code+" has a bounded retry policy and cannot promote the first tap",async t=>{
        const {bench,prompts,touch,calls,hooks}=phoneLayoutRecorder(t,true);
        hooks.read=()=>{throw Object.assign(new Error("cannot read layout"),{code});};
        await bench.send("devices");
        await bench.send("startRecord",{location:"phone"});
        const startup=[...Array(attempts).fill("start"),"monitor"];
        assert.deepEqual(calls,startup);
        assert.deepEqual(bench.state.draft.start,[]);
        delete hooks.read;
        // The first post-touch layout may support a later tap only.
        touch(15,true);
        touch(15,true);
        await new Promise(setImmediate);
        assert.deepEqual(calls,[...startup,"recordedLayout","recordedLayout"]);
        await bench.send("stopRecord");
        assert.deepEqual(calls.slice(-3),["stop","start","close"]);
        assert.equal(prompts.length,1);
        assert.deepEqual(bench.state.draft.steps.map(step=>step.command),["deviceGesture","press"]);
    });
}

test("workbench keeps the failed case and runs only the confirmed remainder after a locator miss",async t=>{
    const selected={name:"Options",uri:"file:///recording.json"};
    const press=id=>({command:"press",input:{target:{bundleName:"sample",id}}});
    const plan={version:"1",steps:[press("open"),press("old"),{command:"back",input:{}}]};
    const contents=JSON.stringify(plan), dispatched=[];
    const observed={frameId:"miss",quality:{complete:true},nodes:[{id:"new",type:"Button",text:"Option",ref:"@2",
        bundleName:"sample",clickable:true,visible:true,enabled:true,bounds:{left:0,right:80,top:0,bottom:40}}]};
    const bench=openWorkbench(async (command,input)=>{
        if (command==="devices") return {devices:[{id:"phone"}]};
        if (command==="inspect" || command==="observe") return observed;
        if (command==="run") {
            dispatched.push(input.plan);
            if (dispatched.length===1) return {status:"failed",observation:observed,steps:[
                {kind:"command",command:"press",path:"steps[0]",status:"completed",result:{action:{dispatched:"acknowledged"}}},
                {kind:"command",command:"press",path:"steps[1]",status:"failed",error:{code:"TARGET_AMBIGUOUS",details:{dispatched:"no"}}},
            ]};
            return {status:"completed",goalVerification:{status:"passed"}};
        }
        return {};
    },{},undefined,selected,[],vscode=>{
        vscode.workspace.fs.readFile=async()=>Buffer.from(contents);
        vscode.workspace.openTextDocument=async uri=>({uri,getText:()=>contents});
        vscode.window.showQuickPick=async choices=>choices[0];
    });
    t.after(()=>bench.deactivate());
    await bench.send("devices");
    await bench.send("view",{view:"workflow"});
    await bench.send("caseRun",{runner:"workbench"});
    const id=bench.state.run.entry.id;
    assert.deepEqual(bench.state.resume,{id,step:2},bench.state.error);
    await bench.send("caseResume",{id,phase:"choose"});
    assert.equal(dispatched.length,1);
    assert.equal(bench.state.resume.label,"Option",bench.state.error);
    const confirm={id,phase:"continue",ref:bench.state.resume.token};
    await bench.send("caseResume",confirm);
    await bench.send("caseResume",confirm);
    assert.equal(dispatched.length,2,bench.state.error);
    assert.equal(dispatched[1].steps.length,2);
    assert.equal(dispatched[1].steps[0].input.target.id,"new");
    assert.deepEqual(bench.state.runs.map(e=>e.status),["completed","failed"]);
    assert.deepEqual(bench.state.run.entry.resumeFrom,{id,step:2});
    assert.equal(bench.state.resume.trial,bench.state.run.entry.id);
});

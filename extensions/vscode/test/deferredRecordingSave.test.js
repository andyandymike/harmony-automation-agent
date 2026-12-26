"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const deferred=require("../src/deferredRecordingSave");

const folder={scheme:"file",fsPath:"chosen-in-vscode"};
const step={command:"press",input:{target:{id:"checkout"}}};

function fixture(t,steps=[step]) {
    const draft={steps,finishing:true,finishId:"stop-1",phoneStatus:"recordingPhoneClosing"};
    const state={device:"A",tool:"recordings",recording:false,busy:true,draft};
    const dialogs=[],frames=[];
    const bench={state,panel:{},language:"en",errorMessage:error=>error.message,
        publish:()=>frames.push(structuredClone(state))};
    const workspace={scheme:"file",fsPath:"workspace-root"};
    const vscode={workspace:{workspaceFolders:[{uri:workspace}]},window:{showOpenDialog(options) {
        const pending=Promise.withResolvers();
        dialogs.push({...pending,options});
        return pending.promise;
    }}};
    const queue=fields=>deferred.handle(bench,vscode,{
        type:"queueRecordingSave",finishId:"stop-1",recordingName:"  购物车 1  ",...fields,
    });
    const cancel=(finishId="stop-1")=>deferred.handle(bench,vscode,{type:"cancelRecordingSave",finishId});
    const take=()=>deferred.take(bench,draft);
    t.after(()=>deferred.clear(draft));
    return {draft,state,bench,dialogs,frames,workspace,queue,cancel,take};
}

test("only the VS Code folder picker authorizes a destination, and no path enters the published draft",async t=>{
    const {draft,bench,dialogs,frames,workspace,queue,cancel,take}=fixture(t);
    const pending=queue({folder:{scheme:"file",fsPath:"untrusted"},uri:"untrusted"});
    assert.deepEqual(dialogs[0].options,{canSelectFiles:false,canSelectFolders:true,canSelectMany:false,
        defaultUri:workspace,openLabel:"Create case here"});
    assert.equal(draft.queuedSaveName,"购物车 1");
    assert.equal(draft.choosingSaveFolder,true);
    await queue({recordingName:"Duplicate"});
    await cancel("previous-stop");
    assert.equal(dialogs.length,1);
    const taking=take();
    assert.equal(frames.at(-1).draft.phoneStatus,"recordingPhoneVerified");
    dialogs[0].resolve([folder]);
    await pending;
    const result=await taking;
    assert.equal(result.folder,folder);
    assert.equal(result.name,"购物车 1");
    assert.equal(result.device,"A");
    assert.equal(result.panel,bench.panel);
    assert.equal(draft.choosingSaveFolder,undefined);
    assert.doesNotMatch(JSON.stringify(frames),/chosen-in-vscode|untrusted|workspace-root/);
    deferred.clear(draft);
    assert.equal(draft.queuedSaveName,undefined);
    assert.equal(await take(),undefined);
});

test("invalid messages, invalid case names and inactive views never open a picker",async t=>{
    const {state,draft,bench,dialogs,frames,queue,take}=fixture(t);
    for (const fields of [{type:"saveRecordingCase"},{type:undefined},{finishId:"previous-stop"},
        ...[null,{},42,"","   ","../bad","aux.txt","x".repeat(71)].map(recordingName=>({recordingName}))])
        await queue(fields);
    for (const blocker of [{phoneWarning:true},{uncertain:"token"},{review:{index:0}},
        {steps:[{capture:"pending"}]},{steps:[{input:{kind:"unsupported"}}]}]) {
        state.draft={...draft,...blocker};
        await queue();
    }
    state.draft=draft;
    state.recording=true;
    await queue();
    state.recording=false;
    state.tool="inspect";
    await queue();
    state.tool="recordings";
    draft.finishing=false;
    await queue();
    draft.finishing=true;
    bench.panel=undefined;
    await queue();
    assert.deepEqual(dialogs,[]);
    assert.deepEqual(frames,[]);
    assert.equal(await take(),undefined);
});

test("cancelling while verification waits releases the save immediately and ignores a late picker",async t=>{
    const {draft,dialogs,frames,queue,cancel,take}=fixture(t);
    const picking=queue();
    const taking=take();
    await cancel();
    assert.equal(await taking,undefined);
    assert.equal(draft.queuedSaveName,undefined);
    assert.equal(draft.choosingSaveFolder,undefined);
    const count=frames.length;
    dialogs[0].resolve([folder]);
    await picking;
    assert.equal(frames.length,count);
    assert.equal(await take(),undefined);
});

test("reopening the picker after cancellation ignores both a stale folder and a stale error",async t=>{
    const {state,draft,dialogs,queue,cancel,take}=fixture(t);
    const first=queue();
    await cancel();
    const second=queue({recordingName:"Second"});
    await cancel();
    const third=queue({recordingName:"Third"});
    dialogs[1].reject(Error("old picker"));
    dialogs[0].resolve([{scheme:"file",fsPath:"old"}]);
    await Promise.all([first,second]);
    assert.equal(state.error,undefined);
    assert.equal(draft.queuedSaveName,"Third");
    assert.equal(draft.choosingSaveFolder,true);
    dialogs[2].resolve([folder]);
    await third;
    const result=await take();
    assert.equal(result.folder,folder);
    assert.equal(result.name,"Third");
    await cancel();
    assert.equal(await take(),undefined);
});

test("dismissed, failed and nonlocal pickers release the queue and allow a fresh choice",async t=>{
    const {state,draft,bench,dialogs,queue,take}=fixture(t);
    bench.language="zh-CN";
    for (const reply of [undefined,[],new Error("picker failed"),[{scheme:"vscode-remote"}]]) {
        const picking=queue();
        const taking=take();
        const dialog=dialogs.at(-1);
        assert.equal(dialog.options.openLabel,"在此创建用例目录");
        if (reply instanceof Error) dialog.reject(reply);
        else dialog.resolve(reply);
        await picking;
        assert.equal(await taking,undefined);
        assert.equal(draft.queuedSaveName,undefined);
        assert.equal(draft.choosingSaveFolder,undefined);
        assert.equal(state.error,reply instanceof Error ? reply.message : reply?.length ? "请选择本机项目目录。" : undefined);
    }
    const retry=queue();
    dialogs.at(-1).resolve([folder]);
    await retry;
    assert.equal(state.error,"");
    assert.equal((await take()).folder,folder);
});

test("a late first step may complete an initially empty draft, but an empty final draft never waits or saves",async t=>{
    const {draft,dialogs,queue,take}=fixture(t,[]);
    const empty=queue();
    assert.equal(await take(),undefined);
    deferred.clear(draft);
    dialogs[0].resolve([folder]);
    await empty;
    assert.equal(await take(),undefined);
    const pending=queue();
    dialogs[1].resolve([folder]);
    await pending;
    draft.steps.push(step);
    assert.equal((await take()).folder,folder);
});

for (const [reason,change] of [
    ["another device",({state})=>state.device="B"],
    ["a new panel",({bench})=>bench.panel={}],
    ["a closed panel",({bench})=>bench.panel=undefined],
    ["another workspace tab",({state})=>state.tool="network"],
    ["a new recording",({state})=>state.recording=true],
    ["a different draft",({state,draft})=>state.draft={...draft}],
    ["a newer stop",({draft})=>draft.finishId="stop-2"],
    ["an ended stop",({draft})=>delete draft.finishing],
    ["no remaining steps",({draft})=>draft.steps=[]],
    ["an incomplete recording",({draft})=>draft.phoneWarning=true],
    ["uncertain dispatch",({draft})=>draft.uncertain="token"],
    ["manual review",({draft})=>draft.review={index:0}],
    ["a pending touch",({draft})=>draft.steps.push({capture:"pending"})],
    ["an unsupported gesture",({draft})=>draft.steps.push({input:{kind:"unsupported"}})],
]) {
    test("a queued save cannot survive "+reason+" before or during the final wait",async t=>{
        for (const pickerOpen of [false,true]) {
            const current=fixture(t);
            const {dialogs,queue,take}=current;
            const pending=queue();
            if (!pickerOpen) {
                dialogs[0].resolve([folder]);
                await pending;
            }
            const taking=pickerOpen && take();
            change(current);
            if (pickerOpen) {
                dialogs[0].resolve([folder]);
                await pending;
            }
            assert.equal(await (taking || take()),undefined);
        }
    });
}

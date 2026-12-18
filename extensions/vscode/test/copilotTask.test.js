"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createCopilotAsk, selectCopilotModel } = require("../src/copilotTask");

function host(selectChatModels) {
    return {
        lm: { selectChatModels },
        LanguageModelChatMessage: { User: content => ({ role: "user", content }) },
        CancellationTokenSource: class {
            token = { isCancellationRequested: false };
            cancel() { this.token.isCancellationRequested = true; }
            dispose() { this.token.disposed = true; }
        },
    };
}

test("one user-initiated selection serves several turns and reads all response fragments", async () => {
    const requests = [], selectors = [];
    const vscode = host(async selector => {
        selectors.push(selector);
        return [{ async sendRequest(messages, options, token) {
            requests.push({ messages, options, token });
            return { text: (async function* () { yield "first"; yield " second"; })() };
        } }];
    });
    const ask = await createCopilotAsk(vscode, { language: "en" });
    assert.equal(await ask("turn one"), "first second");
    assert.equal(await ask("turn two"), "first second");
    assert.deepEqual(selectors, [{ vendor: "copilot" }]);
    assert.deepEqual(requests.map(r => r.messages[0].content), ["turn one", "turn two"]);
    assert.deepEqual(requests[0].options, {});
    assert.ok(requests.every(r => r.token.disposed));
});

test("missing models, refusal and a provider error during streaming have actionable results", async () => {
    await assert.rejects(createCopilotAsk({}, { language: "en" }), /1\.91/);
    await assert.rejects(createCopilotAsk(host(async () => []), { language: "zh-CN" }), /登录 GitHub Copilot/);
    const ask = await createCopilotAsk(host(async () => [{ async sendRequest() {
        return { text: (async function* () { yield "partial"; throw Object.assign(new Error(), { code: "NoPermissions" }); })() };
    } }]), { language: "en" });
    await assert.rejects(ask("summarize"), /model access/);
});

test("first use chooses among live models by ID, remembers the choice and keeps it for later turns",async () => {
    const sent=[],saved=[],filters=[];
    const models=["id-a","id-b"].map(id=>({name:"Example",id,async sendRequest(){
        sent.push(id);
        return {text:["ok"]};
    }}));
    const vscode=host(async filter=>{filters.push(filter);return models;});
    let picks=0;
    vscode.window={showQuickPick:async (items,options)=>{
        picks++;
        assert.equal(options.title,"选择 Copilot 模型");
        assert.equal(options.matchOnDescription,true);
        assert.deepEqual(items.map(i=>i.description),["id-a","id-b"]);
        return items[1];
    }};
    const ask=await createCopilotAsk(vscode,{language:"zh-CN",remember:model=>saved.push(model.id)});
    assert.deepEqual(saved,["id-b"]);
    assert.equal(ask.modelId,"id-b");
    assert.equal(ask.modelName,"Example");
    await ask("one");
    await ask("two");
    const next=await createCopilotAsk(vscode,{language:"en",modelId:"id-b"});
    await next("three");
    assert.equal(picks,1);
    assert.deepEqual(sent,["id-b","id-b","id-b"]);
    assert.deepEqual(filters,[{vendor:"copilot"},{vendor:"copilot",id:"id-b"}]);
});

test("a missing or denied ID never switches to a different Copilot model",async()=>{
    const options={language:"zh",modelId:"retired"};
    for (const list of [[],[{id:"other",sendRequest:assert.fail}]]) {
        await assert.rejects(createCopilotAsk(host(async()=>list),options),{code:"COPILOT_MISSING",message:/重新选择/});
    }
    await assert.rejects(createCopilotAsk(host(async()=>{throw Object.assign(new Error(),{code:"NoPermissions"});}),options),
        {code:"COPILOT_DENIED"});
});

test("the explicit picker shows current selection, refreshes on demand and preserves it on dismissal",async()=>{
    const models=[{name:"Alpha",id:"a"}];
    const vscode=host(async filter=>{assert.deepEqual(filter,{vendor:"copilot"});return models;});
    const sizes=[];
    vscode.window={showQuickPick:async(items,options)=>{
        sizes.push(items.length);
        if (items.length === 1) assert.match(items[0].description,/Current/);
        assert.match(options.placeHolder,/Codex/);
    }};
    const options={language:"en",interactive:true,inactive:true,modelId:"a",remember:assert.fail};
    assert.equal(await selectCopilotModel(vscode,options),undefined);
    models.push({id:"b",name:"Beta"});
    assert.equal(await selectCopilotModel(vscode,options),undefined);
    assert.deepEqual(sizes,[1,2]);
    await assert.rejects(createCopilotAsk(vscode,{language:"en",inactive:true,remember:assert.fail}),
        {code:"COPILOT_CANCELLED"});
});

test("cancelling a pending Quick Pick closes it without persisting a late choice",async ()=>{
    const controller=new AbortController();
    const vscode=host(async()=>[{id:"a"},{id:"b"}]);
    const ready=Promise.withResolvers(),choice=Promise.withResolvers();
    vscode.window={showQuickPick:(_items,_options,token)=>{ready.resolve(token);return choice.promise;}};
    let saved=false;
    const selecting=createCopilotAsk(vscode,{language:"en",signal:controller.signal,remember:()=>{saved=true;}});
    const token=await ready.promise;
    controller.abort();
    await assert.rejects(selecting,{name:"AbortError"});
    assert.ok(token.isCancellationRequested && token.disposed);
    choice.resolve({id:"b"});
    await new Promise(setImmediate);
    assert.equal(saved,false);
});

test("stopping a task cancels the in-flight Copilot request and rejects subsequent turns", async () => {
    const controller = new AbortController();
    let token;
    const ask = await createCopilotAsk(host(async () => [{ async sendRequest(_, __, requestToken) {
        token = requestToken;
        return new Promise(() => {});
    } }]), { signal: controller.signal, language: "zh" });
    const pending = ask("inspect");
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(token.isCancellationRequested, true);
    assert.equal(token.disposed, true);
    await assert.rejects(ask("again"), { name: "AbortError" });
});

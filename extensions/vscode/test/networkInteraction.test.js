"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const os=require("node:os");
const {Readable}=require("node:stream");
const {NetworkController}=require("../src/networkController");
const {NetworkSession}=require("../src/network");
const {replayRoute}=require("../media/networkRoute");
const load=require("../test-support/loadWebview");

const upstream="http://127.0.0.1:31000", gateway="http://127.0.0.1:32000";
const record={id:"cart",method:"POST",path:"/cart",startedAt:"2026-11-25T00:00:00Z",source:"har",status:503,
    request:{url:"https://example.test/cart",method:"POST",bodyState:"json",body:{},headers:{}},
    response:{status:503,headers:{},bodyState:"json",body:{retry:true}}};
const local=id=>({id,method:"POST",match:{type:"exact",field:"path",value:"/"+id},action:"local",response:{status:503}});
const group={version:1,name:"Testing group",rules:[local("cart"),local("other"),local("third")]};

async function setup(t) {
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),"ha-network-interaction-"));
    const model={device:"D",devices:["D"],tool:"network"};
    const bench={state:model,language:"en",storage:{fsPath:dir},config:{get(){}},context:{workspaceState:{get:(_,value)=>value}},
        errorMessage:error=>error.message,publish(){}};
    const host=new NetworkController(bench,{});
    t.after(async()=>{await host.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:4});});
    await host.init();
    host.addRuleGroup(group);
    host.net.baseUrl=gateway;
    host.net.upstream=upstream;
    host.net.append([structuredClone(record)]);
    host.filterVersion=crypto.randomUUID();host.changed();
    // No sockets, HDC calls or HTTP traffic. Simulate only the extension-to-webview bridge.
    const ui=await load("networkView"),messages=[];
    const send=m=>messages.push(m),render=()=>ui.networkView(model,"en"),zh=()=>ui.networkView(model,"zh-CN");
    const click=(net,id)=>{ui.networkClick({dataset:{net,id}},model,send,render);return render();};
    const input=(ns,value)=>ui.networkInput({id:"ns-"+ns,dataset:{ns},value},render,send);
    render();
    return {host,model,messages,render,zh,click,input};
}

test("disconnected phone blocks new native, mapping and ArkWeb actions while keeping offline sources usable",async t=>{
    const {host,model,render,click}=await setup(t);
    let released=0,stopped=0,calls=0;
    host.mapping={device:"D",url:gateway,close:async()=>{released++;}};
    host.web={stop:async()=>{stopped++;}};
    await host.disconnectPhone("D");
    assert.equal(released,1);assert.equal(stopped,1);
    model.deviceDisconnected=true;
    host.connectPhone=async()=>{calls++;};
    host.vscode.window={showInputBox:()=>{calls++;},showOpenDialog:()=>[{fsPath:"demo.har"}]};
    host.vscode.workspace={openTextDocument:()=>({getText:()=>'{"log":{"entries":[]}}'})};
    for(const type of ["networkNative","networkNativeChoose","networkNativeTimed","networkMap","networkArkWeb"])
        await assert.rejects(host.handle({type}),/Reconnect the phone/);
    assert.equal(calls,0);assert.equal(host.activeCapture,undefined);
    assert.match(render(),/data-net="native"[^>]*disabled/);
    assert.match(render(),/data-net="arkweb"[^>]*disabled/);
    assert.doesNotMatch(render(),/data-net="har"[^>]*disabled/);
    await host.handle({type:"networkImportHar"});
    assert.equal(model.network.lastImport.batch.label,"demo.har");
    assert.match(click("mock"),/data-net="studio-map"[^>]*disabled/);
    model.deviceDisconnected=false;
    assert.doesNotMatch(render(),/data-net="studio-map"[^>]*disabled/);
    host.connectPhone=async()=>{calls++;return {device:"D",url:gateway,close:async()=>{}};};
    await host.handle({type:"networkMap"});assert.equal(calls,1);
});

test("the editor and gateway agree on disabled, paused, other-group, local, rewritten and unmatched destinations",async t=>{
    const {host,model,render,zh,click,input,messages}=await setup(t);
    const epoch=()=>replayRoute(model.network,"POST","/cart");
    const match=()=>host.net.matchingRule("POST",new URL("/cart",host.net.upstream || gateway)).rule?.id;
    click("resend",record.id);
    assert.equal(epoch().rule,match());assert.equal(epoch().kind,"upstream");
    assert.match(render(),/Manual mocking is off/);
    assert.match(zh(),/将发往开发上游 · POST http:\/\/127\.0\.0\.1:31000\/cart/);
    assert.doesNotMatch(render(),/Rule group · Testing group/);
    click("studio-send");assert.equal(messages.length,0);
    assert.match(render(),/Confirm and send once/);
    input("path","/changed");
    assert.doesNotMatch(render(),/Confirm and send once/);
    input("path","/cart");click("studio-send");click("studio-confirm-send");
    const pending=messages.pop();
    assert.equal(pending.confirmed,true);
    assert.equal(pending.routeKey,epoch().key);
    let calls=0;host.net.replay=async()=>{calls++;return {id:"synthetic"};};
    host.net.rulesEnabled=true;host.changed();
    await host.handle(pending);
    assert.equal(calls,0);assert.match(model.network.operation.error,/destination/);
    assert.equal(epoch().rule,match());assert.equal(epoch().kind,"local");
    assert.match(render(),/Local response only/);
    host.addRuleGroup({version:1,name:"Another",rules:[]},true);host.changed();
    assert.match(render(),/Manual mocking · Testing group/);
    assert.equal(epoch().rule,match());
    click("studio-send");await host.handle(messages.pop());assert.equal(calls,1);
    host.net.setScenarioPaused(true);
    assert.equal(epoch().rule,match());assert.equal(epoch().kind,"upstream");
    assert.match(render(),/Manual mocking is paused/);
    host.net.setUpstream("");assert.match(render(),/return 404/);
    host.net.setScenarioPaused(false);
    host.net.upsertRule({...local("cart"),action:"replaceRequest",request:{method:"DELETE",path:"/other",headers:{}}});
    assert.match(render(),/return 503/);
    host.net.setUpstream(upstream);
    assert.match(render(),/DELETE http:\/\/127\.0\.0\.1:31000\/other/);
    assert.equal(epoch().confirm,true);
    const scope=host.net.useCaseRules();
    assert.match(render(),/case controls the gateway/);
    assert.match(render(),/data-net="studio-send"[^>]*disabled/);
    scope.close();
});

test("history predictions distinguish a hypothetical group from live gateway state",async t=>{
    const {host,click,render,messages,zh}=await setup(t);
    click("mock");click("sceneRule","cart");click("studio-preview");
    await host.handle(messages.pop());
    assert.match(render(),/If the gateway used this rule group/);
    assert.match(render(),/Current requests go to/);
    assert.match(zh(),/手动模拟已关闭/);
    assert.equal(host.net.counts.size,0);
    host.net.rulesEnabled=true;host.changed();
    assert.match(render(),/Gateway selection after saving/);
    host.addRuleGroup({version:1,name:"Alternate",rules:[local("cart")]},true);host.changed();
    render();click("sceneRule","cart");click("studio-preview");await host.handle(messages.pop());
    assert.match(render(),/Current manual group · Testing group/);
});

test("route save recovers from busy rejection and failed persistence without losing the draft",async t=>{
    const {host,model,render,messages,click,input}=await setup(t);
    click("mock");click("studio-route");
    const next="http://127.0.0.1:33000";
    input("upstream",next);click("studio-route");
    assert.ok(click("studio-route").includes(next));
    click("studio-cancel-route");
    assert.ok(!click("studio-route").includes(next));
    input("upstream",next);model.busy=true;
    assert.match(render(),/data-net="studio-save-route"[^>]*disabled/);
    click("studio-save-route");assert.equal(messages.length,0);
    model.busy=false;
    click("studio-save-route");const save=messages.pop();
    assert.match(render(),/data-net="studio-cancel-route"[^>]*disabled/);
    assert.ok(click("studio-route").includes(next));
    host.activeReplay=Promise.resolve();host.rejectBusy(save);host.activeReplay=undefined;
    assert.match(render(),/resend is in progress/);assert.ok(render().includes(next));
    assert.doesNotMatch(render(),/data-net="studio-save-route"[^>]*disabled/);
    const persist=host.persist;
    host.persist=async()=>{throw Error("storage unavailable");};
    click("studio-save-route");await host.handle(messages.pop());
    host.persist=persist;
    assert.equal(host.net.upstream,upstream);assert.match(render(),/storage unavailable/);
    assert.ok(render().includes(next));assert.doesNotMatch(render(),/Gateway route updated/);
    click("studio-save-route");await host.handle(messages.pop());
    assert.match(render(),/Gateway route updated/);
    assert.equal(JSON.parse(await fs.readFile(host.file,"utf8")).upstream,next);
});

test("route drafts remain usable after delayed resends finish, fail or abort",async t=>{
    const {host,model,render,messages,click,input}=await setup(t);
    for (const end of ["complete","failed","cancelled"]) {
        const pending=Promise.withResolvers();
        host.net.replay=async()=>pending.promise;
        click("resend",record.id);click("studio-send");click("studio-confirm-send");
        const request=messages.pop();
        const task=host.handle(request);
        await new Promise(resolve=>setImmediate(resolve));
        assert.ok(host.activeReplay);model.busy=true;
        click("mock");click("studio-route");input("upstream","http://127.0.0.1:31001");
        assert.match(render(),/Wait for the resend/);
        click("studio-save-route");assert.equal(messages.length,0);
        if(end==="complete")pending.resolve({id:"done"});else pending.reject(new Error(end));
        await task;model.busy=false;
        assert.equal(model.network.operation.revision,request.revision);
        assert.doesNotMatch(render(),/data-net="studio-save-route"[^>]*disabled/);
        click("studio-save-route");await host.handle(messages.pop());
        assert.match(render(),/Gateway route updated/);
        click("requests");
    }
});

test("three in-progress rewrites survive collapse and group switches; saving or discarding clears only one",async t=>{
    const {host,click,input,render,messages}=await setup(t);
    click("mock");
    for(const name of ["cart","other","third"]){
        click("sceneRule",name);input("pattern","/changed-"+name);
        assert.match(render(),/Unsaved/);click("sceneRule",name);
    }
    host.addRuleGroup({...group,name:"Group B"},true);host.changed();
    render();assert.doesNotMatch(click("sceneRule","cart"),/changed-cart/);
    await host.handle({type:"networkScenarioBrowse",id:host.activeScenarioId});render();
    assert.match(click("sceneRule","cart"),/changed-cart/);
    click("sceneRule","other");click("sceneRule","other");
    assert.match(click("sceneRule","cart"),/changed-cart/);
    const cancelled=click("studio-discard");
    assert.doesNotMatch(cancelled,/changed-cart|studio-continue|studio-keep|studio-discard-confirm/);
    assert.match(cancelled,/data-net="undoCancel"/);
    assert.match(click("undoCancel"),/changed-cart/);
    click("studio-discard");
    assert.equal(messages.length,0);
    assert.doesNotMatch(click("sceneRule","cart"),/changed-cart/);
    assert.match(click("sceneRule","other"),/changed-other/);
    click("studio-apply");await host.handle(messages.pop());render();
    assert.equal(host.net.scenario.rules.find(r=>r.id==="other").match.value,"/changed-other");
    assert.equal(host.net.scenario.rules.find(r=>r.id==="third").match.value,"/third");
    assert.match(click("sceneRule","third"),/changed-third/);
});

test("a pending save keeps the original editor locked until its own receipt can release it",async t=>{
    const {host,click,input,render,messages}=await setup(t);
    click("mock");click("sceneRule","cart");input("pattern","/saved-once");
    const pending=click("studio-apply");
    assert.match(pending,/<fieldset class="ns-compose-fields" disabled>[^]*?saved-once[^]*?<\/fieldset>/);
    click("mock");click("studio-apply");
    assert.equal(messages.length,1);
    host.rejectBusy(messages.pop());
    assert.doesNotMatch(render(),/<fieldset class="ns-compose-fields" disabled>/);
    assert.match(render(),/saved-once/);
    input("pattern","/updated");click("studio-apply");
    await host.handle(messages.pop());
    assert.match(render(),/Rule saved/);
    assert.equal(host.net.scenario.rules[0].match.value,"/updated");
});

test("a removed rewrite cannot attach its draft to a later rule of the same name",async t=>{
    const {host,click,input,render,messages}=await setup(t);
    click("mock");click("sceneRule","cart");input("pattern","/new-cart");click("sceneRule","cart");
    const initial=host.net.scenario.rules[0];
    host.net.removeRule(initial.id);render();host.net.upsertRule(initial);
    assert.doesNotMatch(click("sceneRule","cart"),/new-cart/);
    const collapsed=click("sceneRule","cart");
    const key=collapsed.match(/data-net="studio-continue" data-id="([^"]+)"/)[1];
    const draft=click("studio-continue",key);
    assert.match(draft,/new-cart/);assert.match(draft,/original rule changed or was removed/);
    click("studio-apply");assert.equal(messages.length,0);
    click("studio-fork");click("studio-apply");const copy=messages.pop();
    assert.equal(copy.originalRule,null);assert.equal(copy.rule.enabled,false);
    assert.notEqual(copy.rule.id,"cart");assert.equal(copy.rule.match.value,"/new-cart");
});

test("a rename keeps the corresponding unsaved draft under its new rule name",async t=>{
    const {host,click,input,render,messages}=await setup(t);
    const before=global.document;
    global.document={querySelector(){},getElementById(){}};
    t.after(()=>{global.document=before;});
    click("mock");click("sceneRule","cart");input("pattern","/new-cart");click("sceneRule","cart");
    click("studio-rename","cart");input("renameRule","renamed");click("studio-rename-save","cart");
    await host.handle(messages.pop());render();
    const editor=click("sceneRule","renamed");
    assert.match(editor,/new-cart/);assert.match(editor,/id="ns-id"[^>]*value="renamed"/);
    click("studio-apply");
    const save=messages.pop();assert.equal(save.originalRule.id,"renamed");
    await host.handle(save);render();
    assert.equal(host.net.scenario.rules[0].match.value,"/new-cart");
});

test("the phone header receives capture phase changes even from a different tab",async t=>{
    const {host,model}=await setup(t);
    model.tool="inspect";
    const states=[];
    host.bench.publish=()=>states.push(model.network.capturing?model.network.capture.status:"idle");
    host.activeCapture=Promise.resolve();
    host.captureInfo={id:"capture",status:"starting"};host.changed();
    host.captureInfo.status="recording";host.changed();host.changed();
    host.captureInfo.status="reading";host.changed();
    host.activeCapture=undefined;host.changed();
    assert.deepEqual(states,["starting","recording","reading","idle"]);
});

test("both network quick starts match the actual embedded example including reset",async()=>{
    const doc=await fs.readFile(path.join(__dirname,"..","NETWORK.md"),"utf8");
    const sample=JSON.parse(doc.split("```json")[1].split("```")[0]);
    const net=new NetworkSession();net.setScenario(sample);net.baseUrl=gateway;
    for(const paragraph of ["将下方示例","Save the example below"]) {
        const instructions=doc.split(paragraph)[1].split("\n")[0];
        assert.ok(instructions.includes("POST /catalog"));
        for(const [status,body] of [[503,{retry:true}],[200,{items:[]}]]) {
            const req=Object.assign(Readable.from([]),{method:"POST",url:"/catalog",headers:{}});
            const res={writeHead(value){this.status=value;},end(bytes){this.body=JSON.parse(bytes);}};
            await net.handle(req,res,new AbortController().signal);
            assert.equal(res.status,status);assert.deepEqual(res.body,body);
            assert.ok(instructions.includes(JSON.stringify(res.body)));
        }
        net.resetHits();
    }
});

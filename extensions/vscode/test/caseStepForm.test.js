"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const loadWebview = require("../test-support/loadWebview");
const {caseDefinitions,CaseAuthoring} = require("../src/caseAuthoring");
const {CaseCompositionEditor} = require("../src/caseCompositionEditor");
const {createBdd} = require("../src/caseBdd");
const executionSection=open=>({isConnected:true,classList:{contains:cls=>cls==="case-step-execution"},open});

async function caseEditor(t) {
    const view=await loadWebview("caseAuthoring");
    const previous=global.document;
    const field={focus(){},select(){}};
    global.document={getElementById:()=>field,querySelector:()=>field,querySelectorAll:()=>[]};
    t.after(()=>{global.document=previous;});
    const model={tool:"recordings",devices:[]};
    const bench={state:model,language:"zh-CN"};
    const author=bench.caseAuthoring=new CaseAuthoring(bench,{});
    const composition=bench.composition=new CaseCompositionEditor(bench,{});
    const messages=[];
    const send=message=>messages.push(message);
    const render=()=>view.caseReviewView(model,bench.language);
    return {view,bench,author,composition,model,messages,render,
        open:args=>view.openCaseEditor(args,model,send,render),
        click:dataset=>view.caseEditorClick({dataset},model,send,render),
        input:(key,value)=>view.caseEditorInput({dataset:{bddField:key},type:"text",value},model,send,render),
        submit:name=>view.caseEditorSubmit({submitter:{name},target:{hasAttribute:()=>true},preventDefault(){}},model,send)};
}

async function caseFiles(t,{author,bench}) {
    const folder=await fs.mkdtemp(path.join(os.tmpdir(),"harmony-case-form-"));
    t.after(()=>fs.rm(folder,{force:true,recursive:true}));
    const file=fsPath=>({fsPath,scheme:"file",toString:()=>fsPath});
    const saved={folder,dialogs:0};
    Object.assign(author.vscode,{Uri:{file},workspace:{},window:{
        showOpenDialog:async()=>{saved.dialogs++;return [file(folder)];},
        showInputBox:async()=>assert.fail("A known case name should only be entered once"),
    }});
    bench.caseLibrary={
        updateMetadata:async(uri,changes)=>{saved.changes=changes;},
        add:async(uri,{name})=>{saved.name=name;},
    };
    bench.refreshCases=async()=>{};
    bench.setPlan=async uri=>{saved.file=uri.fsPath;};
    return saved;
}

test("discarding one form preserves applied changes and the entire draft needs a matching explicit confirmation",async t=>{
    const {author,model,click,render,input,submit,messages}=await caseEditor(t);
    author.begin({name:"Profile",source:"workflow",plan:{version:"1",steps:[{command:"back"},{command:"back"}]}});
    const edit=path=>click({bdd:"edit",area:"stepDetails",path});
    edit("steps[0]");
    input("name","Applied");
    submit();
    await author.edit(messages.pop());
    assert.equal(model.caseReview.dirty,true);
    edit("steps[1]");
    input("name","Unsaved");
    assert.match(render(),/<h1>Profile<\/h1>/);
    assert.doesNotMatch(render(),/data-area="name"/);
    click({bdd:"edit",area:"name"});
    assert.match(render(),/value="Unsaved"/);
    click({type:"caseCancel"});
    assert.match(render(),/放弃全部修改并退出/);
    assert.match(render(),/name="saveCase" form="bdd-editor"[^>]*>保存并退出/);
    assert.equal(render().match(/id="bdd-save"/g).length,1);
    click({bdd:"continue"});
    assert.match(render(),/value="Unsaved"/);
    click({bdd:"cancel"});
    assert.match(render(),/放弃本次编辑/);
    click({bdd:"discard"});
    assert.match(render(),/Applied/);
    assert.doesNotMatch(render(),/Unsaved/);
    assert.deepEqual(messages,[]);
    const {id,revision}=model.caseReview;
    author.requestCancel({id,revision});
    author.requestCancel({id,revision:revision-1,discard:true});
    assert.equal(model.caseReview.id,id);
    click({type:"caseCancel"});
    assert.match(render(),/保存并退出/);
    click({bdd:"saveExit"});
    assert.equal(messages.pop().type,"caseSave");
    click({type:"caseCancel"});
    click({bdd:"discard"});
    author.requestCancel(messages.pop());
    assert.equal(model.caseReview,undefined);
    author.create();
    render();
    click({type:"caseCancel"});
    author.requestCancel(messages.pop());
    assert.equal(model.caseReview,undefined);
});

test("one explicit save validates and persists an existing step, while clean cancel never prompts",async t=>{
    const context=await caseEditor(t);
    const {author,model,click,render,input,submit,messages}=context;
    const saved=await caseFiles(t,context);
    const plan={version:"1",steps:[{command:"back"}]};
    const uri=author.vscode.Uri.file(path.join(saved.folder,"workflow.json")),original=JSON.stringify(plan);
    await fs.writeFile(uri.fsPath,original);
    const begin=()=>{
        author.begin({name:"Profile",source:"workflow",plan,edit:{uri,original}});
        click({bdd:"edit",area:"stepDetails",path:"steps[0]"});
    };
    begin();
    assert.doesNotMatch(render(),/data-type="caseCancel"|id="bdd-organize"/);
    assert.equal(render().match(/id="bdd-save"/g).length,1);
    click({bdd:"cancel"});
    assert.equal(messages.length,1);
    author.requestCancel(messages.pop());
    assert.equal(model.caseReview,undefined);
    begin();
    input("name","n".repeat(121));
    submit("saveCase");
    await assert.rejects(author.edit(messages.pop()),/120/);
    assert.equal(model.caseReview.revision,0);
    assert.equal(saved.file,undefined);
    input("name","回到账户");
    click({bdd:"cancel"});
    assert.equal(render().match(/id="bdd-discard-message"/g).length,1);
    assert.match(render(),/保存并退出/);
    submit("saveCase");
    const edit=messages.pop();
    assert.equal(edit.saveCase,true);
    assert.equal(edit.type,"caseEdit");
    await author.edit({...edit,revision:1});
    assert.equal(saved.file,undefined);
    await author.edit(edit);
    assert.equal(model.caseReview,undefined);
    assert.equal(saved.dialogs,0);
    assert.equal(saved.file,uri.fsPath);
    assert.match(JSON.stringify(saved.changes),/回到账户/);
    assert.equal(await fs.readFile(uri.fsPath,"utf8"),original);
});

test("saving a step against changed project files keeps the draft and never overwrites the change",async t=>{
    const context=await caseEditor(t);
    const {author,model,click,input,submit,messages}=context;
    const saved=await caseFiles(t,context);
    const plan={version:"1",steps:[{command:"back"}]};
    const uri=author.vscode.Uri.file(path.join(saved.folder,"workflow.json"));
    author.begin({name:"Profile",source:"workflow",plan,edit:{uri,original:JSON.stringify(plan)}});
    click({bdd:"edit",area:"stepDetails",path:"steps[0]"});
    input("name","Back to profile");
    submit("saveCase");
    await fs.writeFile(uri.fsPath,"External changes");
    await assert.rejects(author.edit(messages.pop()),/文件有改动/);
    assert.equal(await fs.readFile(uri.fsPath,"utf8"),"External changes");
    assert.equal(model.caseReview.dirty,true);
    assert.match(JSON.stringify(model.caseReview.definitions),/Back to profile/);
    assert.equal(saved.changes,undefined);
});

test("a clean rename has a single save, and switching to manual editing never silently drops feedback",async t=>{
    const context=await caseEditor(t);
    const {author,model,click,render,input,submit,messages}=context;
    const saved=await caseFiles(t,context);
    const plan={version:"1",steps:[{command:"back"}]};
    const edit={uri:author.vscode.Uri.file(path.join(saved.folder,"workflow.json")),original:JSON.stringify(plan)};
    author.begin({name:"Profile",source:"workflow",plan,edit});
    click({bdd:"edit",area:"name"});
    assert.doesNotMatch(render(),/bdd-apply|data-type="caseCancel"/);
    input("name","Account");
    submit("saveCase");
    await author.edit(messages.pop());
    assert.equal(saved.name,"Account");
    assert.equal(saved.dialogs,0);
    assert.equal(model.caseReview,undefined);
    author.begin({name:"Account",source:"workflow",plan,edit});
    click({bdd:"edit",area:"stepFeedback",path:"steps[0]"});
    submit("saveCase");
    assert.equal(messages.length,0);
    input("note","Verify the previous page.");
    click({bdd:"manualStep"});
    assert.match(render(),/放弃本次编辑/);
    click({bdd:"continue"});
    assert.match(render(),/Verify the previous page/);
    click({bdd:"manualStep"});
    click({bdd:"discard"});
    assert.match(render(),/返回修改意见/);
    assert.doesNotMatch(render(),/>取消<|Verify the previous page/);
    click({bdd:"cancel"});
    assert.match(render(),/id="bdd-note"/);
    assert.doesNotMatch(render(),/Verify the previous page/);
});

test("a cancelled folder chooser retains the first insertion and retry saves once under the supplied name",async t=>{
    const context=await caseEditor(t);
    const {author,model,open,render,input,submit,messages}=context;
    const saved=await caseFiles(t,context);
    author.create();
    open({area:"stepOperation",path:"steps",side:"after"});
    assert.match(render(),/id="bdd-save"[^>]+disabled/);
    input("command","back");
    assert.doesNotMatch(render(),/id="bdd-save"[^>]+disabled/);
    const choose=author.vscode.window.showOpenDialog;
    author.vscode.window.showOpenDialog=async()=>undefined;
    submit("saveCase");
    const edit=messages.pop();
    await author.edit(edit);
    await author.edit(edit);
    assert.equal(author.candidate.plan.steps.length,1);
    assert.equal(model.caseReview.dirty,true);
    author.vscode.window.showOpenDialog=choose;
    await author.save({id:edit.id,name:model.caseReview.name,revision:edit.revision});
    assert.equal(saved.dialogs,0);
    await author.save({id:edit.id,name:model.caseReview.name,revision:model.caseReview.revision});
    assert.equal(saved.dialogs,1);
    assert.equal(JSON.parse(await fs.readFile(saved.file,"utf8")).steps.length,1);
    assert.equal(model.caseReview,undefined);
});

test("recording names are validated before opening a folder and preserve punctuation and length",async t=>{
    const context=await caseEditor(t);
    const {author,model,bench}=context;
    const saved=await caseFiles(t,context);
    model.draft={steps:[{command:"back"}]};
    bench.planFromDraft=()=>({version:"1",steps:model.draft.steps});
    for (const recordingName of ["../escape",null,"  ","a".repeat(71)]) {
        await assert.rejects(author.open({recordingName}),/用例名称/);
        assert.equal(model.caseReview,undefined);
    }
    assert.equal(saved.dialogs,0);
    const name="Case."+("X".repeat(65));
    await author.open({recordingName:" "+name+" "});
    assert.equal(model.caseReview.name,name);
    assert.equal(model.caseReview.dirty,false);
    await author.save({id:model.caseReview.id,name});
    assert.equal(saved.dialogs,1);
    assert.equal(saved.name,name);
    assert.equal(path.basename(path.dirname(saved.file)),name);
    assert.equal(model.draft,undefined);
});

test("switching phones preserves a form, drops the old candidate and blocks disconnected reads and trials",async t=>{
    const {author,bench,composition,model,open,click,render,input,messages}=await caseEditor(t);
    const {compositionPage}=await loadWebview("caseComposition");
    model.devices=["phone1","phone2"];
    author.create();
    const {id,revision}=model.caseReview;
    const {editor}=await composition.prepareStep({kind:"action",id,revision,path:"steps",side:"after"});
    open(editor);
    input("timeout","1300");
    assert.match(render(),/工作台顶部选择手机/);
    const scans=[];
    bench.observe=async()=>{
        const name=model.device;
        scans.push(name);
        model.page={complete:true,nodes:[{label:name,id:name,pressable:true,visible:true,
            selector:{id:name},attributes:{id:name},bounds:{left:1,top:2,right:30,bottom:40}}]};
    };
    model.device="phone1";
    click({bdd:"scan"});
    const liveRequest=messages.pop();
    await author.loadTargets(liveRequest);
    click({bdd:"pick",target:"0"});
    assert.match(render(),/已选控件 · phone1/);
    model.device="phone2";
    author.invalidateLiveTargets();
    assert.match(render(),/value="1300"/);
    assert.doesNotMatch(render(),/phone1/);
    await author.loadTargets(liveRequest);
    assert.match(render(),/phone2/);
    assert.doesNotMatch(render(),/已选控件 · phone2/);
    model.deviceDisconnected=true;
    author.invalidateLiveTargets();
    assert.match(render(),/id="bdd-scan"[^>]+disabled/);
    assert.match(render(),/重新连接/);
    await assert.rejects(author.loadTargets(liveRequest),/重新连接/);
    model.caseComposition={mode:"explore",viewId:"page",description:{text:"Open menu"}};
    const page=compositionPage(model,"zh-CN");
    assert.match(page,/data-compose="runExplore"[^>]+disabled/);
    assert.match(page,/重新连接/);
    for (const action of ["runExplore","verifyUpdate","revisionRun","revisionVerify"])
        await assert.rejects(composition.handle({action}),/重新连接/);
    assert.deepEqual(scans,["phone1","phone2"]);
    assert.equal(model.caseReview.id,id);
    assert.equal(model.caseReview.revision,revision);
    model.deviceDisconnected=false;
    await author.loadTargets(liveRequest);
    assert.deepEqual(scans,["phone1","phone2","phone2"]);
});

test("only unresolved work is labelled a draft, including a new case with feedback but no steps",async t=>{
    const {author,render}=await caseEditor(t);
    const check={selector:{id:"home"},property:"visible",equals:true};
    const review=extra=>{author.begin({name:"Case",source:"workflow",plan:{version:"1",steps:[{command:"back"}],...extra}});return render();};
    for (const plan of [{},{preconditions:[check]}]) {
        const body=review(plan);
        assert.match(body,/保存为工作台用例/);
        assert.match(body,/工作台可运行。 尚无最终断言。/);
        assert.doesNotMatch(body,/保存用例草稿/);
    }
    assert.doesNotMatch(review({goals:[check]}),/尚无最终断言/);
    assert.match(review({preconditions:[check],goals:[check]}),/保存测试用例/);
    const pending=review({editNote:"Add a check",steps:[]});
    assert.match(pending,/保存草稿/);
    assert.doesNotMatch(pending,/工作台可运行/);
});

test("step details keep a generated summary editable without pinning it or fetching controls until requested",async t=>{
    const view = await loadWebview("caseAuthoring");
    const focused = [];
    const previousDocument = global.document;
    global.document={getElementById:id=>({focus:()=>focused.push(id),select(){}})};
    t.after(()=>{global.document=previousDocument;});
    const step={command:"press",input:{target:{text:"Submit"}}};
    const plan={version:"1",steps:[step]};
    const presentation=new Map([[step,{name:"提交订单",group:"结账"}]]);
    const definitions=caseDefinitions(plan,presentation);
    const bdd=createBdd(plan,"zh",undefined,presentation);
    const review={id:"case",name:"订单",revision:0,edit:true,bdd,definitions,targets:{}};
    const model={caseReview:review,devices:[]};
    const messages=[];
    const send=message=>messages.push(message);
    const render=()=>view.caseReviewView(model,"zh-CN");
    const click=dataset=>view.caseEditorClick({dataset},model,send,render);
    const input=(key,value)=>view.caseEditorInput({dataset:{bddField:key},type:"text",value},model,send,render);
    const submit=()=>view.caseEditorSubmit({target:{hasAttribute:()=>true},preventDefault(){}},model,send);

    click({bdd:"edit",area:"stepDetails",path:"steps[0]",stepDefault:bdd.steps[0].text});
    assert.deepEqual(messages,[]);
    assert.equal(focused[0],"bdd-name");
    assert.match(render(),/id="bdd-description"[^>]*>点击 Submit<\/textarea>/);
    assert.match(render(),/name="bdd-role"/);
    assert.match(render(),/<label>分组<input id="bdd-group"[^>]*value="结账"/);
    assert.match(render(),/<details class="case-step-execution"><summary id="bdd-execution-toggle"/);
    assert.doesNotMatch(render(),/id="bdd-command"/);
    assert.equal((render().match(/id="bdd-editor"/g)||[]).length,1);
    input("name","确认订单");
    input("group","付款");
    submit();
    assert.equal(messages.at(-1).name,"确认订单");
    assert.equal(messages.at(-1).group,"付款");
    assert.equal(Object.hasOwn(messages.at(-1),"descriptionText"),false);
    assert.equal(Object.hasOwn(messages.at(-1),"operationArea"),false);
    input("descriptionText","先核对订单号\n再提交");
    const toggle=open=>view.caseEditorToggle(executionSection(open),model,send,render);
    toggle(true);
    assert.equal(messages.at(-1).type,"caseTargets");
    assert.equal(messages.at(-1).area,"stepOperation");
    assert.match(render(),/id="bdd-command"/);
    assert.match(render(),/<details class="case-step-execution" open>/);
    assert.doesNotMatch(render(),/bdd-action-timing/);
    toggle(true); // A newly rendered open details also emits a native toggle.
    assert.equal(messages.filter(message=>message.type==="caseTargets").length,1);
    input("timeout","5000");
    toggle(false);
    assert.match(render(),/<details class="case-step-execution">/);
    assert.match(render(),/id="bdd-timeout"[^>]*value="5000"/);
    submit();
    assert.equal(messages.at(-1).operationArea,"stepOperation");
    assert.equal(messages.at(-1).timeout,"5000");
    assert.equal(messages.at(-1).descriptionText,"先核对订单号\n再提交");
    input("descriptionText","");
    submit();
    assert.equal(messages.at(-1).descriptionText,"");
});

test("boundary checks and existing generated descriptions share the inline editor at their own position",async t=>{
    const view=await loadWebview("caseAuthoring");
    const previous=global.document;
    global.document={getElementById:()=>({focus(){},select(){}})};
    t.after(()=>{global.document=previous;});
    const start={selector:{text:"欢迎"},property:"visible",equals:true};
    const wrapper={description:{id:"profile",text:"进入个人资料",steps:[{command:"back"}]}};
    const plan={version:"1",preconditions:[start],steps:[wrapper],goals:[{...start}]};
    const presentation=new Map([[start,{name:"已登录"}]]);
    const definitions=caseDefinitions(plan,presentation);
    const bdd=createBdd(plan,"zh",undefined,presentation);
    const review={id:"wrapped",name:"编辑",revision:0,bdd,definitions,targets:{}};
    const model={caseReview:review,devices:[]};
    const messages=[];
    const send=m=>messages.push(m);
    const render=()=>view.caseReviewView(model,"zh");
    const edit=(path,stepDefault)=>view.caseEditorClick({dataset:{bdd:"edit",area:"stepDetails",path,stepDefault}},model,send,render);
    edit("preconditions[0]","欢迎 可见");
    assert.equal((render().match(/id="bdd-editor"/g)||[]).length,1);
    assert.match(render(),/id="bdd-name"[^>]*value="已登录"/);
    view.caseEditorToggle(executionSection(true),model,send,render);
    assert.equal(messages.at(-1).area,"stepCheck");
    assert.equal(messages.at(-1).path,"preconditions[0]");
    assert.match(render(),/id="bdd-pick-screen"/);
    assert.match(render(),/id="bdd-scan"/);
    assert.match(render(),/id="bdd-locator-field"/);
    assert.match(render(),/data-bdd-field="property"/);
    edit("steps[0]",wrapper.description.text);
    assert.equal((render().match(/id="bdd-editor"/g)||[]).length,1);
    assert.match(render(),/<textarea id="bdd-description"[^>]*required[^>]*>进入个人资料/);
    assert.doesNotMatch(render(),/id="bdd-execution-toggle"/);
});

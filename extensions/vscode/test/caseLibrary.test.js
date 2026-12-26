"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {pathToFileURL, fileURLToPath} = require("node:url");
const {CaseLibrary, createBdd, writeCaseMetadata} = require("../src/caseLibrary");
const {writeCase} = require("../src/pytestCase");
const loadWebview = require("../test-support/loadWebview");

test("step rows show editable descriptions for ordinary, generated, linked and boundary steps",async()=>{
    const {caseBddView,caseStepLabel}=await loadWebview("caseLibrary");
    const note="Return to the cart <without> paying";
    const bdd={steps:[
        {path:"preconditions[0]",area:"start",name:"Cart is ready",text:"cart is visible",role:"Given",displayDescription:"Check setup"},
        {path:"steps[0]",area:"step",name:"Exit checkout",text:"Go back",role:"When",displayDescription:note},
        {path:"steps[1]",area:"step",name:"Inspect total",text:"Read the basket total",role:"Then",description:{id:"g",implemented:true},
            branches:[{readOnly:true,steps:[{text:"Read",name:"Read price",displayDescription:"Check the amount",role:"When"}]}]}
    ]};
    const html=caseBddView(bdd,"en",{renderAfterStep:row=>row.area==="start"?"<form>edit boundary</form>":""});
    assert.match(html,/Cart is ready[\s\S]*Check setup[\s\S]*edit boundary/);
    assert.match(html,/data-bdd-role="Then"[\s\S]*Inspect total[\s\S]*Read the basket total/);
    assert.match(html,/Check the amount/);
    assert.match(html,/Return to the cart &lt;without&gt; paying/);
    assert.doesNotMatch(html,/Go back|<without>/);
    assert.equal(caseStepLabel("Tap Buy",{displayDescription:"Tap Buy"}),"Tap Buy");
});

const check = {selector: {id: "cart"}, property: "visible", equals: true};
const plan = {version: "1", preconditions: [check], steps: [{command: "press", input: {target: {id: "buy"}}}], goals: [check]};

test("a referenced case keeps its reference label when the displayed BDD role changes", async () => {
    const {caseBddView} = await loadWebview("caseLibrary");
    const link = {useCase:{caseId:"cart",name:"Prepare cart",plan}};
    const parent = {version:"1",steps:[link]};
    const htmlFor = role => caseBddView(createBdd(parent,"en",undefined,new Map([[link,{name:"Prepare",role}]])),"en");
    assert.match(htmlFor(),/data-bdd-role="When"[\s\S]*?case-reference-label/);
    assert.match(htmlFor("Given"),/data-bdd-role="Given"[\s\S]*?title="Referenced case · Prepare cart">Reference</);
});

test("checked steps preview one definition at a time, expand their branch and never enter an editor", async () => {
    const {caseBddView}=await loadWebview("caseLibrary");
    const {caseDefinitions}=require("../src/caseAuthoring");
    const {ListSelection}=await loadWebview("ui/listSelection");
    const workflow={version:"2",preconditions:[check],steps:[
        {if:check,then:[{command:"fill",input:{target:{id:"note"},text:"private-entry",timeout_ms:2400}}]},
        {command:"back"},
    ]};
    const bdd=createBdd(workflow,"en"),definitions=caseDefinitions(workflow);
    const list=new ListSelection("preview-step-test"),child="steps[0].then[0]",boundary="preconditions[0]";
    list.update("draft",[boundary,"steps[0]",child,"steps[1]"],false);
    list.start();
    const draw=()=>caseBddView(bdd,"en",{definitions,stepSelection:list});
    list.selectModified(child,false,true);
    assert.match(draw(),/<details id="case-branch-steps\[0\]" open>/);
    assert.match(draw(),/selected-step-facts[\s\S]*&quot;note&quot;[\s\S]*2400 ms/);
    assert.doesNotMatch(draw(),/private-entry|<form/);
    list.selectModified(boundary,false,true);
    const other=draw();
    assert.deepEqual(list.values,[boundary,child]);
    assert.match(other,/selected-step-facts[\s\S]*&quot;cart&quot;[\s\S]*visible/);
    assert.doesNotMatch(other,/2400 ms/);
    list.reset();
    assert.doesNotMatch(draw(),/selected-step-facts/);
});

test("recorded step previews show timing and page cues without showing filled text", async () => {
    const {recordedStepPreview}=await loadWebview("stepPreview");
    const w=(en)=>en;
    const text=recordedStepPreview({command:"fill",input:{target:{id:"shipping"},text:"private-entry"},
        evidence:{from:"Order <List>",to:"Details"}},w);
    assert.match(text,/Locator[\s\S]*shipping[\s\S]*Order &lt;List&gt;[\s\S]*Details/);
    assert.doesNotMatch(text,/private-entry|<input/);
    const gesture=recordedStepPreview({command:"deviceGesture",delayMs:0,input:{kind:"typeText",text:"private-entry"}},w);
    assert.match(gesture,/typeText[\s\S]*0 ms/);
    assert.doesNotMatch(gesture,/private-entry/);
});

const Uri = {
    file: filename => ({scheme: "file", fsPath: filename, toString: () => pathToFileURL(filename).href}),
    parse: address => Uri.file(fileURLToPath(address)),
    joinPath: (uri, ...segments) => Uri.file(path.join(uri.fsPath, ...segments)),
};

function host(project, paths, store = new Map()) {
    const folder = {uri: Uri.file(project), name: "app"};
    const workspace = {
        workspaceFolders: [folder],
        getWorkspaceFolder: uri => path.relative(project, uri.fsPath).startsWith("..") ? undefined : folder,
        findFiles: async () => paths.map(name => Uri.file(path.join(project, name))),
    };
    const workspaceState = {get: (key, fallback) => store.get(key) ?? fallback, update: async (key, val) => store.set(key, val)};
    return new CaseLibrary({workspace, Uri}, {workspaceState});
}

test("case scans run at most eight reads at once and sort equal names in discovery order",async t=>{
    const names=["Same","Same","Zulu","Omega","Beta","Alpha",...Array(13).fill("Same")];
    const paths=names.map((_,index)=>index+".json.harmony-case.json");
    let active=0,peak=0;
    const completed=[],progress=[];
    const tick=()=>new Promise(setImmediate);
    t.mock.method(fs,"stat",async file=>{
        peak=Math.max(peak,++active);
        await tick();
        if (path.basename(file)==="0.json") await tick(); // Finish the first tie out of order.
        return {isFile:()=>true};
    });
    t.mock.method(fs,"readFile",async marker=>{
        const index=paths.indexOf(path.basename(marker));
        completed.push(index);
        active--;
        return JSON.stringify({format:"harmony-agent.case",version:1,source:"recording",
            id:"case-"+index,name:names[index]});
    });
    const library=host(os.tmpdir(),paths);
    const rows=await library.list([
        {id:"latest",caseId:"case-2",time:"2026-04-01"},
        {id:"earlier",caseId:"case-3",time:"2026-03-01"},
    ],{onProgress:(done,total)=>progress.push([done,total])});
    assert.equal(peak,8);
    assert.equal(active,0);
    assert.ok(completed.indexOf(1)<completed.indexOf(0));
    assert.deepEqual(progress,names.map((_,i)=>[i+1,names.length]));
    assert.deepEqual(rows.map(row=>row.id),[2,3,5,4,0,1,6,7,8,9,10,11,12,13,14,15,16,17,18].map(i=>"case-"+i));
    assert.deepEqual(rows.slice(0,2).map(row=>row.lastRun.id),["latest","earlier"]);
});

test("library progress counts unique candidates including missing, hidden and unrecognized cases",async t=>{
    const project=await fs.mkdtemp(path.join(os.tmpdir(),"ha-library-scan-"));
    t.after(()=>fs.rm(project,{recursive:true,force:true}));
    const paths=["workflow.json","workflow.json.harmony-case.json","other.json.harmony-case.json",
        "missing.json.harmony-case.json","bad.json.harmony-case.json","workflow.json"];
    const library=host(project,paths);
    for (const name of ["workflow.json","other.json","bad.json"])
        await fs.writeFile(path.join(project,name),JSON.stringify(plan));
    const visible=Uri.file(path.join(project,"workflow.json"));
    const hidden=Uri.file(path.join(project,"other.json"));
    await library.add(visible,{source:"recording",name:"Visible"});
    await writeCaseMetadata(hidden,{source:"recording",name:"Hidden"});
    await library.setHidden(hidden.toString(),true);
    await fs.writeFile(path.join(project,"bad.json.harmony-case.json"),"{invalid");
    for (const includeHidden of [false,true]) {
        const progress=[];
        const rows=await library.list([],{includeHidden,onProgress:(...args)=>progress.push(args)});
        assert.deepEqual(progress,[[1,4],[2,4],[3,4],[4,4]]);
        assert.deepEqual(rows.map(row=>[row.name,!!row.hidden]),
            includeHidden ? [["Hidden",true],["Visible",false]] : [["Visible",false]]);
    }
    assert.deepEqual(await host(project,[]).list([],{onProgress:()=>assert.fail("No candidates")}),[]);
});

test("a failed library scan stops taking new work and cannot publish late progress",async t=>{
    const paths=Array.from({length:20},(_,index)=>index+".json.harmony-case.json");
    const failure=Object.assign(new Error("Disk read failed"),{code:"EIO"});
    const remaining=new Promise(setImmediate);
    let reads=0,progress=0;
    t.mock.method(fs,"stat",async()=>{
        if (++reads===1) throw failure;
        await remaining;
        return {isFile:()=>false};
    });
    await assert.rejects(host(os.tmpdir(),paths).list([],{onProgress:()=>progress++}),error=>error===failure);
    await new Promise(setImmediate);
    assert.equal(reads,8);
    assert.equal(progress,0);
});

test("only explicit case markers and recognized generated tests appear in a fresh workspace", async t => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "ha-library-"));
    const copy = await fs.mkdtemp(path.join(os.tmpdir(), "ha-library-copy-"));
    t.after(() => Promise.all([project, copy].map(dir => fs.rm(dir, {recursive: true, force: true}))));
    const paths = [path.join("checkout", "workflow.json"), "workflow.json", "basket.json.harmony-case.json"];
    await writeCase(project, "checkout", plan);
    await fs.writeFile(path.join(project, "workflow.json"), JSON.stringify({unrelated: true}));
    const source = Uri.file(path.join(project, "basket.json"));
    await fs.writeFile(source.fsPath, JSON.stringify(plan));
    const store = new Map(), lib = host(project, paths, store);
    const rec = await lib.add(source, {source: "exploration", name: "Add to basket", origin: {reportId: "r1", outcome: "passed"}});
    assert.deepEqual((await lib.list()).map(e => [e.name, e.runner]), [["Add to basket", "workbench"], ["checkout", "pytest"]]);
    const copied = path.join(copy, "app");
    await fs.cp(project, copied, {recursive: true});
    const reopened = await host(copied, paths).list([
        {id:"trial",time:"2026-05-19T12:11:00Z",status:"passed",caseId:rec.id,repairOf:"run",repairTarget:"steps[0]",repairApplied:true},
        {id:"run",time:"2026-05-19T12:10:00Z",status:"failed",caseId:rec.id}]);
    assert.equal(reopened[0].id, rec.id);
    assert.equal(reopened[0].origin.reportId, "r1");
    assert.equal(reopened[0].lastRun.status, "failed");
    assert.equal(reopened[0].uri, Uri.file(path.join(copied, "basket.json")).toString());
    await fs.writeFile(path.join(project, "import.json"), JSON.stringify(plan));
    assert.equal(await lib.registerExisting(Uri.file(path.join(project, "import.json"))), false);
    await lib.add(Uri.file(path.join(project, "import.json")));
    assert.equal((await host(project, paths, store).list()).length, 3);
    await assert.rejects(fs.stat(path.join(project, "import.json.harmony-case.json")), {code: "ENOENT"});
    await fs.mkdir(path.join(project, "second"));
    for (const file of ["basket.json", "basket.json.harmony-case.json"]) {
        await fs.copyFile(path.join(project, file), path.join(project, "second", file));
    }
    const duplicates = await host(project, [...paths, "second/basket.json.harmony-case.json"]).list([
        {id: "run", status: "failed", caseId: rec.id, plan: {uri: source.toString()}}]);
    const twins = duplicates.filter(item => item.name === "Add to basket");
    assert.equal(new Set(twins.map(item => item.id)).size, 2);
    assert.equal(new Set(twins.map(item => item.location)).size, 2);
    assert.deepEqual(twins.filter(item => item.lastRun).map(item => item.uri), [source.toString()]);
    const external = Uri.file(path.join(copied, "basket.json"));
    assert.equal(await lib.registerExisting(external), true);
    const opened = (await lib.list()).find(item=>item.uri===external.toString());
    assert.equal(opened.name, rec.name);
    assert.equal(opened.source, rec.source);
});

test("a saved case keeps one identity on repeated or concurrent registration and respects existing sidecars", async t => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), "ha-case-metadata-"));
    t.after(() => fs.rm(project, {recursive: true, force: true}));
    const uri = Uri.file(path.join(project, "auth.json"));
    await fs.writeFile(uri.fsPath, JSON.stringify(plan));
    const fields = {name: "Sign in", source: "recording"};
    const [first, second] = await Promise.all([writeCaseMetadata(uri, fields), writeCaseMetadata(uri, fields)]);
    assert.equal(first.id, second.id);
    await fs.writeFile(uri.fsPath + ".harmony-case.json", "external document");
    await assert.rejects(writeCaseMetadata(uri, fields), /already in use/);
    assert.equal(await fs.readFile(uri.fsPath + ".harmony-case.json", "utf8"), "external document");
    const offline = new CaseLibrary({workspace: {}, Uri}, {workspaceState: {get: (_, val) => val}});
    assert.deepEqual(await offline.list(), []);
});

test("removing a case from the library persists without changing files, and a shared folder is not a trash target",async t=>{
    const project=await fs.mkdtemp(path.join(os.tmpdir(),"ha-remove-case-"));
    t.after(()=>fs.rm(project,{recursive:true,force:true}));
    const store=new Map();
    const {folder}=await writeCase(project,"Checkout",plan);
    const file=Uri.file(path.join(folder,"workflow.json"));
    const paths=["Checkout/workflow.json","Checkout/workflow.json.harmony-case.json"];
    const library=host(project,paths,store);
    await library.add(file,{name:"Checkout",source:"recording"});
    const contents=await fs.readFile(file.fsPath,"utf8");
    assert.equal((await library.managedFolder(file)).fsPath,await fs.realpath(folder));
    await library.setHidden(file.toString(),true);
    const reopened=host(project,paths,store);
    assert.deepEqual(await reopened.list(),[]);
    assert.equal(await fs.readFile(file.fsPath,"utf8"),contents);
    const original = JSON.parse(await fs.readFile(file.fsPath+".harmony-case.json","utf8"));
    const next = await writeCase(project,"Checkout",{...plan,steps:[{command:"back",input:{}}]});
    const replacement = Uri.file(path.join(next.folder,"workflow.json"));
    const registered = await reopened.add(replacement,{name:"Checkout",source:"recording"});
    assert.equal(path.basename(next.folder),"Checkout-2");
    assert.notEqual(registered.id,original.id);
    assert.deepEqual((await reopened.list()).map(row=>row.uri),[replacement.toString()]);
    assert.equal(await fs.readFile(file.fsPath,"utf8"),contents);
    assert.equal(await reopened.registerExisting(file),true);
    assert.deepEqual((await reopened.list()).map(row=>row.name),["Checkout","Checkout"]);
    await fs.writeFile(path.join(folder,"company_fixture.py"),"fixture = 1\n");
    assert.equal(await reopened.managedFolder(file),undefined);
});

test("BDD follows execution order through guards, branching and bounded repetition and conceals filled values", async () => {
    const nested = {version: "2", preconditions: [check], steps: [
        {command: "fill", before: [check], input: {target: {id: "password"}, text: "secret-input",
            expect: {selector: {id: "password"}, equals: "secret-expectation"}}},
        {if: check, then: [{read: {name: "total", selector: {id: "total"}, property: "text"}}],
            else: [{repeat: {limit: 2, until: check, steps: [{assert: {selector: {id: "note"}, equals: "<b>paid</b>"}}]}}]}],
        goals: [{selector: {id: "total"}, equals: {var: "total"}}]};
    const bdd = createBdd(nested, "zh-CN", {name: "示例规则"});
    const [setup, start, fill, condition, goal] = bdd.steps;
    assert.deepEqual([setup.text,start.text],["使用规则组 示例规则", "cart 可见"]);
    assert.deepEqual(fill.before,["cart 可见"]);
    assert.match(fill.after,/••••/);
    assert.equal(condition.branches[1].steps[0].branches[0].steps[0].path,"steps[1].else[0].repeat.steps[0]");
    assert.equal(goal.text,"total 显示 $total");
    assert.doesNotMatch(JSON.stringify(bdd), /secret-(input|expectation)/);
    const {caseBddView, caseLibraryView} = await loadWebview("caseLibrary");
    const markup = caseBddView(bdd, "zh-CN");
    assert.deepEqual([...markup.matchAll(/data-bdd-role="(\w+)"/g)].slice(0,6).map(match=>match[1]),
        ["Given","Given","Given","When","Then","When"]);
    assert.match(markup, /<details id="case-branch-steps\[1\]"><summary>如果 cart 可见/);
    assert.match(markup, /最多重复 2 次/);
    assert.match(markup, /&lt;b&gt;paid&lt;\/b&gt;/);
    const ui = caseLibraryView({cases: [{uri: "file:///x.json", name: "<Case>", source: "exploration",
        runner: "pytest", lastRun: {id: "r", status: "failed", at: "2026-06-26T03:00:00Z"}}]}, "zh-CN");
    assert.match(ui, /&lt;Case&gt;/);
    assert.match(ui, /<small>AI 探索<\/small>/);
    assert.doesNotMatch(ui, /pytest|caseImport/);
    assert.equal(ui.match(/data-type="openPlan"/g)?.length, 1);
    assert.match(ui, /失败/);
    assert.match(ui, /data-type="caseOpen" data-id="file:\/\/\/x.json"/);
    const gestures = createBdd({format: "harmony-agent.device-recording", steps: [
        {command: "deviceGesture", input: {kind: "swipe", x: 0, y: 5, toX: 5, toY: 8}}]});
    assert.match(caseBddView(gestures, "en",{coordinates:true}), /Swipe \(0, 5\) → \(5, 8\)/);
    assert.match(caseBddView({when:[{text:"Legacy gesture",path:"steps[0]"}]}, "en",{coordinates:true}), /Legacy gesture/);
});

test("BDD allows Given followed by Then and Then followed by Given with no action rows", async () => {
    const plan = {version:"1",preconditions:[check],steps:[
        {assert:{...check,selector:{id:"receipt"}}},
        {assert:{...check,selector:{id:"next-page"}}},
        {assert:{...check,selector:{id:"empty-list"}}},
    ]};
    const bdd = createBdd(plan,"en",undefined,new Map([[plan.steps[1],{role:"Given"}]]));
    const {caseBddView} = await loadWebview("caseLibrary");
    const markup = caseBddView(bdd,"en",{reorder:true});
    assert.deepEqual([...markup.matchAll(/data-bdd-role="(\w+)"/g)].map(match=>match[1]),["Given","Then","Given","Then"]);
    assert.deepEqual([...markup.matchAll(/data-order-index="(\d+)"/g)].map(match=>match[1]),["0","1","2","3"]);
    assert.doesNotMatch(markup, /No final assertion recorded|case-bdd-clause/);
});

test("insertion markers sit before step content and after the last row of each editable list", async () => {
    const {caseBddView} = await loadWebview("caseLibrary");
    const step = (path, text) => ({path,text,role:"When"});
    const bdd = {steps:[step("steps[0]","Reset"),{...step("steps[1]","Check order"),branches:[
        {label:"If found",steps:[step("steps[1].then[0]","Confirm")]},
        {label:"Saved reference",readOnly:true,steps:[step("steps[1].else[0]","Read")]},
    ]}]};
    const html = caseBddView(bdd,"en",{insert:true,reorder:true});
    const markers = [...html.matchAll(/class="case-insert-slot"[^>]+data-path="([^"]+)"\s+data-side="([^"]+)"/g)];
    assert.deepEqual(markers.map(([,path,side])=>[path,side]),[
        ["steps[0]","before"],["steps[1]","before"],
        ["steps[1].then[0]","before"],["steps[1].then[0]","after"],["steps[1]","after"],
    ]);
    assert.match(html,/data-case-step="steps\[0\]"[^>]*>\s*<button class="case-insert-slot"[^>]*data-side="before"/);
    assert.match(html,/aria-label="Insert before · Reset"><\/button>/);
    assert.match(html,/<\/details>[\s\S]*?<button class="case-insert-slot"[^>]*data-path="steps\[1\]"\s+data-side="after"/);
    assert.match(html,/data-menu-title="Between steps · before “Check order”"/);
    assert.match(html,/data-menu-title="End of case"/);
    assert.match(html,/data-menu-title="End of group"/);
    assert.doesNotMatch(html,/class="case-insert-slot"[^>]*tabindex="-1"/);
});

test("editable rows share one step menu title and linked rows stay scoped to their owning reference",async()=>{
    const {caseBddView}=await loadWebview("caseLibrary");
    const linked=[["start","preconditions","主页可见"],["step","steps","检查账号"],["goal","goals","已登录"]]
        .map(([area,field,text])=>({area,path:"steps[0].linked."+field+"[0]",text}));
    const row={area:"step",role:"When",path:"steps[0]",text:"签入",reference:{caseId:"checkIn"},
        branches:[{readOnly:true,steps:linked}]};
    const bdd={steps:[row,{area:"goal",path:"goals[0]",text:"显示订单"}]};
    const options={insert:true,stepActions:()=>"<button>更多</button>"};
    const html=caseBddView(bdd,"zh",options);
    assert.match(html,/data-menu-title="步骤 · 签入"/);
    assert.match(html,/data-menu-title="引用内步骤 · 检查账号"/);
    assert.equal([...html.matchAll(/data-compose="reference" data-path="steps\[0\]"[^>]*>管理所属引用/g)].length,3);
    assert.doesNotMatch(html,/data-case-insert="open" data-path="steps\[0\]\.linked/);
    assert.match(html,/data-menu-title="步骤 · 显示订单"/);
    const empty=caseBddView({steps:[]},"zh",options);
    assert.match(empty,/data-case-empty[^]*data-menu-title="用例起点"/);
    const onlyGoal=caseBddView({steps:bdd.steps.slice(-1)},"zh",options);
    assert.doesNotMatch(onlyGoal,/data-case-empty/);
    const readOnly=caseBddView(bdd,"zh");
    assert.doesNotMatch(readOnly,/data-item-actions|class="case-insert-slot"|管理所属引用/);
    const selecting=caseBddView(bdd,"zh",{...options,stepSelection:{active:true,row:()=>"",checkbox:()=>""}});
    assert.doesNotMatch(selecting,/data-item-actions|class="case-insert-slot"|管理所属引用/);
});

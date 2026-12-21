"use strict";

const assert=require("node:assert/strict");
const test=require("node:test");
const {pageView}=require("../src/model");
const {ElementsController}=require("../src/elementsController");
const posted=[];

function fixture(frameId="first") {
    const nodes=["next","cancel","field"].map(id=>({
        id,ref:id+"-"+frameId,text:{next:"下一步",cancel:"取消",field:"输入框"}[id],
        visible:true,enabled:true,clickable:id!=="field",editable:id==="field",type:id==="field"?"TextInput":"Button",
    }));
    const page=pageView({frameId,nodes,quality:{complete:true}},{elements:true});
    return {tool:"inspect",device:"fixture",devices:["fixture"],page,elements:{picking:false,watches:[],steps:[]}};
}

async function webview(t,state) {
    const fields=new Map(), listeners={};
    const get=id=>{
        if (!fields.has(id)) fields.set(id,{
            id,dataset:{},value:"",focus(){document.activeElement=this;listeners.focusin();},
            querySelector:()=>({}),setAttribute(){},removeAttribute(){},getContext:()=>({clearRect(){}}),addEventListener(){},
        });
        return fields.get(id);
    };
    posted.length=0;
    global.document={getElementById:get,querySelector:()=>null,addEventListener:(event,fn)=>listeners[event]=fn};
    global.acquireVsCodeApi=()=>({postMessage:m=>posted.push(m)});
    global.ResizeObserver=class {observe(){}};
    t.after(()=>{delete global.document;delete global.acquireVsCodeApi;delete global.ResizeObserver;});
    const ui=await require("../test-support/loadWebview")("elements");
    let tick;
    const timer=t.mock.method(global,"setInterval",callback=>{tick=callback;});
    ui.bindElements(()=>{},ref=>ui.selectElement(state.page.nodes.find(node=>node.ref===ref),true));
    timer.mock.restore();
    const update=(model=state,lang="zh-CN")=>ui.updateElements(model,lang,{stationModeGroup:"Mode"});
    update();
    const change=(id,value)=>{get(id).value=value;return ui.elementInput(get(id));};
    const click=el=>ui.elementClick({dataset:{el,property:"visible"}});
    return {ui,update,get,tick,click,change};
}

test("the selected control and locator match name their own actions and switching keeps the locator",async t=>{
    const state=fixture(), {ui,get,click,change}=await webview(t,state);
    const [next,cancel,field]=state.page.nodes;
    const show=node=>ui.elementControls(node,'<button data-command="press">点击</button>');
    assert.match(show(next),/加入点按步骤 · 下一步/);
    change("el-locator",'{"id":"cancel"}');
    assert.match(get("el-observable").innerHTML,/定位器匹配结果 · 取消[^]*切换到匹配控件[^]*加入点按步骤 · 取消/);
    assert.match(show(next),/操作选中控件 · 下一步/);
    ui.elementMenuItems(next.ref)[0].run();
    assert.deepEqual(posted.pop().locator,{id:"next"});
    click("step");
    assert.deepEqual(posted.at(-1).locator,{id:"cancel"});
    click("switchControl");
    assert.equal(posted.length,1);
    assert.match(show(cancel),/操作选中控件 · 取消/);
    assert.doesNotMatch(show(cancel),/切换到匹配控件/);
    ui.selectElement(field,true);
    change("el-locator",'{"text":"取消"}');
    assert.match(show(field),/加入点按步骤 · 取消/);
    click("switchControl");
    assert.match(show(cancel),/text&quot;:&quot;取消/);
    for (const locator of ['{"id":"missing"}','{"type":"Button"}','{']) {
        change("el-locator",locator);
        assert.doesNotMatch(get("el-observable").innerHTML,/data-el="(step|watch|assert|switchControl)"/);
        click("step");
    }
    state.page.complete=false;
    ui.selectElement(cancel,true);
    assert.equal(ui.rebindElement(fixture("new").page),undefined);
    change("el-locator",'{"id":"next"}');
    assert.match(get("el-locator-result").textContent,/控件树不完整/);
    assert.doesNotMatch(get("el-observable").innerHTML,/data-el="step"/);
    assert.equal(posted.length,1);
});

test("observable properties have a single accessible watch toggle and never post an assertion",async t=>{
    const state=fixture(), {ui,update,click}=await webview(t,state);
    const show=()=>ui.elementControls(state.page.nodes[0]);
    for (const lang of ["zh-CN","en"]) {
        update(state,lang);
        const markup=show();
        assert.doesNotMatch(markup,/assert|断言/i);
        assert.equal(markup.match(/data-el="watch"/g).length,3);
        assert.match(markup,/id="el-watch-visible"[^>]+aria-pressed="false"[^>]+aria-label="(观察|Watch) · 下一步 \(next\) · visible"/);
        click("assert");
        assert.equal(posted.length,0);
        click("watch");
        const req=posted.pop();
        assert.equal(req.type,"elementWatch");
        state.elements.watches=[{id:"watch-id",locator:req.locator,property:req.property,history:[]}];
        assert.match(show(),/id="el-watch-visible"[^>]+data-el="unwatch" data-id="watch-id" aria-pressed="true"/);
        ui.elementClick({dataset:{el:"unwatch",id:"watch-id"}});
        assert.equal(posted.pop().type,"elementUnwatch");
        state.elements.watches=[];
        state.elements.undoUnwatch="restore-id";
        assert.match(ui.elementsFooter(),/data-el="undoUnwatch"/);
        ui.elementClick({dataset:{el:"undoUnwatch",id:"restore-id"}});
        assert.equal(posted.pop().type,"elementUndoUnwatch");
    }
});

test("watch sampling pauses during input and resumes without losing a verified custom locator",async t=>{
    const state=fixture();
    state.elements.watches=[{id:"watch",property:"visible",history:[],locator:{id:"next"}}];
    const {ui,update,get,tick,change,click}=await webview(t,state);
    const field=state.page.nodes[2];
    ui.elementControls(field);
    assert.match(ui.elementsFooter(),/id="el-sampling-pause"/);
    tick();
    assert.equal(posted.length,1);
    get("replacement").focus();
    assert.match(get("el-sampling-pause").textContent,/暂停/);
    tick();
    assert.equal(change("replacement","test-123"),false);
    tick();tick();
    get("other").focus();
    assert.match(get("el-sampling-pause").textContent,/清空替换文本/);
    tick();
    assert.equal(posted.length,1);
    change("replacement","");
    get("el-locator").focus();
    change("el-locator","{");
    tick();tick();
    get("other").focus();
    assert.match(get("el-sampling-pause").textContent,/恢复定位器/);
    tick();
    assert.equal(posted.length,1);
    click("restore");
    assert.deepEqual(JSON.parse(get("el-locator").value),{id:"field"});
    change("el-locator",'{"text":"取消"}');
    tick();
    assert.equal(posted.length,1);
    get("other").focus();
    tick();tick();
    assert.deepEqual(posted.map(m=>m.type),Array(3).fill("elementSample"));
    const next=fixture("second");
    update(next);
    assert.match(ui.elementControls(ui.rebindElement(next.page)),/加入点按步骤 · 取消/);
    update({...next,device:"other",devices:["other"]});
    assert.doesNotMatch(ui.elementControls(next.page.nodes[2]),/加入点按步骤 · 取消/);
});

test("recording and pending drafts disable workflow edits, leaving copy and watch available",async t=>{
    const state=fixture(), {ui,update,click,change}=await webview(t,state);
    state.elements.steps=[{command:"press",input:{target:{id:"next"}}}];
    state.elements.removedSteps=[{}];
    for (const recording of [true,false]) {
        const current={...state,draft:{location:"preview",stepFormat:"controls"},recording};
        update(current);
        const next=state.page.nodes[0];
        ui.elementControls(next);
        change("el-locator",'{"id":"cancel"}');
        const html=ui.elementsFooter(null,ui.elementControls(next));
        assert.match(html,recording?/正在录制/:/请先保存或放弃录制草稿/);
        assert.match(html,/data-type="workspaceTab" data-view="recordings"/);
        assert.doesNotMatch(html,/data-el="assert"/);
        for (const action of ["step","save","remove","undoRemoval"]) {
            assert.match(html,new RegExp('data-el="'+action+'"[^>]*disabled'));
            click(action);
        }
        assert.equal(posted.length,0);
        click("copy");click("watch");
        assert.deepEqual(posted.splice(0).map(m=>m.type),["elementCopy","elementWatch"]);
    }
    update(state,"en");
    const html=ui.elementsFooter(null,ui.elementControls(state.page.nodes[0]));
    assert.doesNotMatch(html,/data-el="(?:step|assert|save|remove|undoRemoval)"[^>]*disabled/);
    assert.match(html,/Add press step · 取消/);
});

test("stale edit requests surface a reason while the inspector has a recording draft",async()=>{
    const state=fixture(), clipboard=[];
    const bench={state,language:"zh-CN",context:{workspaceState:{get:()=>[],update:()=>assert.fail("draft must not change")}}};
    const ctrl=new ElementsController(bench,{env:{clipboard:{writeText:text=>clipboard.push(text)}}});
    const input={frameId:"first",locator:{id:"next"},property:"visible"};
    state.draft={};
    for (const recording of [true,false]) {
        state.recording=recording;
        for (const type of ["elementStep","elementRemove","elementRemoveSelected","elementUndoRemoval","elementSave"]) {
            await assert.rejects(ctrl.handle({type,...input}),recording?/正在录制/:/保存或放弃录制草稿/);
        }
        for (const type of ["elementWatch","elementCopy"]) await ctrl.handle({type,...input});
    }
    assert.equal(clipboard.length,2);
    assert.equal(ctrl.view.watches.length,1);
    assert.deepEqual(ctrl.view.steps,[]);
});

test("missing phones suspend watch polling and invalidate controls even when a recording keeps the device ID",async t=>{
    const state=fixture();
    state.elements.watches=[{id:"watch",property:"visible",history:[],locator:{id:"next"}}];
    const {ui,update,tick}=await webview(t,state);
    const menu=ui.elementMenuItems(state.page.nodes[0].ref);
    tick();
    assert.equal(posted.pop().type,"elementSample");
    update({...state,devices:["different"],draft:{location:"preview"}});
    tick();
    menu[0].run();
    assert.deepEqual(ui.elementMenuItems(state.page.nodes[0].ref),[]);
    assert.equal(posted.length,0);
    update(state);
    tick();
    assert.equal(posted.pop().type,"elementSample");
});

test("case editing blocks only saving the element workflow and offers to return to the case",async t=>{
    const state=fixture();
    const steps=[{command:"press",input:{target:{id:"next"}}}];
    const plan=state.plan={uri:"file:///case-a.json"};
    const review=state.caseReview={id:"case-A",dirty:true};
    const bench={state,text:{stationEditFirst:"Finish editing the case"},context:{workspaceState:{
        get:()=>steps,update:()=>assert.fail("workflow must be preserved"),
    }},setPlan:()=>assert.fail("plan must be preserved")};
    const ctrl=new ElementsController(bench,{window:{showSaveDialog:()=>assert.fail("no save dialog")}});
    const {ui,update,click}=await webview(t,state);
    for (const language of ["en","zh-CN"]) {
        update(state,language);
        const html=ui.elementsFooter(null,ui.elementControls(state.page.nodes[0]));
        assert.match(html,/data-el="save"[^>]*disabled/);
        assert.doesNotMatch(html,/data-el="(?:step|assert|remove)"[^>]*disabled/);
        assert.match(html,/data-type="workspaceTab" data-view="recordings"/);
        assert.match(html,language==="en"?/Back to case/:/返回用例/);
        click("save");
        assert.equal(posted.length,0);
    }
    await assert.rejects(ctrl.handle({type:"elementSave"}),/Finish editing/);
    assert.equal(state.plan,plan);
    assert.equal(state.caseReview,review);
    assert.equal(state.elements.steps,steps);
    update({...state,caseReview:undefined});
    click("save");
    assert.equal(posted.pop().type,"elementSave");
});

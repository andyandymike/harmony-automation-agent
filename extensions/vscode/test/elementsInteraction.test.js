"use strict";

const assert=require("node:assert/strict");
const test=require("node:test");
const {pageView}=require("../src/model");
const {ElementsController}=require("../src/elementsController");
const {canPressDirect,indirectPress}=require("../media/pressTarget");
const {selectNodes}=require("../media/elementsLocator");
const posted=[];

function fixture(frameId="first") {
    const nodes=["next","cancel","field"].map(id=>({
        id,ref:id+"-"+frameId,text:{next:"下一步",cancel:"取消",field:"输入框"}[id],
        visible:true,enabled:true,clickable:id!=="field",editable:id==="field",type:id==="field"?"TextInput":"Button",
    }));
    const page=pageView({frameId,nodes,quality:{complete:true}},{elements:true});
    return {tool:"inspect",device:"fixture",devices:["fixture"],page,elements:{picking:false,watches:[],steps:[]}};
}

function nestedControls(frameId="a",extras=[]) {
    const bounds=(left,top,right,bottom)=>({left,top,right,bottom});
    const nodes=[
        {ref:"row",type:"Row",id:"choice",clickable:true,checkable:true,checked:false,bounds:bounds(0,0,200,40)},
        {ref:"icon",parent:"row",type:"Image",id:"mark",bounds:bounds(0,0,40,40)},
        {ref:"caption",parent:"row",type:"Text",id:"choice",text:"Option",bounds:bounds(50,0,200,40)},
        {ref:"main",type:"Button",clickable:true,bounds:bounds(0,60,200,120)},
        {ref:"wrapper",parent:"main",type:"Stack",bounds:bounds(50,70,150,110)},
        {ref:"label",parent:"wrapper",type:"Text",text:"Proceed",bounds:bounds(60,80,140,100)},
        {ref:"other",type:"Button",clickable:true,id:"cancel",bounds:bounds(0,130,200,190)},
        ...extras,
    ].map(n=>({bundleName:"demo",enabled:true,visible:true,...n,ref:n.ref+frameId,parent:n.parent && n.parent+frameId}));
    return pageView({frameId,nodes,quality:{complete:true}},{elements:true});
}

function stepHost(state) {
    return new ElementsController({state,context:{workspaceState:{get:()=>[],update:async()=>{}}},
        text:{chooseElement:"invalid press",uniqueTarget:"not unique",stalePage:"stale"}},{});
}

async function webview(t,state) {
    const fields=new Map(), listeners={};
    const get=id=>{
        if (!fields.has(id)) fields.set(id,{
            id,dataset:{},value:"",focus(){document.activeElement=this;listeners.focusin();},
            querySelector:()=>({}),setAttribute(){},getAttribute(key){return this[key];},removeAttribute(key){delete this[key];},
            getContext:()=>({clearRect(){}}),addEventListener(){},
        });
        return fields.get(id);
    };
    posted.length=0;
    global.document={getElementById:get,querySelector:()=>null,addEventListener:(event,fn)=>listeners[event]=fn};
    global.acquireVsCodeApi=()=>({postMessage:m=>posted.push(m)});
    global.ResizeObserver=class {observe(){}};
    t.after(()=>{delete global.document;delete global.acquireVsCodeApi;delete global.ResizeObserver;});
    const ui=await require("../test-support/loadWebview")("elements");
    t.mock.timers.enable({apis:["setTimeout"]});
    const tick=(ms=2500)=>t.mock.timers.tick(ms);
    const visibility=hidden=>{ document.hidden=hidden; listeners.visibilitychange(); };
    const blur=()=>{ document.activeElement=undefined; listeners.focusout(); };
    ui.bindElements(()=>{},ref=>ui.selectElement(state.page.nodes.find(node=>node.ref===ref),true));
    const update=(model=state,lang="zh-CN")=>ui.updateElements(model,lang,{stationModeGroup:"Mode"});
    update();
    const change=(id,value)=>{get(id).value=value;return ui.elementInput(get(id));};
    const click=el=>ui.elementClick({dataset:{el,property:"visible"}});
    return {ui,update,get,tick,click,change,visibility,blur};
}

test("the element picker waits for a matching screen without covering the initial preview",async t=>{
    const state=fixture();
    state.elements.picking=true;
    state.elements.picture={src:"preview.jpg",frameId:state.page.frameId};
    const {update,get}=await webview(t,state);
    for (const connectionPhase of ["controls","snapshot"]) {
        update({...state,connectionPhase});
        assert.equal(get("element-picker").hidden,true);
        assert.equal(get("element-photo").hidden,true);
        assert.ok(get("element-pick-mode").disabled && get("element-operate-mode").disabled);
    }
    update(state);
    assert.equal(get("element-picker").hidden,false);
    assert.equal(get("element-photo").src,"preview.jpg");
    assert.equal(get("element-photo").hidden,false);
    assert.equal(get("element-operate-mode").disabled,false);
    assert.deepEqual(posted,[]);
});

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

test("the inspector and its menu press the owner while copying and watching the original descendant",async t=>{
    const state=fixture();
    state.page=nestedControls();
    const host=stepHost(state);
    const {ui,click,change,update,get}=await webview(t,state);
    const [row,icon,caption,main,,label]=state.page.nodes;
    const scoped={bundleName:"demo",type:"Text",text:"Proceed",within:{bundleName:"demo",type:"Button",clickable:true}};
    const next=nestedControls("b");
    for (const [source,expected] of [[icon,row.selector],[caption,row.selector],[label,scoped],[main,scoped]]) {
        const markup=ui.elementControls(source);
        assert.match(markup,/加入点按步骤 · (choice|Proceed)/);
        if (source===main) {
            assert.match(markup,/2 个匹配/);
            assert.doesNotMatch(markup,/data-el="watch"/);
        } else {
            click("copy");
            assert.deepEqual(posted.pop().locator,source.selector);
            click("watch");
            const watch=posted.pop();
            await host.handle(watch);
            assert.deepEqual(host.view.watches.at(-1).locator,source.selector);
            assert.equal(ui.rebindElement(next).ref,source.ref.slice(0,-1)+"b");
        }
        click("step");
        const request=posted.pop();
        assert.deepEqual(request,{type:"elementStep",frameId:"a",sourceRef:source.ref,locator:expected});
        ui.elementMenuItems(source.ref).at(-1).run();
        assert.deepEqual(posted.pop(),request);
        await host.handle(request);
        const step=host.view.steps.at(-1);
        assert.deepEqual(step,{command:"press",input:{target:expected}});
        assert.equal(selectNodes(next.nodes,step.input.target).length,1);
        await assert.rejects(host.handle({...request,sourceRef:"othera"}),/invalid press/);
    }
    for (const locator of ["{",'{"id":"missing"}','{"type":"Button"}']) {
        change("el-locator",locator);
        assert.doesNotMatch(get("el-observable").innerHTML,/data-el="step"/);
        click("step");
    }
    assert.equal(posted.length,0);
    update(state,"en");
    assert.match(ui.elementControls(icon),/Add press step · choice/);
    const menu=ui.elementMenuItems(icon.ref);
    update({...state,page:next});
    menu.at(-1).run();
    assert.equal(posted.length,0);
});

test("unique locators cannot add a press through an obstruction or cross interaction boundaries",async t=>{
    const state=fixture();
    const overlay={ref:"overlay",type:"Button",clickable:true,id:"floating",bounds:{left:90,top:10,right:110,bottom:30}};
    state.page=nestedControls("a",[overlay]);
    const host=stepHost(state);
    const {ui,click}=await webview(t,state);
    const [row,icon]=state.page.nodes;
    assert.equal(canPressDirect(state.page,row),false);
    assert.equal(indirectPress(state.page,icon),undefined);
    for (const node of [row,icon]) {
        assert.doesNotMatch(ui.elementControls(node),/data-el="step"/);
        assert.equal(ui.elementMenuItems(node.ref).length,1);
        click("step");
        await assert.rejects(host.handle({type:"elementStep",frameId:"a",locator:row.selector,
            ...(node===icon && {sourceRef:icon.ref})}),/invalid press/);
    }
    assert.equal(posted.length,0);
    const page=nestedControls();
    for (const change of [{enabled:false},{displayId:"other"},{hostWindowId:"other"}]) {
        const altered=structuredClone(page);
        Object.assign(altered.nodes[1].attributes,change);
        assert.equal(indirectPress(altered,altered.nodes[1]),undefined);
    }
    const blocked=nestedControls("a",[{...overlay,bounds:{left:90,top:80,right:110,bottom:100}}]);
    assert.equal(indirectPress(blocked,blocked.nodes[5]),undefined);
    page.complete=false;
    assert.equal(indirectPress(page,page.nodes[1]),undefined);
    assert.equal(canPressDirect(page,page.nodes[0]),false);
    const legacy=fixture().page;
    legacy.complete=false;
    assert.equal(canPressDirect(legacy,legacy.nodes[0]),true);
});

test("a modal blocks presses from the underlying tree and its scoped label even with a unique locator",async t=>{
    const state=fixture();
    state.page=nestedControls("a",[
        {ref:"legacy",type:"Button",id:"legacy",clickable:true},
        {ref:"modal",type:"Dialog",clickable:true,bounds:{left:0,top:0,right:200,bottom:200}},
        {ref:"dismiss",type:"Button",parent:"modal",id:"dismiss",clickable:true,
            bounds:{left:40,top:60,right:160,bottom:120}},
    ]);
    const host=stepHost(state),{ui,click}=await webview(t,state);
    const [row,icon,,main,,label,,legacy,modal,dismiss]=state.page.nodes;
    for (const node of [row,icon,main,label,legacy,modal]) {
        assert.equal(canPressDirect(state.page,node),false);
        assert.doesNotMatch(ui.elementControls(node),/data-el="step"/);
        click("step");
    }
    assert.equal(posted.length,0);
    await assert.rejects(host.handle({type:"elementStep",frameId:"a",sourceRef:label.ref,locator:label.selector}),/invalid press/);
    assert.equal(canPressDirect(state.page,dismiss),true);
    assert.match(ui.elementControls(dismiss),/data-el="step"/);
    click("step");
    await host.handle(posted.pop());
    assert.deepEqual(host.view.steps,[{command:"press",input:{target:dismiss.selector}}]);
});

test("watch sampling leaves a full idle interval after slow reads and ignores unrelated publishes",async t=>{
    const state=fixture();
    state.elements.watches=[{id:"watch",property:"visible",history:[],locator:{id:"next"}}];
    const {update,tick,get}=await webview(t,state);
    tick(1000);
    update({...state,casesLoading:true});
    tick(1000);
    update({...state,aiResults:{}});
    tick(499);
    assert.deepEqual(posted,[]);
    tick(1);
    assert.deepEqual(posted,[{type:"elementSample"}]);
    update({...state,busy:true});
    tick(2400);
    update(state);
    tick(100); // The former fixed-rate timer would have started another read here.
    assert.equal(posted.length,1);
    for (let index=0;index<4;index++) {
        tick(500);
        update({...state,casesLoading:index%2===0});
    }
    tick(399);
    assert.equal(posted.length,1);
    tick(1);
    assert.equal(posted.length,2);
    get("other").focus();
    tick(8000); // No second read while waiting for a host update.
    assert.equal(posted.length,2);
    update({...state,busy:true});
    tick(15000);
    update({...state,error:"Read failed"});
    tick(2499);
    assert.equal(posted.length,2);
    tick(1);
    assert.deepEqual(posted.map(m=>m.type),Array(3).fill("elementSample"));
});

test("watch sampling cancels obsolete deadlines and resumes only in a visible, connected live inspector",async t=>{
    const state=fixture();
    state.elements.watches=[{id:"watch",property:"visible",history:[],locator:{id:"next"}}];
    const {tick,update,visibility}=await webview(t,state);
    for (const pause of [
        {tool:"recordings"},{busy:true},{deviceDisconnected:true},{devices:[]},{connectionPhase:"snapshot"},
        {connectionPhase:"controls"},{elements:undefined},{elements:{...state.elements,watches:[]}},
        {elements:{...state.elements,picking:true}},
    ]) {
        update(state);
        tick(2000);
        update({...state,...pause});
        tick(100);
        update(state);
        tick(2499);
        assert.deepEqual(posted,[]);
        tick(1);
        assert.deepEqual(posted.pop(),{type:"elementSample"});
        update({...state,...pause});
        tick(10000);
        assert.deepEqual(posted,[]);
    }
    update(state);
    tick(2300);
    visibility(true);
    tick(5000);
    visibility(false);
    tick(2499);
    assert.deepEqual(posted,[]);
    tick(1);
    assert.deepEqual(posted.pop(),{type:"elementSample"});
    update(state);
    tick(2499);
    update({...state,device:"another",devices:["another"]});
    tick(2499);
    assert.deepEqual(posted,[]);
    tick(1);
    assert.deepEqual(posted,[{type:"elementSample"}]);
});

test("focus pauses the timer, and blurring a clean field restarts it without a host round trip",async t=>{
    const state=fixture();
    state.elements.watches=[{id:"watch",property:"visible",history:[],locator:{id:"next"}}];
    const {tick,get,blur}=await webview(t,state);
    tick(2499);
    get("replacement").focus();
    tick(20);
    blur();
    await Promise.resolve();
    tick(2499);
    assert.deepEqual(posted,[]);
    tick(1);
    assert.deepEqual(posted,[{type:"elementSample"}]);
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
    update({...state,busy:true});
    update(state);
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
    tick();
    update({...state,busy:true});
    update(state);
    tick();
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

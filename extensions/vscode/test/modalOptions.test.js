"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {hitsAt,selectNodes} = require("../media/elementsLocator");
const {indirectPress,canPressDirect} = require("../media/pressTarget");
const {observationsForStep,stepLocator} = require("../src/caseLocators");
const {controlTarget,phoneControlStep} = require("../src/controlRecording");
const {pageView} = require("../src/model");

const box=(left,top,right,bottom)=>({left,top,right,bottom});
const node=(ref,parent,type,bounds,fields)=>({ref,parent,type,bounds,bundleName:"demo",
    hostWindowId:"1",displayId:"0",visible:true,enabled:true,...fields});

function option(key,top,text,checked,list="list") {
    const row=box(0,top,320,top+64);
    const marker=box(264,top+12,304,top+52);
    return [
        node(key+"Item",list,"ListItem",row),
        node(key+"Box",key+"Item","Column",row),
        node(key,key+"Box","Row",row,{clickable:true,checkable:true,checked}),
        node(key+"Text",key,"Text",box(20,top+16,220,top+48),{text}),
        node(key+"Wrap",key,"__Common__",marker),
        node(key+"Inner",key+"Wrap","Column",marker),
        node(key+"Radio",key+"Inner","Button",marker,{clickable:true,accessibilityId:key+"-temporary"}),
        ...(checked ? [node(key+"Dot",key+"Radio","Circle",box(274,top+22,294,top+42))] : []),
    ];
}

function options(selected="blue",second="Green") {
    return [
        node("dialog",null,"Dialog",box(0,0,320,300),{clickable:true}),
        node("list","dialog","List",box(0,20,320,148),{scrollable:true}),
        ...option("blue",20,"Blue",selected==="blue" || selected==="both"),
        ...option("green",84,second,selected==="green" || selected==="both"),
    ];
}

const view=nodes=>pageView({quality:{complete:true},nodes},{elements:true});
const find=(nodes,ref)=>nodes.find(n=>n.ref===ref);
const press=(page,x,y)=>controlTarget(page,"press",{x,y});

test("the row, caption, radio and radio edge record the same scoped option across selection changes",()=>{
    const page=view(options()), next=view(options("green"));
    for (const [key,y] of [["blue",52],["green",116]]) {
        const caption=press(page,80,y);
        assert.equal(caption.node?.ref,key+"Text");
        const {locator}=caption;
        assert.equal(locator.type,"Text");
        assert.equal(locator.text,find(page.nodes,key+"Text").text);
        assert.equal(locator.within.type,"Row");
        assert.equal(locator.within.checkable,true);
        assert.equal(locator.within.clickable,true);
        assert.equal(locator.within.within.type,"Dialog");
        assert.doesNotMatch(JSON.stringify(locator),/"(?:checked|ref|parent)":/);
        for (const current of [page,next]) {
            assert.deepEqual(selectNodes(current.nodes,locator).map(n=>n.ref),[key+"Text"]);
            for (const x of [8,80,240,264,284,303]) {
                const result=press(current,x,y);
                assert.equal(result.node?.ref,key+"Text",key+" x="+x+" "+result.issue);
                assert.deepEqual(result.locator,locator);
            }
        }
    }
});

test("inspector and case picker map both radio states to their verified row captions",()=>{
    const page=view(options());
    for (const [key,y] of [["blue",52],["green",116]]) {
        const {locator}=press(page,80,y);
        assert.ok(locator);
        assert.equal(canPressDirect(page,find(page.nodes,key+"Radio")),false);
        const refs=key==="blue" ? ["blueRadio","blueDot"] : ["greenRadio"];
        for (const ref of refs)
            assert.deepEqual(indirectPress(page,find(page.nodes,ref))?.locator,locator,ref);
        const step={command:"press",input:{target:locator}};
        const {choices,matches}=observationsForStep(stepLocator(step),[{...page,source:"live"}]);
        assert.deepEqual(matches,{count:1,complete:true});
        for (const x of [8,80,240,264,284,303])
            assert.deepEqual(hitsAt(choices,{x,y}).map(n=>n.selector),[locator],key+" x="+x);
    }
});

test("unverified radios and unsafe caption centers never redirect to a modal option",()=>{
    const cases=[
        ["no selection",options(null)],
        ["selected row has no marker",options().filter(n=>n.ref!=="blueDot")],
        ["two selected",options("both")],
        ["duplicate caption",options("blue","Blue")],
        ["long press action",options().map(n=>n.ref==="greenRadio" ? {...n,longClickable:true} : n)],
        ["covered radio",[...options(),node("cover","dialog","Button",box(260,92,310,140),{clickable:true,id:"dismiss"})]],
        ["covered caption",[...options(),node("cover","dialog","Button",box(108,104,132,128),{clickable:true,id:"dismiss"})]],
        ["second action",[...options(),node("action","green","Button",box(222,104,248,128),{clickable:true,id:"remove"})]],
        ["interactive mark",[...options(),node("action","greenRadio","Button",box(274,106,294,126),{clickable:true,id:"remove"})]],
    ];
    for (const [name,nodes] of cases) {
        const page=view(nodes);
        assert.ok(press(page,265,116).issue,name);
        assert.equal(indirectPress(page,find(page.nodes,"greenRadio")),undefined,name);
    }
});

test("a native tap on a radio must corroborate the caption and bounds in the same row",()=>{
    const page=view(options());
    const step={input:{kind:"click",x:284,y:116}};
    const target=press(page,80,116).locator;
    const radio={type:"Button",bundleName:"demo",text:"Green",bounds:find(page.nodes,"greenRadio").bounds};
    const row={...radio,type:"Row",bounds:find(page.nodes,"green").bounds};
    const tap=control=>phoneControlStep(page,step,control);
    assert.deepEqual(tap(radio).step.input.target,target);
    assert.deepEqual(tap(row).step.input.target,target);
    for (const bad of [undefined,{...radio,text:"Blue"},{...radio,bundleName:"other"},
        {...radio,bounds:find(page.nodes,"blueRadio").bounds},{...radio,bounds:undefined}])
        assert.ok(tap(bad).issue);
});

test("an unrelated list cannot borrow a selected marker from its neighbor",()=>{
    const page=view([...options(),node("other","dialog","List",box(0,160,320,224)),
        ...option("extra",160,"Orange",false,"other")]);
    assert.ok(press(page,284,192).issue);
    assert.equal(indirectPress(page,find(page.nodes,"extraRadio")),undefined);
});

"use strict";

const assert=require("node:assert/strict");
const {test}=require("node:test");
const {pageView}=require("../src/model");
const {recordingChoices,choiceAt}=require("../src/recordingChoices");
const {controlTarget}=require("../src/controlRecording");
const {selectNodes}=require("../media/elementsLocator");

const box=(left,right,top=0,bottom=48)=>({left,top,right,bottom});
const node=(ref,type,bounds,fields)=>({ref,type,bounds,bundleName:"demo",visible:true,enabled:true,
    hostWindowId:"main",displayId:"0",...fields});
const button=(ref,bounds,fields)=>node(ref,"Button",bounds,{clickable:true,...fields});
const view=nodes=>pageView({quality:{complete:true},nodes},{elements:true});
const click=(x=12,y=18)=>({kind:"click",x,y});
const selected=(result,key="automatic")=>result.choices.find(c=>c.id===result[key]);

test("a combination of repeated attributes can recover one control and survive row reordering",()=>{
    const pages=reverse=>view([
        button("@tmp-a",reverse?box(60,120):box(0,60),{id:"item",text:"Blue",accessibilityId:"volatile"}),
        button("@tmp-b",reverse?box(0,60):box(60,120),{id:"item",text:"Green"}),
        button("@tmp-c",box(120,180),{id:"other",text:"Blue"}),
    ]);
    const page=pages(false);
    assert.equal(controlTarget(page,"press",click()).issue,"recordingPickControl");
    const result=recordingChoices(page,click());
    const best=selected(result);
    assert.equal(best.label,"Blue");
    assert.equal(result.recommended,best.id);
    assert.deepEqual(best.locator,{bundleName:"demo",type:"Button",id:"item",text:"Blue"});
    assert.equal(choiceAt(result.choices,click()),best);
    assert.equal(selectNodes(pages(true).nodes,best.locator)[0].ref,"@tmp-a");
    assert.doesNotMatch(JSON.stringify(result),/@tmp|volatile|accessibilityId|"ref"|"checked"/);
});

test("description scopes disambiguate identical commands; anonymous scope-only picks require confirmation",()=>{
    const page=view([
        node("first","Column",box(0,60),{description:"Shelf A"}),
        button("a",box(0,60),{parent:"first",text:"Open"}),
        node("second","Column",box(60,120),{description:"Shelf B"}),
        button("b",box(60,120),{parent:"second",text:"Open"}),
        node("third","Row",box(120,180),{id:"filters"}),
        button("c",box(120,180),{parent:"third"}),
    ]);
    const result=recordingChoices(page,click());
    const best=selected(result);
    assert.equal(best.locator.within.description,"Shelf A");
    assert.equal(best.locator.text,"Open");
    assert.match(best.detail,/Shelf A/);
    assert.equal(choiceAt(result.choices,click(85)).locator.within.description,"Shelf B");
    const anonymous=recordingChoices(page,click(150));
    assert.equal(anonymous.automatic,undefined);
    assert.equal(selected(anonymous,"recommended").locator.within.id,"filters");
    assert.equal(selected(anonymous,"recommended").locator.clickable,true);
});

test("a sole caption on a custom control can identify its owner through transparent nesting",()=>{
    const page=view([
        node("layout","Column",box(0,240),{clickable:true}),
        node("nested","Flex",box(5,220),{parent:"layout"}),
        node("caption","Text",box(30,150),{parent:"nested",text:"周六 下午"}),
        node("other","Column",box(240,480),{clickable:true}),
    ]);
    assert.ok(controlTarget(page,"press",click()).issue);
    const best=selected(recordingChoices(page,click()));
    assert.deepEqual(best.locator,{bundleName:"demo",type:"Text",text:"周六 下午",
        within:{bundleName:"demo",type:"Column",clickable:true}});
    assert.deepEqual(best.bounds,box(0,240));
    assert.equal(selectNodes(page.nodes,best.locator)[0].ref,"caption");
});

function modal(alter=()=>{}) {
    const nodes=[
        button("covered",box(0,320,0,160),{id:"background"}),
        node("dialog","Dialog",box(0,320,0,160),{clickable:true}),
        node("list","List",box(0,320,0,160),{parent:"dialog"}),
        node("item","ListItem",box(0,320),{parent:"list"}),
        node("row","Row",box(0,320),{parent:"item",clickable:true,checkable:true,checked:false}),
        node("text","Text",box(20,240),{parent:"row",text:"Green"}),
        button("dot",box(260,300,4,44),{parent:"row",accessibilityId:"transient"}),
        button("close",box(260,300,90,130),{id:"close",parent:"dialog"}),
    ];
    alter(nodes);
    return view(nodes);
}

test("an unproven radio can only suggest its row; modal picks retain dialog scope",()=>{
    const page=modal();
    const tap=click(280);
    assert.ok(controlTarget(page,"press",tap).issue);
    const result=recordingChoices(page,tap);
    const candidate=selected(result,"recommended");
    assert.equal(result.automatic,undefined);
    assert.equal(candidate.locator.text,"Green");
    assert.equal(candidate.locator.within.within.type,"Dialog");
    assert.equal(choiceAt(result.choices,tap),undefined);
    assert.equal(choiceAt(result.choices,click(50)),candidate);
    assert.equal(choiceAt(result.choices,click(280,100)).locator.within.type,"Dialog");
    assert.doesNotMatch(JSON.stringify(result),/background|transient/);
    const named=recordingChoices(modal(nodes=>nodes[6].id="more"),tap);
    assert.equal(selected(named).locator.id,"more");
});

test("blocked centers, foreground conflicts and hidden duplicate captions cannot authorize repair",()=>{
    for(const change of [
        ns=>ns.push(node("second","Dialog",box(0,320,0,160),{clickable:true})),
        ns=>ns.push(button("foreign",box(110,170),{hostWindowId:"other",id:"foreign"})),
        ns=>ns.push(button("cover",box(100,150),{parent:"dialog",id:"cover"})),
        ns=>ns.push({...ns[4],ref:"sibling"},{...ns[5],ref:"same",parent:"sibling",visible:false}),
        ns=>ns[3].enabled=false,
    ]) {
        const result=recordingChoices(modal(change),click(60));
        assert.equal(result.automatic,undefined);
        assert.equal(result.recommended,undefined);
        assert.doesNotMatch(JSON.stringify(result),/background|Green/);
    }
});

test("a named list cannot turn an unproven radio into an anonymous automatic action",()=>{
    const result=recordingChoices(modal(ns=>ns[2].id="filters"),click(275));
    assert.equal(result.automatic,undefined);
    assert.equal(choiceAt(result.choices,click(275)),undefined);
    assert.equal(selected(result,"recommended").label,"Green");
});

test("distance ordering never narrows the set used to prove uniqueness",()=>{
    const nodes=Array.from({length:90},(_,i)=>button("b"+i,box(0,90,i*48,i*48+48),
        {id:i===89 ? "row0" : "row"+i}));
    const page=view(nodes), result=recordingChoices(page,click());
    assert.equal(result.automatic,undefined);
    assert.equal(result.recommended,undefined);
    assert.equal(choiceAt(result.choices,click()),undefined);
    assert.ok(result.choices.every(c=>c.locator.id!=="row0"));
    const fromBottom=recordingChoices(page,click(8,88*48+10));
    assert.equal(selected(fromBottom).locator.id,"row88");
});

test("two overlapping controls stay separate and a missing target is never silently replaced by a neighbor",()=>{
    const page=view([button("a",box(0,100),{id:"left"}),button("b",box(90,190),{id:"right"})]);
    for(const x of [98,225]) {
        const {choices,automatic,recommended}=recordingChoices(page,click(x));
        assert.equal(choices.length,2);
        assert.equal(automatic,undefined);
        assert.equal(recommended,undefined);
        assert.equal(choiceAt(choices,click(x)),undefined);
        assert.equal(choiceAt(choices,click(60)).locator.id,"left");
        assert.equal(choiceAt(choices,click(130)).locator.id,"right");
    }
});

test("invalid snapshots, sensitive fields, unstable-only attributes and non-clicks return no unsafe data",()=>{
    const page=view([
        button("a",box(0,60),{id:"passwordField",text:"sensitive"}),
        button("b",box(60,120),{editable:true,id:"query",text:"value"}),
        button("c",box(120,180),{description:"person@example.test"}),
        button("d",box(180,240),{text:"123456"}),
        button("e",box(240,300),{uniqueId:"volatile",accessibilityId:"123",checked:true}),
    ]);
    assert.deepEqual(recordingChoices(page,click()),{choices:[]});
    const valid=view([button("control",box(0,60),{id:"ok"})]);
    for (const p of [null,{...valid,complete:false},{...valid,truncated:true}])
        assert.deepEqual(recordingChoices(p,click()),{choices:[]});
    for (const input of [null,{kind:"click"},click(-1),{kind:"longClick",x:4,y:5},{kind:"swipe",x:3,y:4}])
        assert.deepEqual(recordingChoices(valid,input),{choices:[]});
    const dangerous=recordingChoices(view([button("action",box(0,60),{id:"erase",text:"删除"})]),click());
    assert.equal(dangerous.automatic,undefined);
    assert.equal(selected(dangerous,"recommended").label,"删除");
});

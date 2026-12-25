"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {hitsAt, selectNodes} = require("../media/elementsLocator");
const {observationsForStep, stepLocator} = require("../src/caseLocators");
const {controlTarget} = require("../src/controlRecording");
const {pageView} = require("../src/model");

function controls() {
    const bounds = (left,right)=>({left,top:0,right,bottom:40});
    const node = (ref,type,parent,left,right,fields)=>({ref,parent,type,bounds:bounds(left,right),
        visible:true,enabled:true,bundleName:"store",...fields});
    return [
        node("nav","Navigation",undefined,0,240,{id:"catalog"}),
        node("row","Row","nav",0,80,{id:"filter",checkable:true,accessibilityId:"changing-id"}),
        node("box","Stack","row",0,20,{id:"indicator"}),
        node("name","Text","row",20,80,{id:"filter",text:"Available"}),
        node("button","Button","nav",90,160,{clickable:true}),
        node("inner","Row","button",100,150),
        node("caption","Text","inner",110,140,{text:"Apply"}),
        node("input","TextInput","nav",170,210,{id:"query",editable:true,hint:"Search"}),
    ];
}

function inspect(nodes) {
    const page = pageView({quality:{complete:true},nodes},{elements:true});
    const lookup = step=>observationsForStep(stepLocator(step),[{...page,source:"live"}]);
    const press = target=>lookup({command:"press",input:{target}});
    return {page,lookup,press};
}

test("reselecting a press on the row, indicator, button edge or caption preserves the recording locator",()=>{
    const {page,press}=inspect(controls());
    for (const [x,ref] of [[8,"row"],[50,"row"],[95,"caption"],[125,"caption"]]) {
        const point={x,y:18};
        const target=controlTarget(page,"press",point);
        assert.equal(target.node.ref,ref);
        const {choices,matches}=press(target.locator);
        assert.deepEqual(matches,{count:1,complete:true});
        const hits=hitsAt(choices,point);
        assert.equal(hits.length,1);
        assert.deepEqual(hits[0].selector,target.locator);
        assert.deepEqual(hits[0].bounds,target.owner.bounds);
        if (ref==="caption") assert.equal(hits[0].label,"Apply");
    }
    assert.deepEqual(hitsAt(press({}).choices,{x:85,y:18}),[]);
});

test("a caption stays scoped to the button when another label appears, and an overlay prevents unsafe re-selection",()=>{
    const nodes=controls();
    const original=inspect(nodes).press({}).choices.find(c=>c.label==="Apply").selector;
    assert.equal(original.within.type,"Button");
    nodes.push({...nodes[6],parent:"nav",ref:"title",bounds:{left:212,right:235,top:0,bottom:40}});
    const {page,press}=inspect(nodes);
    assert.deepEqual(selectNodes(page.nodes,original).map(n=>n.ref),["caption"]);
    assert.deepEqual(hitsAt(press(original).choices,{x:125,y:18})[0].selector,original);
    nodes.push({...nodes[4],id:"overlay",ref:"overlay",bounds:nodes[6].bounds});
    const covered=inspect(nodes).press(original).choices;
    assert.deepEqual(hitsAt(covered,{x:125,y:18}).map(c=>c.selector.id),["overlay"]);
    assert.deepEqual(hitsAt(covered,{x:95,y:18}),[]);
});

test("non-press checks, fill, and saved control lists do not inherit live press filtering",()=>{
    const {lookup}=inspect(controls());
    const check=lookup({assert:{selector:{text:"Available"}}});
    assert.equal(check.matches.count,1);
    assert.ok(check.choices.some(c=>c.selector.text==="Available"));
    assert.ok(check.choices.some(c=>c.selector.id==="catalog"));
    assert.deepEqual(lookup({command:"fill",input:{target:{}}}).choices.map(c=>c.selector.id),["query"]);
    const selector={id:"archived"};
    const saved=observationsForStep(stepLocator({command:"press",input:{target:selector}}),
        [{source:"recorded",nodes:[{type:"Row",label:"Earlier",selector}]}]);
    assert.deepEqual(saved.choices.map(c=>c.selector),[selector]);
});

test("a modal list owns overlapping press regions even when a smaller underlying control remains visible",()=>{
    const nodes=controls(), bounds={left:0,top:0,right:180,bottom:40};
    const modal={ref:"modal",type:"Dialog",visible:true,enabled:true,clickable:true,bounds,bundleName:"store"};
    nodes.push(modal,
        {...modal,ref:"shade",parent:"modal",type:"Column",accessibilityId:"overlay"},
        {...modal,ref:"option",parent:"modal",type:"Row",id:"discount",
            bounds:{left:0,top:0,right:165,bottom:40}},
        {...modal,ref:"uncovered",type:"Button",id:"outside",bounds:{left:220,top:0,right:240,bottom:40}});
    const {press,lookup}=inspect(nodes);
    const {choices}=press({});
    assert.deepEqual(choices.map(c=>c.selector.id),["discount","outside"]);
    assert.deepEqual(hitsAt(choices,{x:115,y:18}).map(c=>c.selector.id),["discount"]);
    assert.deepEqual(hitsAt(choices,{x:175,y:18}),[]);
    assert.ok(lookup({assert:{selector:{id:"query"}}}).choices.some(c=>c.selector.id==="query"));
    modal.visible=false;
    assert.ok(inspect(nodes).press({}).choices.some(c=>c.selector.id==="query"));
});

test("a modal option uses a scoped caption without claiming the independent radio button",()=>{
    const nodes=controls();
    const option={bundleName:"store",visible:true,enabled:true,bounds:{left:0,top:0,right:240,bottom:40}};
    nodes.push(
        {...option,ref:"modal",type:"Dialog",clickable:true},
        {...option,ref:"item",parent:"modal",type:"ListItem"},
        {...option,ref:"choice",parent:"item",type:"Row",clickable:true,checkable:true},
        {...option,ref:"caption2",parent:"choice",type:"Text",text:"Apply",bounds:{left:0,top:10,right:200,bottom:30}},
        {...option,ref:"radio",parent:"choice",type:"Button",clickable:true,bounds:{left:200,top:5,right:240,bottom:35}});
    const {page,press}=inspect(nodes);
    const {choices}=press({});
    const target=controlTarget(page,"press",{x:120,y:20});
    assert.equal(target.node.ref,"caption2");
    assert.equal(target.locator.within.within.type,"Dialog");
    assert.deepEqual(hitsAt(choices,{x:120,y:3}).map(c=>c.selector),[target.locator]);
    assert.deepEqual(hitsAt(choices,{x:220,y:20}),[]);
});

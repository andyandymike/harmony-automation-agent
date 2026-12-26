"use strict";

const assert=require("node:assert/strict");
const {test}=require("node:test");
const {pageView}=require("../src/model");
const {resolvePhoneOutcome}=require("../src/phoneOutcome");

const bundleName="example.app",abilityName="Settings";
const box=(left,top,right,bottom)=>({left,top,right,bottom});
const node=(ref,parent,type,bounds,fields={})=>({ref,parent,type,bounds,visible:true,enabled:true,
    bundleName,abilityName,hostWindowId:"4",displayId:"0",pagePath:"preferences",...fields});
const view=(nodes,frameId)=>pageView({frameId,quality:{complete:true},nodes},{elements:true});
const click=(x,y)=>({command:"deviceGesture",input:{kind:"click",x,y}});
function resolve(start,end,step,control,extra) {
    return resolvePhoneOutcome({before:view(start,"before"),after:view(end,"after"),
        step,control,bundleName,abilityName,...extra});
}
function pending(result,issue) {
    assert.equal(result.step.command,"deviceGesture");
    assert.equal(result.step.input.target,undefined);
    if (issue) assert.equal(result.issue,issue);
    else assert(result.issue);
}
const tick=checked=>[
    node("row",null,"Row",box(0,0,300,50),{id:"news",clickable:true,checkable:true,checked}),
    node("box","row","Rect",box(6,6,44,44)),
    ...(checked?[node("mark","box","Image",box(14,14,36,36))]:[]),
    node("caption","row","Text",box(50,0,280,50),{id:"news",text:"News"}),
];
const native={bundleName,type:"Text",id:"news",bounds:box(50,0,280,50)};
test("checkbox and caption share a stable locator with or without native metadata",()=>{
    for (const [point,control] of [[click(12,12),undefined],[click(130,20),native]]) {
        for (const initial of [false,true]) {
            const before=tick(initial),after=tick(!initial);
            const result=resolve(before,after,point,control);
            assert.deepEqual(result.step,{command:"press",input:{target:{bundleName,id:"news",type:"Row"}},label:"news"});
            assert.equal(point.input.kind,"click");
        }
    }
});
test("identical late layouts never prove the intermediate state, even for a native caption",()=>{
    for (const checked of [false,true]) {
        const r=resolve(tick(checked),tick(checked),click(130,20),native);
        pending(r,"recordingOutcomeUnclear");
        assert.equal(r.reviewable,true);
    }
    const step=click(12,12);
    for (const field of [{checked:undefined},{checkable:false},{bounds:box(0,0,300,60)}]) {
        const changed=tick(true);
        Object.assign(changed[0],field);
        pending(resolve(tick(false),changed,step));
    }
    const other=node("extra",null,"Button",box(0,70,150,120),{clickable:true,id:"other"});
    pending(resolve([...tick(false),other],[...tick(true),{...other,text:"Changed"}],step));
});
test("a tap needs coherent, ordered evidence in the same app, window, display and page",()=>{
    const step=click(130,20);
    const before=view(tick(false),"same"),after=view(tick(true),"same");
    for (const extra of [
        {before,after},{before:undefined},{after:undefined},{after:{...after,truncated:true}},
        {before:{...before,complete:false}},{bundleName:"other"},{abilityName:"Other"},
    ]) pending(resolve(tick(false),tick(true),step,native,extra));
    for (const scope of [{bundleName:"other"},{abilityName:"Other"},{hostWindowId:"5"},{pagePath:"other"},{displayId:"1"}])
        pending(resolve(tick(false),tick(true).map(n=>({...n,...scope})),step,native));
    pending(resolve(tick(false),tick(true),step,{...native,id:"unknown"}),"recordingTouchMismatch");
    pending(resolve(tick(false),tick(true),step,{...native,bundleName:"other"}),"recordingTouchMismatch");
    pending(resolve(tick(false),tick(true),step,undefined,{bundleName:undefined}));
});
test("reject malformed points and covered or disabled targets, including an unsafe replay center",()=>{
    for (const point of [click(-1,15),click(300,8),click(0,50),click(12.3,8),click(15,NaN)])
        pending(resolve(tick(false),tick(true),point));
    for (const obstruction of [
        node("button",null,"Button",box(130,0,180,50),{clickable:true,id:"other"}),
        node("over",null,"Button",box(0,0,50,50),{clickable:true,id:"other"}),
        node("foreign",null,"Column",box(0,0,300,50),{bundleName:"other"}),
        node("d",null,"Dialog",box(0,0,300,50)),
    ]) pending(resolve([...tick(false),obstruction],tick(true),click(15,15)));
    for (const index of [0,1]) {
        const before=tick(false);
        before[index].enabled=false;
        pending(resolve(before,tick(true),click(15,15)));
    }
});

const form=value=>[
    node("region",null,"Column",box(0,200,320,280),{id:"region",clickable:true}),
    node("title","region","Text",box(5,200,300,230),{text:"Region"}),
    node("space","region","Blank",box(5,230,300,240)),
    node("value","region","Text",box(5,240,300,280),{text:value}),
    node("behind",null,"Text",box(0,60,300,190),{text:"Help"}),
];
function option(key,text,y,checked) {
    const area=box(0,y,320,y+64);
    return [
        node(key+"-item","list","ListItem",area),
        node(key,key+"-item","Row",area,{clickable:true,checkable:true,checked}),
        node(key+"-caption",key,"Text",box(20,y+10,205,y+54),{text}),
        node(key+"-radio",key,"Button",box(256,y+12,296,y+52),{clickable:true}),
        ...(checked?[node(key+"-dot",key+"-radio","Circle",box(266,y+22,286,y+42))]:[]),
    ];
}
const modal=()=>[
    ...form("North"),
    node("dialog",null,"Dialog",box(0,0,320,300),{clickable:true}),
    node("question","dialog","Text",box(0,0,250,50),{text:"Region"}),
    node("dismiss","dialog","Button",box(260,0,320,50),{id:"dismiss",clickable:true}),
    node("list","dialog","List",box(0,60,320,188),{scrollable:true}),
    ...option("n","North",60,true),...option("s","South",124,false),
];
const oldText={bundleName,type:"Text",text:"Help",bounds:box(0,60,300,190)};

test("link a blank trigger to its own single-choice dialog and recognize independent dismissal",()=>{
    const open=click(100,235),close=click(290,20);
    assert.deepEqual(resolve(form("North"),modal(),open).step.input.target,{bundleName,id:"region"});
    assert.deepEqual(resolve(modal(),form("North"),close).step.input.target,{bundleName,id:"dismiss"});
    pending(resolve(modal(),form("South"),close));
    pending(resolve(form("North"),modal().map(n=>n.ref==="question"?{...n,text:"Theme"}:n),open));
    pending(resolve(form("North"),modal().map(n=>n.ref==="dialog"?{...n,hostWindowId:"9"}:n),open));
    pending(resolve(form("North"),modal().filter(n=>n.ref!=="n"),open));
    const checkable=n=>n.ref==="region"?{...n,checkable:true,checked:false}:n;
    pending(resolve(form("North").map(checkable),modal().map(checkable),open));
});
test("a uniquely verified field update can override an inert background hit in the same dialog",()=>{
    for (const [point,control] of [[click(80,142),oldText],[click(276,150),undefined],[click(8,152),undefined]]) {
        const result=resolve(modal(),form("South"),point,control);
        assert.deepEqual(result.step.input.target,{bundleName,type:"Text",text:"South",
            within:{bundleName,type:"Row",clickable:true,checkable:true,within:{bundleName,type:"Dialog"}}});
    }
    for (const control of [{...oldText,text:"Different"},{...oldText,id:"stale"},
        {...oldText,bounds:box(0,60,300,164)},{...oldText,bundleName:"other"}])
        pending(resolve(modal(),form("South"),click(80,142),control),"recordingTouchMismatch");
    pending(resolve(modal().map(n=>n.ref==="behind"?{...n,clickable:true}:n),form("South"),click(80,142),oldText));
    pending(resolve(modal(),form("North"),click(80,142),oldText));
    // A checked item in an unrelated list cannot identify this picker.
    const otherList=modal().map(n=>n.ref==="n-item" ? {...n,parent:"alternative"}:n);
    otherList.splice(otherList.findIndex(n=>n.ref==="n-item"),0,
        node("alternative","dialog","List",box(0,60,320,124)));
    pending(resolve(otherList,form("South"),click(80,142),oldText));
});
test("dialog choices allow form reflow but reject rotation and unrelated changed values",()=>{
    const root=(w,h)=>({ref:"screen",bounds:box(0,0,w,h)});
    const point=click(80,142);
    pending(resolve([root(320,600),...modal()],[root(600,320),...form("South")],point),"recordingTouchMismatch");
    const extra=node("other",null,"Row",box(0,310,320,380),
        {id:"other",checkable:true,clickable:true,checked:false,selected:false});
    const first=[...modal(),extra],last=form("South");
    assert.equal(resolve(first,[...last,{...extra,bounds:box(0,340,320,410)}],point).step.command,"press");
    for (const change of [{checked:true},{selected:true}])
        pending(resolve(first,[...last,{...extra,...change}],point),"recordingOutcomeUnclear");
    const entry={...extra,type:"TextInput",editable:true,text:"original"};
    pending(resolve([...modal(),entry],[...last,{...entry,text:"changed"}],point));
    pending(resolve(modal(),[...last,node("other","region","Text",box(0,210,20,230),{text:"extra"})],point));
});

test("a radio tap that did nothing cannot be rewritten as a working label tap",()=>{
    const point=click(276,150),control={bundleName,type:"Button",text:"South",bounds:box(256,136,296,176)};
    for (const native of [control,undefined]) {
        const r=resolve(modal(),modal(),point,native);
        pending(r,"recordingOutcomeUnclear");
        assert.equal(r.reviewable,true);
        pending(resolve(modal(),form("North"),point,native));
        pending(resolve(modal(),[...form("North"),node("other",null,"Text",box(0,0,100,56),{text:"South"})],point,native));
        pending(resolve(modal(),form("South").map(n=>n.ref==="region"?{...n,id:"other"}:n),point,native));
    }
});
test("verified native buttons can change their own state but unrelated changes are not confirmation",()=>{
    const button=node("star",null,"Button",box(0,0,50,50),{id:"star",selected:false,clickable:true});
    const control={bundleName,type:"Button",id:"star",bounds:button.bounds};
    const before=[button],after=[{...button,selected:true}],tap=click(20,20);
    assert.deepEqual(resolve(before,after,tap,control).step.input.target,{bundleName,id:"star"});
    pending(resolve(before,after,tap));
    pending(resolve(before,[button,...form("South")],tap,control));
    assert.deepEqual(resolve(before,after,{input:{kind:"back"}}).step,{command:"back",input:{}});
    pending(resolve(before,after,{command:"deviceGesture",input:{kind:"swipe"}}),"recordingGestureOnly");
});

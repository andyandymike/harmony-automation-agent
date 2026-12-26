"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const loadView=require("../test-support/loadWebview");

test("hover outlines follow contain fitting, a scaled touch grid and partially clipped bounds",async()=>{
    const {projectHover}=await loadView("recordingHover");
    const canvas={width:100,height:200,getBoundingClientRect:()=>({width:300,height:400})};
    const frame={width:500,height:1000};
    const first=projectHover(canvas,frame,{x:250,y:500},{left:50,top:100,right:300,bottom:500});
    assert.equal(first.x,150);
    assert.equal(first.y,200);
    assert.deepEqual(first.box,{left:70,top:40,width:100,height:160});
    canvas.getBoundingClientRect=()=>({width:100,height:400});
    const second=projectHover(canvas,frame,{x:250,y:500},{left:-5,top:10,right:700,bottom:2000});
    assert.deepEqual(second.box,{left:0,top:102,width:100,height:198});
    assert.equal(projectHover(canvas,frame,{x:0,y:0},{left:80,top:0,right:70,bottom:10}).box,undefined);
});

async function harness(t) {
    const {installRecordingHover}=await loadView("recordingHover");
    const layers={}, events={}, commands=[];
    function on(type,fn){events[type]=fn;}
    global.window={addEventListener:on};
    global.document={addEventListener:on,getElementById:id=>layers[id]??={
        hidden:true,dataset:{},style:{},getBoundingClientRect:()=>({width:96,height:24}),
    }};
    t.after(()=>{delete global.document;delete global.window;});
    t.mock.timers.enable({apis:["setTimeout"]});
    const canvas={width:100,height:200,addEventListener:on,getBoundingClientRect:()=>({width:400,height:300})};
    const state={ready:true,language:"zh-CN",frame:{epoch:8,geometry:1,imageId:2,width:100,height:200}};
    const hover=installRecordingHover(canvas,{
        postLive:message=>commands.push(message),point:e=>e.clientX<100?{x:e.clientX,y:25}:undefined,
        getFrame:()=>state.frame,enabled:()=>state.ready,language:()=>state.language,
    });
    const move=(x=5,options)=>events.pointermove({clientX:x,clientY:25,pointerType:"mouse",buttons:0,isTrusted:true,...options});
    const send=()=>{t.mock.timers.tick(60);return commands.at(-1);};
    return {commands,send,move,state,events,...hover,layer:layers["record-hover"],
        label:layers["record-hover-label"],outline:layers["record-hover-box"]};
}

test("hover requests are debounced, response IDs are mandatory and preparation never replaces a result",async t=>{
    const {send,move,commands,receive,layer,label,outline,state}=await harness(t);
    move();
    t.mock.timers.tick(40);
    move(6);
    t.mock.timers.tick(40);
    assert.equal(commands.length,0);
    const request=send();
    assert.equal(commands.length,1);
    assert.deepEqual(request.point,{x:6,y:25});
    assert.equal(request.userMove,true);
    const reply={...request,type:"hoverResult",status:"element",bounds:{left:5,top:20,right:30,bottom:40}};
    for (const field of ["hoverId","epoch","geometry","imageId"]) {
        receive({...reply,[field]:99});
        assert.ok(layer.hidden);
    }
    receive({...reply,status:"preparing",bounds:undefined});
    assert.equal(label.textContent,"识别中…");
    assert.ok(outline.hidden);
    receive(reply);
    assert.equal(layer.hidden,false);
    assert.equal(outline.hidden,false);
    assert.equal(outline.style.left,"132.5px");
    assert.ok(parseFloat(label.style.left)>=275);
    assert.equal(label.textContent,"已识别元素");
    receive({...reply,status:"preparing"});
    assert.equal(layer.dataset.status,"element");
    move(6);
    send();
    assert.equal(commands.length,1);
    move(7);
    assert.ok(layer.hidden);
    state.language="en";
    const next=send();
    receive(reply);
    assert.ok(layer.hidden);
    receive({...reply,...next,status:"ambiguous"});
    assert.equal(label.textContent,"Multiple matches");
    move(8);
    receive({...send(),type:"hoverResult",status:"unknown"});
    assert.ok(outline.hidden);
    assert.equal(label.textContent,"No element found");
});

test("new images invalidate the old hint and only the same geometry can recheck a stationary cursor",async t=>{
    const {move,send,receive,sync,layer,state,commands}=await harness(t);
    move();
    const reply={...send(),type:"hoverResult",status:"unknown"};
    receive(reply);
    state.frame={...state.frame,imageId:3};
    sync();
    assert.ok(layer.hidden);
    const next=send();
    assert.equal(next.imageId,3);
    assert.equal(next.userMove,false);
    receive(reply);
    assert.ok(layer.hidden);
    receive({...next,status:"unknown"});
    assert.equal(layer.hidden,false);
    state.frame={...state.frame,geometry:2};
    sync();
    assert.ok(layer.hidden);
    send();
    assert.equal(commands.length,2);
});

test("provisional outlines and changes yield to the verified hover result",async t=>{
    const {move,send,receive,outline,label}=await harness(t);
    move();
    const reply={...send(),type:"hoverResult",bounds:{left:2,top:22,right:18,bottom:30}};
    receive({...reply,status:"candidate"});
    assert.equal(label.textContent,"候选区域");
    assert.equal(outline.hidden,false);
    receive({...reply,status:"changed",bounds:undefined});
    assert.equal(label.textContent,"画面已变化");
    assert.equal(outline.hidden,true);
    receive({...reply,status:"element"});
    assert.equal(label.textContent,"已识别元素");
    receive({...reply,status:"candidate"});
    assert.equal(label.textContent,"已识别元素");
});

test("pressing, leaving, scrolling, losing focus or becoming busy drops hints and pending requests",async t=>{
    const {move,send,events,state,commands,receive,sync,layer}=await harness(t);
    move(5,{pointerType:"touch"});
    move(5,{buttons:1});
    move(104);
    send();
    assert.equal(commands.length,0);
    for (const event of ["pointerdown","pointerleave","pointercancel","wheel","blur","scroll","resize","visibilitychange"]) {
        move();
        const n=commands.length;
        events[event]();
        send();
        assert.equal(commands.length,n);
        move();
        const sent=send();
        events[event]();
        receive({...sent,status:"element"});
        assert.ok(layer.hidden);
    }
    move();
    const last=send();
    state.ready=false;
    sync();
    state.ready=true;
    receive({...last,status:"element"});
    assert.ok(layer.hidden);
});

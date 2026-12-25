"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const loadView=require("../test-support/loadWebview");

test("a clock, highlight, or unreadable canvas does not open another tap",async()=>{
    const {pageChanged}=await loadView("recordingNextTap");
    const a=new Uint8ClampedArray(32*48*4);
    assert.equal(pageChanged(a,undefined),false);
    assert.equal(pageChanged(undefined,a),false);
    assert.equal(pageChanged(a,a.slice().fill(12)),false);
    assert.equal(pageChanged(a,a.slice().fill(240,0,40*4)),false);
    assert.equal(pageChanged(a,a.slice().fill(240,0,200*4)),true);
});

async function setup(t) {
    const {installNextTap}=await loadView("recordingNextTap");
    const callbacks={},sends=[],changes=[];
    const events={addEventListener(type,fn){callbacks[type]=fn;},setPointerCapture(){},
        getBoundingClientRect(){return {width:100,height:200};}};
    global.window=global.document=events;
    const page={width:100,height:200,imageId:4};
    let active=page;
    const slot=installNextTap(events,{point:e=>({x:e.clientX,y:e.clientY}),current:f=>f===active,
        changed:dropped=>changes.push(dropped),dispatch:(...args)=>sends.push(args)});
    t.after(()=>{ slot.reset();delete global.window;delete global.document; });
    const parent={gestureId:5,base:2,tap:{x:30,y:30}};
    slot.offer(parent,page);
    const result={waitForImage:4,gestureId:5};
    const emit=(name,extra={})=>callbacks[name]({clientX:80,clientY:90,button:0,pointerId:4,
        timeStamp:100,preventDefault(){},stopImmediatePropagation(){},...extra});
    return {slot,sends,emit,changes,page,result,invalidate:()=>{active=undefined;}};
}

for (const order of ["release first","receipt first"]) {
    test("one tap can straddle the parent receipt: "+order,async t=>{
        const {slot,sends,emit,page,result}=await setup(t);
        assert.equal(slot.available,true);
        emit("pointerdown");
        assert.equal(slot.checking,true);
        assert.equal(slot.available,false);
        if (order==="release first") emit("pointerup");
        else slot.complete(result,3);
        assert.equal(sends.length,0);
        if (order==="release first") slot.complete(result,3);
        else emit("pointerup");
        emit("pointerup");
        slot.complete(result,3);
        assert.deepEqual(sends,[[{x:80,y:90},page,5]]);
        assert.equal(slot.checking,false);
    });
}

for (const failure of ["drag","second finger","long","same target","pointercancel","lostpointercapture",
    "blur","resize","visibilitychange","page","image","error","cancelled","step count","wrong parent","expiry"]) {
    test("drop the proposed tap after "+failure,async t=>{
        let now=0;
        t.mock.method(performance,"now",()=>now);
        const {slot,sends,emit,result,invalidate}=await setup(t);
        emit("pointerdown",failure==="same target"?{clientX:31,clientY:30}:{});
        if (failure==="drag") emit("pointermove",{clientX:65});
        if (failure==="second finger") emit("pointerdown",{pointerId:5,isPrimary:false});
        if (["blur","resize","pointercancel","lostpointercapture","visibilitychange"].includes(failure)) emit(failure);
        emit("pointerup",failure==="long"?{timeStamp:700}:{});
        if (failure==="page") invalidate();
        if (failure==="image") result.waitForImage++;
        if (failure==="error") result.error="failed";
        if (failure==="cancelled") result.cancelled=true;
        if (failure==="wrong parent") result.gestureId++;
        if (failure==="expiry") now=1500;
        slot.complete(result,failure==="step count"?2:3);
        assert.deepEqual(sends,[]);
        assert.equal(slot.checking,false);
        assert.equal(slot.available,false);
    });
}

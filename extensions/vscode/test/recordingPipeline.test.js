"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {preparePress,PressFrames}=require("../src/recordingPipeline");
const {LiveDevicePanel}=require("../src/liveDevicePanel");

function worker() {
    return {device:"phone",calls:0,request(command,fields,choose,notify) {
        this.calls++;
        assert.equal(command,"preparePress");
        assert.deepEqual(fields,{});
        return new Promise((resolve,reject)=>{
            this.deliver=()=>{
                const target=choose({frameId:"fresh"});
                if (target) notify?.();
                resolve(target);
            };
            this.reject=reject;
        });
    }};
}

test("a provisional read never supplies a locator unless a single matching gesture claims it", async()=>{
    const early=worker(), cancelled=preparePress(early);
    early.deliver();
    assert.equal(cancelled(early,()=>assert.fail()),undefined);
    const w=worker(), claim=preparePress(w);
    assert.equal(claim(early,()=>assert.fail()),undefined);
    const first=claim(w,page=>page.frameId);
    assert.equal(claim(w,()=>assert.fail()),undefined);
    w.deliver();
    assert.equal(await first,"fresh");
    assert.equal(w.calls,1);
    const lost=worker(), invalid=preparePress(lost);
    lost.reject(new Error("closed"));
    await new Promise(setImmediate);
    assert.equal(invalid(lost,()=>assert.fail()),undefined);
});

function setup(t) {
    const messages=[], state={device:"phone",devices:["phone"],aiResults:{},recording:true,draft:{location:"preview",steps:[]}};
    const bench={state,text:{recordingScreenChanged:"stale"},recordingWorker:worker(),recordingControls:true,errorMessage:e=>e.message};
    const live=new LiveDevicePanel(bench,{visible:true,webview:{postMessage:m=>messages.push(m)}});
    live.ready=true;
    live.sync();
    t.after(()=>live.stop());
    const feed=live.feed;
    Object.assign(feed,{geometry:1,imageId:1,width:100,height:200});
    const event={epoch:feed.epoch,geometry:1,gestureId:9,imageId:1,input:{kind:"click",x:12,y:21}};
    return {live,bench,messages,feed,event};
}

for (const kind of ["click","doubleClick","moved","different gesture","different draft"]) {
    test("a prepared tap cannot be used by another gesture: "+kind,async t=>{
        const {live,bench,event}=setup(t);
        const w=bench.recordingWorker;
        await live.receive({type:"prepareTap",...event});
        assert.equal(w.calls,1);
        let sent=0;
        bench.sendLiveGesture=async(...args)=>{
            const pipeline=args.at(-1);
            const confirmed=pipeline.claim?.(w,()=>{ sent++;return "confirmed"; });
            w.deliver();
            if (confirmed) assert.equal(await confirmed,"confirmed");
        };
        if (kind==="different draft") bench.state.draft={...bench.state.draft};
        await live.receive({type:"gesture",...event,gestureId:kind==="different gesture"?10:9,
            input:{...event.input,kind:kind==="doubleClick"?kind:"click",x:kind==="moved"?55:12}});
        assert.equal(sent,kind==="click"?1:0);
    });
}

test("no early worker call during automatic or physical recording, on stale images or in coordinate mode",async t=>{
    const {live,bench,event}=setup(t);
    const prepare=extra=>live.receive({type:"prepareTap",...event,...extra});
    await prepare({imageId:0});
    await prepare({geometry:3});
    await prepare({epoch:event.epoch-1});
    await prepare({input:{kind:"click",x:1000,y:5}});
    for (const location of ["auto","phone"]) {
        bench.state.draft.location=location;
        await prepare();
    }
    bench.state.draft.location="preview";
    bench.recordingControls=false;
    await prepare();
    assert.equal(bench.recordingWorker.calls,0);
});

for (const elapsed of [850,1350]) {
    test("a delayed click claims only the same in-flight read within its budget: "+elapsed,async t=>{
        let now=1000;
        t.mock.method(performance,"now",()=>now);
        const {live,bench,event}=setup(t), w=bench.recordingWorker;
        await live.receive({type:"prepareTap",...event});
        now+=elapsed;
        bench.sendLiveGesture=async(...args)=>{
            const selection=args.at(-1).claim?.(w,o=>o.frameId);
            w.deliver();
            assert.equal(await selection,elapsed===850?"fresh":undefined);
        };
        await live.receive({type:"gesture",...event});
        assert.equal(w.calls,1);
    });
}

test("capture start, two stable samples, age and geometry gate the preview barrier",t=>{
    let now=1000;
    t.mock.method(performance,"now",()=>now);
    const feed={epoch:1,geometry:1,width:100,height:200,imageId:5}, image={width:100,height:200};
    const ack=new PressFrames(feed);
    const sample=(time,same)=>{now=time+500;ack.sample(feed,image,time,same);return !!ack.ready(feed);};
    assert.equal(sample(900,true),false);
    assert.equal(sample(1100,true),false);
    assert.equal(sample(1320,false),false);
    assert.equal(sample(1590,true),true);
    assert.equal(ack.ready({...feed,geometry:2}),false);
    assert.equal(ack.ready({...feed,epoch:2}),false);
    now+=2000;
    assert.equal(ack.ready(feed),false);
});

for (const scenario of ["stable","in flight","old","moving","incomplete","failed"]) {
    test("overlap preserves the post-action image barrier: "+scenario,async t=>{
        const {live,bench,messages,event,feed}=setup(t);
        let now=1000;
        t.mock.method(performance,"now",()=>now);
        const display={async close(){},async drain(){},async nextFrame(){
            return {data:Buffer.from([this.value]),width:100,height:200,mime:"image/jpeg"};
        }};
        feed.opening=Promise.resolve(display);
        const read=async (value,start)=>{
            display.value=value;
            display.deliveredStart=start;
            now+=270;
            await live.receive({type:"nextFrame",epoch:event.epoch,drawnImage:feed.imageId});
        };
        bench.sendLiveGesture=async(...args)=>{
            const pipeline=args.at(-1);
            pipeline.progress("executing");
            pipeline.progress("acknowledged");
            await read(2,scenario==="old"?800:1050);
            if (scenario!=="in flight") await read(scenario==="moving"?3:2,scenario==="old"?990:1300);
            if (scenario==="failed") return "lost";
            bench.state.page={frameId:"after",complete:scenario!=="incomplete",nodes:[]};
        };
        await live.receive({type:"gesture",...event});
        const ack=messages.at(-1);
        assert.deepEqual(messages.filter(m=>m.type==="gestureStage").map(m=>m.stage),["executing","acknowledged"]);
        if (scenario==="failed") {
            assert.equal(ack.waitForImage,undefined);
            assert.equal(ack.error,"lost");
            return;
        }
        if (scenario==="stable") {
            assert.equal(ack.waitForImage,feed.imageId);
            assert.equal(feed.refresh,undefined);
            assert.equal(feed.controls.frameId,"after");
        } else {
            assert.equal(ack.waitForImage,feed.imageId+1);
            assert.ok(feed.refresh);
            let drains=0;
            display.drain=async()=>{drains++;};
            await read(2,scenario==="in flight"?1300:1550);
            assert.equal(drains,scenario==="in flight"?0:1);
            assert.equal(messages.at(-1).imageId,ack.waitForImage);
        }
        assert.equal(feed.minimumImage,ack.waitForImage);
    });
}

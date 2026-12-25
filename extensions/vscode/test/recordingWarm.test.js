"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {LiveDevicePanel} = require("../src/liveDevicePanel");
const {pageView} = require("../src/model");

const bounds={left:10,top:10,right:50,bottom:40};
const point={x:25,y:25};
const button=(id,box=bounds)=>({type:"Button",ref:"@"+id,id,text:"Private label",visible:true,
    enabled:true,clickable:true,bundleName:"fixture.app",hostWindowId:3,bounds:box});
const tree=(nodes=[button("open")],frameId="page")=>({frameId,nodes,quality:{complete:true}});

// An unclaimed read must reply to the worker with no selection. Count those
// replies separately from actual selections, even if a read finishes late.
function setup(t,{location="preview",nodes,paired=true}={}) {
    const messages=[],requests=[],selections=[];
    const worker={device:"phone",request(command,fields,choose,notify){
        assert.equal(this.pending,undefined);
        assert.deepEqual(fields,{});
        return new Promise((resolve,reject)=>{
            const deliver=(observation=tree(undefined,"fresh"))=>{
                this.pending=undefined;
                const selection=choose(observation);
                if (selection) {
                    selections.push(selection);
                    notify?.();
                }
                resolve(selection);
                return selection;
            };
            const withoutTree=error=>{
                this.pending=undefined;
                if (error) reject(error);
                else resolve({skipped:true});
            };
            this.pending={command,deliver,withoutTree};
            requests.push(command);
        });
    }};
    const draft={location,stepFormat:"controls",steps:[]};
    const state={recording:true,draft,device:"phone",devices:["phone","other"],aiResults:{}};
    const bench={state,recordingWorker:worker,recordingControls:true,text:{recordingScreenChanged:"stale"},
        sendLiveGesture(){ assert.fail("Unexpected input"); },
        errorMessage(error){ throw error; }};
    const live=new LiveDevicePanel(bench,{visible:true,webview:{postMessage:m=>messages.push(m)}});
    live.ready=true;
    live.sync();
    t.after(()=>live.stop());
    const feed=live.feed;
    Object.assign(feed,{geometry:1,imageId:4,width:100,height:200});
    const page=pageView(tree(nodes),{elements:true});
    if (location==="auto") bench.capture={page};
    else state.page=page;
    if (paired) live.pairControls(page,live.screenRevision);
    const frame={epoch:feed.epoch,geometry:1,imageId:4};
    const hover=(extra={})=>live.receive({type:"hoverTarget",...frame,point,hoverId:1,userMove:true,...extra});
    const tap={...frame,gestureId:12,input:{kind:"click",...point}};
    const replies=()=>messages.filter(m=>m.type==="hoverResult");
    return {live,feed,state,bench,worker,requests,selections,frame,hover,tap,replies};
}

for (const [status,nodes] of [
    ["element",[button("open")]],
    ["ambiguous",[button("first"),button("second")]],
    ["unknown",[button("elsewhere",{left:60,top:50,right:80,bottom:70})]],
]) {
    test("paired hover reports "+status+" without leaking control metadata",async t=>{
        const {hover,frame,replies,requests,worker,selections}=setup(t,{nodes});
        await hover();
        assert.deepEqual(replies(),[{type:"hoverResult",...frame,hoverId:1,status,...(status==="element" && {bounds})}]);
        assert.deepEqual(requests,status==="element"?["preparePress"]:[]);
        assert.equal(worker.pending?.deliver(),undefined);
        assert.deepEqual(selections,[]);
    });
}

test("automatic recording can outline its paired control without competing with phone touch capture",async t=>{
    const {hover,replies,requests,live,tap}=setup(t,{location:"auto"});
    await hover();
    await live.receive({type:"prepareTap",...tap});
    assert.equal(replies().at(-1).status,"element");
    assert.deepEqual(requests,[]);
});

test("automatic recording without a paired tree never starts its own read",async t=>{
    const {hover,replies,requests}=setup(t,{location:"auto",paired:false});
    await hover();
    assert.equal(replies().at(-1).status,"unknown");
    assert.deepEqual(requests,[]);
});

test("unrelated frames, invalid points and a worker for another device cannot start hover reads",async t=>{
    const {hover,frame,requests,worker,replies}=setup(t);
    await hover({epoch:frame.epoch+1});
    await hover({geometry:frame.geometry+1});
    await hover({imageId:frame.imageId-1});
    await hover({point:{x:100,y:25}});
    await hover({point:{x:25,y:-1}});
    await hover({point:{x:25.5,y:25}});
    assert.deepEqual(replies(),[]);
    worker.device="other";
    await hover();
    assert.deepEqual(requests,[]);
});

test("only real mouse movement starts a read and only once per image",async t=>{
    const {hover,worker,requests,selections}=setup(t);
    await hover({userMove:false});
    assert.deepEqual(requests,[]);
    await hover({hoverId:2});
    await hover({hoverId:3});
    assert.equal(worker.pending.deliver(),undefined);
    await hover({hoverId:4});
    assert.deepEqual(requests,["preparePress"]);
    assert.deepEqual(selections,[]);
});

test("an idle read answers the latest hover on an unpaired image without selecting anything",async t=>{
    const {hover,worker,replies,requests,selections}=setup(t,{paired:false});
    await hover({point:{x:80,y:80}});
    await hover({hoverId:2});
    assert.equal(replies().at(-1).status,"preparing");
    assert.equal(worker.pending.deliver(),undefined);
    assert.deepEqual(replies().filter(m=>m.status==="element").map(m=>m.hoverId),[2]);
    assert.deepEqual(requests,["preparePress"]);
    assert.deepEqual(selections,[]);
});

for (const scenario of ["skipped","rejected","incomplete","truncated"]) {
    test("an unusable hover read ends the checking indicator without touching the device: "+scenario,async t=>{
        const {hover,worker,replies,requests,selections}=setup(t,{paired:false});
        await hover();
        assert.deepEqual(replies().map(m=>m.status),["preparing"]);
        if (scenario==="skipped") worker.pending.withoutTree();
        else if (scenario==="rejected") worker.pending.withoutTree(new Error("closed"));
        else worker.pending.deliver({...tree(),quality:{complete:scenario!=="incomplete",truncated:scenario==="truncated"}});
        await new Promise(setImmediate);
        assert.deepEqual(replies().map(m=>m.status),["preparing","unknown"]);
        assert.deepEqual(requests,["preparePress"]);
        assert.deepEqual(selections,[]);
    });
}

test("moving between identified targets still verifies the last point with one read",async t=>{
    const nodes=[button("open"),button("close",{left:55,top:10,right:90,bottom:40})];
    const {hover,live,bench,tap,worker,requests,replies}=setup(t,{nodes});
    await hover();
    await hover({point:{x:72,y:25},hoverId:2});
    assert.deepEqual(replies().at(-1).bounds,nodes[1].bounds);
    tap.input.x=72;
    await live.receive({type:"prepareTap",...tap});
    bench.sendLiveGesture=async(...args)=>{
        const pipeline=args.at(-1);
        assert.equal(pipeline.fromHover,true);
        const guarded=pipeline.claim(worker,()=>undefined);
        assert.ok(guarded);
        worker.pending.deliver(tree(nodes));
        await guarded;
    };
    await live.receive({type:"gesture",...tap});
    assert.deepEqual(requests,["preparePress"]);
});

test("a hover read completed before the click cannot supply old refs to the tap",async t=>{
    const {hover,live,bench,tap,worker,requests,selections}=setup(t);
    await hover();
    assert.equal(worker.pending.deliver(tree(undefined,"old")),undefined);
    await live.receive({type:"prepareTap",...tap});
    assert.deepEqual(requests,["preparePress","preparePress"]);
    bench.sendLiveGesture=async(...args)=>{
        const pipeline=args.at(-1);
        assert.equal(pipeline.fromHover,false);
        const selection=pipeline.claim(worker,o=>({frameId:o.frameId}));
        worker.pending.deliver();
        await selection;
    };
    await live.receive({type:"gesture",...tap});
    assert.deepEqual(selections,[{frameId:"fresh"}]);
});

for (const change of ["device","image","stop","draft","mode"]) {
    test("a late hover result is discarded after a change of "+change,async t=>{
        const {hover,feed,live,state,bench,replies,worker,selections}=setup(t,{paired:false});
        await hover();
        const count=replies().length;
        if (change==="device") state.device="other";
        if (change==="image") feed.imageId++;
        if (change==="stop") await live.stop();
        if (change==="draft") state.draft={...state.draft};
        if (change==="mode") bench.recordingControls=false;
        live.sync();
        assert.equal(worker.pending.deliver(),undefined);
        assert.equal(replies().length,count);
        assert.deepEqual(selections,[]);
    });
}

for (const scenario of ["match","different point","different image","different gesture","expired"]) {
    test("a provisional hover read is claimable by exactly one matching tap: "+scenario,async t=>{
        let now=100;
        t.mock.method(performance,"now",()=>now);
        const {hover,live,bench,feed,tap,worker,requests,selections}=setup(t);
        await hover();
        if (scenario==="different point") tap.input.x++;
        if (scenario==="different image") tap.imageId=++feed.imageId;
        if (scenario==="expired") now+=2000;
        await live.receive({type:"prepareTap",...tap});
        if (scenario==="different gesture") tap.gestureId++;
        let gestures=0, acknowledgements=0;
        bench.sendLiveGesture=async(...args)=>{
            gestures++;
            const pipeline=args.at(-1);
            const selection=pipeline.claim?.(worker,o=>({frameId:o.frameId}),()=>{ acknowledgements++; });
            if (scenario==="match") {
                assert.ok(selection);
                assert.equal(pipeline.fromHover,true);
                assert.equal(pipeline.claim(worker,()=>assert.fail("second claim")),undefined);
            } else assert.equal(selection,undefined);
            worker.pending.deliver();
            await selection;
        };
        await live.receive({type:"gesture",...tap});
        assert.equal(gestures,1);
        assert.equal(acknowledgements,scenario==="match"?1:0);
        assert.deepEqual(requests,["preparePress"]);
        assert.deepEqual(selections,scenario==="match"?[{frameId:"fresh"}]:[]);
    });
}

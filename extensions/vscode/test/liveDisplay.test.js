"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { createHash } = require("node:crypto");
const { LiveDevicePanel } = require("../src/liveDevicePanel");
const { jpegSize } = require("../src/liveDisplay");

// A SOF header following an APP marker, with a 1128 x 2444 frame.
const jpeg = Buffer.from("ffd8ffe000040001ffc0000b08098c046801011100ffd9", "hex");

test("a recorded tap waits for a post-action capture, even on an identical screen",async t=>{
    const messages=[], calls=[];
    const bench={state:{device:"phone",devices:["phone"],aiResults:{},recording:true,draft:{steps:[]}},
        text:{recordingScreenChanged:"preview changed"},recordingControls:true,errorMessage:e=>e.message,
        async sendLiveGesture(){bench.state.draft.steps.push({command:"press"});}};
    const live=new LiveDevicePanel(bench,{visible:true,webview:{postMessage:m=>messages.push(m)}});
    t.after(()=>live.stop());
    let release;
    const frame={data:jpeg,mime:"image/jpeg",...jpegSize(jpeg)};
    const display={async drain(){calls.push("drain");},async close(){},async nextFrame(opts){
        calls.push(opts);
        if (!opts.discardBuffered) return new Promise(resolve=>{release=resolve;});
        return frame;
    }};
    live.ready=true;
    live.sync();
    live.feed.opening=Promise.resolve(display);
    const epoch=live.epoch;
    await live.receive({type:"nextFrame",epoch});
    const {geometry,imageId}=messages.at(-1);
    calls.length=0;
    const previous=live.receive({type:"nextFrame",epoch,drawnImage:imageId});
    await new Promise(setImmediate);
    const action={type:"gesture",gestureId:10,epoch,geometry,imageId,input:{kind:"click",x:5,y:5}};
    await live.receive(action);
    assert.equal(messages.at(-1).gestureId,10);
    assert.equal(messages.at(-1).waitForImage,imageId+1);
    release({...frame,data:Buffer.from("obsolete")});
    await previous;
    assert.deepEqual(calls.slice(1),["drain",{discardBuffered:true,single:true}]);
    const fresh=messages.at(-1);
    assert.equal(fresh.imageId,imageId+1);
    assert.equal(fresh.sameScreen,true);
    assert.deepEqual(Buffer.from(fresh.data),jpeg);
    assert.equal(messages.filter(m=>m.type==="frame").length,2);
    await live.receive({...action,gestureId:11});
    assert.equal(messages.at(-1).error,"preview changed");
    assert.equal(messages.at(-1).waitForImage,fresh.imageId+1);
    assert.equal(bench.state.draft.steps.length,1);
    await live.receive({type:"nextFrame",epoch,drawnImage:fresh.imageId});
    assert.equal(messages.at(-1).imageId,fresh.imageId+1);
    assert.deepEqual(calls.slice(-2),["drain",{discardBuffered:true,single:true}]);
});

test("frame coordinates come from JPEG dimensions and partial HDC replies are rejected", () => {
    assert.deepEqual(jpegSize(jpeg), { width: 1128, height: 2444 });
    assert.throws(() => jpegSize(jpeg.subarray(0, -1)), { code: "LIVE_CAPTURE_FAILED" });
    assert.throws(() => jpegSize(Buffer.from("[Fail] Device disconnected")), { code: "LIVE_CAPTURE_FAILED" });
});

function mockDisplay(t) {
    const calls = [];
    const original = childProcess.execFile;
    childProcess.execFile = (bin, args, _options, callback) => {
        calls.push({
            bin, args,
            complete: (image = jpeg) => callback(null, {stdout: image.toString("base64")}),
            reply: stdout => callback(null, {stdout}),
            fail: () => callback(new Error("Display service refused concurrent capture")),
        });
    };
    t.after(() => { childProcess.execFile = original; });
    const id = require.resolve("../src/liveDisplay");
    delete require.cache[id];
    t.after(() => { delete require.cache[id]; });
    const open = options => require(id).openLiveDisplay({ device: "selected-device", hdcPath: "selected-hdc", ...options });
    return { calls, open };
}

function mockClock(t) {
    let now = 1;
    t.mock.method(performance, "now", () => now);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    return milliseconds => {
        now += milliseconds;
        t.mock.timers.tick(milliseconds);
    };
}

test("one-off inspector frames do not prefetch or revive an older image",async t=>{
    const { calls, open }=mockDisplay(t);
    const advance=mockClock(t);
    const display=await open({prefetch:true});
    const first=display.nextFrame({single:true,discardBuffered:true});
    advance(650);
    assert.equal(calls.length,1);
    calls[0].complete();
    await first;
    const next=display.nextFrame({single:true,discardBuffered:true});
    advance(650);
    assert.equal(calls.length,2);
    assert.doesNotMatch(calls[1].args[3],/HA_SAME/);
    calls[1].complete();
    await next;
    await display.close();
});

test("closing the preview drains the only pending capture without starting another shell", async t => {
    const { calls, open } = mockDisplay(t);
    const display = await open();
    const first = display.nextFrame();
    assert.equal(first, display.nextFrame());
    const closing = display.close();
    await assert.rejects(display.nextFrame(), { code: "LIVE_CAPTURE_FAILED" });
    calls[0].complete();
    assert.deepEqual(await first, { data: jpeg, mime: "image/jpeg", width: 1128, height: 2444 });
    await closing;
    await display.close();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, "selected-hdc");
    assert.deepEqual(calls[0].args.slice(0, 3), ["-t", "selected-device", "shell"]);
});

test("staggered capture shows the newer frame and a late old frame cannot strand a reader when closing", async t => {
    const { calls, open } = mockDisplay(t);
    const advance = mockClock(t);
    const display = await open({prefetch: true});
    const first = display.nextFrame();
    assert.equal(first, display.nextFrame());
    advance(200);
    assert.equal(calls.length, 1);
    advance(100);
    assert.equal(calls.length, 2);
    assert.notEqual(calls[0].args[3], calls[1].args[3]);
    advance(100);
    assert.equal(calls.length, 2);
    const newer = Buffer.from(jpeg);
    newer.writeUInt16BE(900, 15);
    calls[1].complete(newer);
    assert.deepEqual((await first).data, newer);

    const next = display.nextFrame();
    assert.equal(calls.length, 2);
    const closing = display.close();
    const cancelled = assert.rejects(next, {code: "LIVE_CAPTURE_FAILED"});
    calls[0].complete();
    await cancelled;
    await closing;
    advance(500);
    await assert.rejects(display.nextFrame(), {code: "LIVE_CAPTURE_FAILED"});
    assert.equal(calls.length, 2);
});

test("an overlap rejected by the device leaves the successful frame available and returns to single reads", async t => {
    const { calls, open } = mockDisplay(t);
    const advance = mockClock(t);
    const display = await open({prefetch: true});
    const first = display.nextFrame();
    advance(300);
    assert.equal(calls.length, 2);
    calls[1].fail();
    calls[0].complete();
    await first;

    const following = display.nextFrame();
    advance(1000);
    assert.equal(calls.length, 3);
    calls[2].complete();
    await following;
    await display.close();
});

test("a resumed preview can skip a JPEG buffered before pausing", async t => {
    const { calls, open } = mockDisplay(t);
    const advance = mockClock(t);
    const display = await open({prefetch:true});
    const first = display.nextFrame();
    advance(300);
    calls[0].complete();
    await first;
    const buffered = Buffer.from(jpeg);
    buffered.writeUInt16BE(900, 15);
    calls[1].complete(buffered);
    await display.drain();

    const fresh = display.nextFrame({discardBuffered:true});
    assert.equal(calls.length,3);
    calls[2].complete();
    assert.deepEqual((await fresh).data,jpeg);
    await display.close();
});

test("timing follows the capture start even when the frame is prefetched or the same JPEG is reused",async t=>{
    const {calls,open}=mockDisplay(t);
    const advance=mockClock(t);
    const display=await open({prefetch:true});
    const first=display.nextFrame();
    advance(300);
    calls[0].complete();
    await first;
    calls[1].complete();
    await display.drain();
    assert.equal(display.deliveredStart,1);
    advance(150);
    const buffered=await display.nextFrame();
    assert.equal(display.deliveredStart,301);
    const last=display.nextFrame();
    calls[2].reply("HA_SAME\n");
    assert.equal(await last,buffered);
    assert.equal(display.deliveredStart,451);
    await display.close();
});

test("static screen checks capture a fresh JPEG, accept only a complete receipt and reset on resume", async t=>{
    const {calls,open}=mockDisplay(t);
    const display=await open();
    t.after(()=>display.close());
    const first=display.nextFrame();
    assert.doesNotMatch(calls[0].args[3],/sha256sum/);
    calls[0].complete();
    const image=await first;
    const same=display.nextFrame();
    const cmd=calls[1].args[3];
    assert.match(cmd,/snapshot_display.*&& .*sha256sum.*\|\| base64/);
    assert.ok(cmd.includes(createHash("sha256").update(jpeg).digest("hex")));
    calls[1].reply("HA_SAME\r\n");
    assert.equal(await same,image);
    const changed=display.nextFrame();
    const rotated=Buffer.from(jpeg);
    rotated.writeUInt16BE(700,15);
    calls[2].complete(rotated);
    assert.equal((await changed).width,700);
    const truncated=display.nextFrame();
    calls[3].reply("HA_SAME");
    await assert.rejects(truncated,{code:"LIVE_CAPTURE_FAILED"});
    const resumed=display.nextFrame({discardBuffered:true});
    assert.doesNotMatch(calls[4].args[3],/sha256sum/);
    calls[4].reply("HA_SAME\n");
    await assert.rejects(resumed,{code:"LIVE_CAPTURE_FAILED"});
});

test("overlapping short replies refer to the precise image compared at dispatch, including A-to-B-to-A", async t=>{
    const {calls,open}=mockDisplay(t);
    const advance=mockClock(t);
    const display=await open({prefetch:true});
    t.after(()=>display.close());
    const first=display.nextFrame();
    calls[0].complete();
    const a=await first;
    const b=Buffer.from(jpeg);
    b.writeUInt16BE(700,15);
    const next=display.nextFrame();
    advance(300);
    calls[1].complete(b);
    assert.deepEqual((await next).data,b);
    const restored=display.nextFrame();
    calls[2].reply("HA_SAME\n");
    assert.equal(await restored,a);
    const third=display.nextFrame();
    advance(300);
    calls[4].complete(b);
    assert.deepEqual((await third).data,b);
    calls[3].reply("HA_SAME\n");
    await display.drain();
    const last=display.nextFrame();
    assert.ok(calls[5].args[3].includes(createHash("sha256").update(b).digest("hex")));
    calls[5].reply("HA_SAME\n");
    assert.deepEqual((await last).data,b);
});

test("the host skips pixels only after this canvas acknowledges the same image in the current epoch", async t=>{
    const messages=[];
    const workbench={state:{device:"mock",devices:["mock"],aiResults:{}},errorMessage:e=>e.message};
    const panel=new LiveDevicePanel(workbench,{visible:true,webview:{postMessage:m=>messages.push(m)}});
    t.after(()=>panel.stop());
    let data=jpeg;
    const display={nextFrame:async()=>({data,mime:"image/jpeg",...jpegSize(data)}), drain:async()=>{}, close:async()=>{}};
    panel.ready=true;
    panel.sync();
    panel.feed.opening=Promise.resolve(display);
    const read=async drawnImage=>{
        await panel.receive({type:"nextFrame",epoch:panel.epoch,drawnImage});
        const reply=messages.at(-1);
        assert.equal(reply.type,"frame");
        return reply;
    };
    const first=await read();
    const revision=panel.screenRevision;
    assert.ok(first.data && first.imageId);
    const same=await read(first.imageId);
    assert.equal(same.unchanged,true);
    assert.equal(same.data,undefined);
    assert.equal(panel.screenRevision,revision);
    const full=await read();
    assert.ok(full.data);
    const missed=await read(first.imageId);
    assert.ok(missed.data);
    data=Buffer.from(jpeg);
    data[6]=15;
    const changed=await read(missed.imageId);
    assert.ok(changed.data);
    assert.equal(changed.geometry,first.geometry);
    assert.notEqual(panel.screenRevision,revision);
    workbench.state.tool="inspect";
    workbench.state.elements={picking:true};
    panel.sync();
    workbench.state.elements.picking=false;
    panel.sync();
    const fresh=await read(changed.imageId);
    assert.notEqual(fresh.epoch,first.epoch);
    assert.ok(fresh.data);
    workbench.state.deviceDisconnected=true;
    panel.sync();
    workbench.state.deviceDisconnected=false;
    panel.sync();
    panel.feed.opening=Promise.resolve(display);
    assert.ok((await read(fresh.imageId)).data);
});

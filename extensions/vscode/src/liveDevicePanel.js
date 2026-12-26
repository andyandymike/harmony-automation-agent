"use strict";

const { openLiveDisplay } = require("./liveDisplay");
const { preparePress, PressFrames } = require("./recordingPipeline");
const { RecordingInspector } = require("./recordingInspector");
const { setRecordingPaused } = require("./recordingPause");
const { controlTarget } = require("./controlRecording");
const { pageView } = require("./model");
const { validateGesture } = require("./deviceRecorder");
const { projectHdc } = require("./projectRuntime");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { confirmOutcome, frozenFrame } = require("./recordingJournal");

// A full-screen app can have its own toolbar at exactly the same height.
// Only an identified, narrow system window can be excluded from comparison.
function systemBarBottom(page,feed) {
    return page.nodes?.find(n=>n.type==="WindowScene" && n.visible && n.bundle==="com.ohos.sceneboard" &&
        n.bounds?.left===0 && n.bounds.top===0 && n.bounds.right===feed.width &&
        Number.isInteger(n.bounds.bottom) && n.bounds.bottom>0 && n.bounds.bottom<=feed.height/10)?.bounds.bottom;
}

function validBox(box,feed,top) {
    return box && [box.left,box.top,box.right,box.bottom].every(Number.isSafeInteger) &&
        box.left>=0 && box.top>=top && box.right<=feed.width && box.bottom<=feed.height &&
        box.left<box.right && box.top<box.bottom;
}

// Never follow a moving patch across the page. Bound both the union and
// the number of comparisons so that continuous animation stops readbacks.
const maxLocalChanges=8;
function mergeChange(previous,box,feed) {
    if (!validBox(box,feed,previous.bar)) return;
    const old=previous.change || box;
    const left=Math.min(old.left,box.left), top=Math.min(old.top,box.top);
    const right=Math.max(old.right,box.right), bottom=Math.max(old.bottom,box.bottom);
    const side=Math.min(128,Math.min(feed.width,feed.height)/8);
    const count=(previous.change?.count || 0)+1;
    if (count<=maxLocalChanges && right-left<=side && bottom-top<=side &&
        (right-left)*(bottom-top)<=feed.width*feed.height/200)
        return {left,top,right,bottom,count};
}

function clearOfChange(pick,point,controls,feed) {
    const {node,owner}=pick, {change,bar}=controls;
    if (!node?.bundle || owner?.bundle!==node.bundle || !owner.pressable ||
        node.attributes?.hostWindowId==null || node.attributes.hostWindowId!==owner.attributes?.hostWindowId)
        return false;
    const clear=n=>{
        const b=n.bounds;
        return n.visible===true && validBox(b,feed,bar) &&
            (b.bottom<change.top || b.top>change.bottom || b.right<change.left || b.left>change.right);
    };
    return clear(node) && clear(owner) && point.x>=owner.bounds.left && point.x<owner.bounds.right &&
        point.y>=owner.bounds.top && point.y<owner.bounds.bottom;
}

class LiveDevicePanel {
    constructor(workbench, panel) {
        this.workbench = workbench;
        this.panel = panel;
        this.epoch = 0;
        this.screenRevision = Symbol();
        this.sessions = new Map();
        this.retiredSessions = [];
        this.inspectorHints = new RecordingInspector();
    }

    focus() {
        this.focusPreview = true;
        this.sync();
    }

    snapshot() {
        const feed=this.feed;
        if (!feed || !this.latestScreen || !this.reviewRecording ||
            this.workbench.config?.get("recordingSnapshots",true)===false) return;
        return {data:this.latestScreen,width:feed.width,height:feed.height,mime:feed.mime};
    }

    pairControls(page, revision) {
        const feed=this.feed;
        if (feed?.geometry && page?.frameId && page.complete && !page.truncated && revision===this.screenRevision) {
            feed.previousControls=undefined;
            feed.controls={revision,epoch:feed.epoch,frameId:page.frameId,bar:systemBarBottom(page,feed),pairedAt:performance.now()};
        }
    }

    pairedControls(page,revision,point) {
        const feed=this.feed;
        const key=feed?.controls?.revision===revision ? feed?.controls : feed?.previousControls;
        if (key && key.revision===revision && key.epoch===feed.epoch && key.frameId===page?.frameId &&
            (!key.bodyOnly || point?.y>=key.bar))
            return page;
    }

    // Check again at dispatch, including changes acknowledged during lookup.
    // This can only veto a stale tap, never authorize it without a fresh pick.
    localTargetGuard(revision,point) {
        const feed=this.feed;
        const key=feed?.controls?.revision===revision ? feed?.controls : feed?.previousControls;
        if (!key?.bar || key.revision!==revision) return;
        const chain=key.chain ??= {};
        return (page,requireProof=false)=>{
            if (!chain.local && !requireProof) return true;
            const current=feed.controls;
            if (feed!==this.feed || current?.chain!==chain || current.epoch!==feed.epoch ||
                current.revision!==this.screenRevision || current.frameId!==page?.frameId) return false;
            // An early tap must have an unbroken chain of pixel comparisons
            // from the paired image. A clock tick alone cannot move the target.
            if (requireProof && (!current.bodyOnly || point.y<current.bar)) return false;
            if (!chain.local) return true;
            if (!current.change) return false;
            const pick=this.cachedPressTarget(page,point) ?? controlTarget(page,"press",point);
            return clearOfChange(pick,point,current,feed);
        };
    }

    refreshAfterInput({page,origin,fromList=false,receipt}) {
        const feed=this.feed;
        if (!feed?.geometry || !this.panel.visible || this.picking || this.stopped) return;
        // The stream runs throughout readback. A stable new image already
        // sent to this canvas can serve as the barrier for this gesture.
        if (receipt?.ready(feed) && (feed.imageId>receipt.firstImage || feed.nextTap?.imageId===feed.imageId) &&
            page?.complete && !page.truncated &&
            page===this.workbench.state.page && !feed.refresh) {
            feed.minimumImage=feed.imageId;
            this.pairControls(page,this.screenRevision);
            return feed.minimumImage;
        }
        feed.minimumImage=feed.imageId+1;
        feed.controlImage=fromList ? feed.minimumImage : undefined;
        feed.controls=feed.previousControls=undefined;
        feed.refresh={page,origin,receipt:page?.complete && !page.truncated ? receipt : undefined};
        return feed.minimumImage;
    }

    // Phone touches arrive after the event. Only pair a native target with
    // an image which stayed unchanged across the tree read and later refreshes.
    phoneImageKey(beforeRead) {
        if (beforeRead===this.screenRevision && this.feed?.samples && this.snapshot())
            return {revision:beforeRead,samples:this.feed.samples};
    }

    phoneImage(key) {
        // Two display captures may already be in flight at the end of a read.
        if (key && key.revision===this.screenRevision && this.feed?.samples>=key.samples+3)
            return this.snapshot();
    }

    askLocation(prompt) {
        if (this.stopped || !this.panel.visible || this.decision) return;
        return new Promise(resolve=>{
            this.decision={prompt:{...prompt,id:randomUUID()},resolve};
            this.sync();
        });
    }

    cancelDecision(answer) {
        const pending=this.decision;
        this.decision=undefined;
        pending?.resolve(answer);
    }

    openDisplay(feed) {
        const closing=this.closing;
        return feed.opening ??= (async()=>{
            await closing;
            if (this.feed===feed) return openLiveDisplay({
                device:feed.device,hdcPath:projectHdc(this.workbench),prefetch:true,
            });
        })();
    }

    // One read can overlap loading the editor. Only a visible, validated
    // single-device connection may start this, never extension activation.
    prime(device) {
        const bench=this.workbench;
        if (this.stopped || !this.panel.visible || this.feed || bench.state.device!==device ||
            bench.state.deviceDisconnected || bench.state.draft || !bench.projectRuntime.tools ||
            !path.isAbsolute(projectHdc(bench)||"")) return;
        this.retire();
        const feed=this.feed={device,epoch:this.epoch,geometry:0};
        feed.first=this.openDisplay(feed).then(async display=>{
            if (!display || this.feed!==feed || !this.panel.visible) return;
            const image=await display.nextFrame({discardBuffered:true,single:true});
            return {image,time:Date.now()};
        }).catch(()=>undefined);
    }

    // Take a new image after the hierarchy read. An early preview may show
    // the previous page and must never become the element picker image.
    async inspectorImage(device) {
        const feed=this.feed;
        if (!feed?.opening || feed.previewEpoch!==feed.epoch || !this.panel.visible || feed.device!==device || this.error) return;
        const epoch=feed.epoch;
        const current=()=>this.feed===feed && this.panel.visible && feed.epoch===epoch &&
            this.workbench.connectionPhase==="snapshot" && !this.workbench.state.deviceDisconnected;
        return this.withDeviceOperation(async()=>{
            if (!current()) return;
            const display=await feed.opening;
            if (!current() || !display) return;
            const frame=await display.nextFrame({discardBuffered:true,single:true});
            if (!current() || frame.mime!=="image/jpeg" || !frame.data?.length ||
                (feed.geometry && (feed.width!==frame.width || feed.height!==frame.height))) return;
            if (!this.latestScreen?.equals(frame.data)) {
                this.latestScreen=frame.data;
                this.screenRevision=Symbol();
                feed.changedAt=(feed.imageId||0)+1;
            }
            return frame;
        });
    }

    stopRetry() {
        clearTimeout(this.retryTimer);
        this.retryTimer=this.retryAt=undefined;
    }

    retryDisplay(device) {
        this.stopRetry();
        const wait=[1000,2500,5000][this.retryCount||0];
        if (!wait) return;
        this.retryCount=(this.retryCount||0)+1;
        this.retryAt=Date.now()+wait;
        this.retryTimer=setTimeout(()=>{
            this.retryTimer=this.retryAt=undefined;
            const b=this.workbench,s=b.state;
            if (this.stopped || !this.panel.visible) return;
            if (!this.error || s.device!==device || !s.devices.includes(device) ||
                s.deviceDisconnected || s.draft || s.busy || s.deviceLookupError || b.networks.activeCapture) {
                b.publish();
                return;
            }
            this.error=undefined;
            b.publish();
            void b.ensureInspector();
        },wait);
        this.retryTimer.unref?.();
        this.workbench.publish();
    }

    sync() {
        if (!this.ready || this.stopped) return;
        const { state, text, language } = this.workbench;
        if (this.device !== state.device) {
            this.stopRetry();
            this.retryCount=0;
            this.device = state.device;
            this.error = undefined;
        }
        const connected = state.devices.includes(this.device);
        const paused = Boolean(state.recording && (state.draft?.paused || state.draft?.pausePhase));
        const pauseChanged = Boolean(this.paused) !== paused;
        if (this.feed && (!this.workbench.recordingControls || !state.recording ||
            this.feed.warm?.draft && state.draft!==this.feed.warm.draft)) {
            this.inspectorHints.cancel();
            this.feed.warm=this.feed.hover=this.feed.lookup=this.feed.nextTap=undefined;
        }
        const available = connected && !state.deviceDisconnected;
        const caseTargets = state.caseReview?.stepTargets;
        const caseExploration = state.tool==="exploration" && state.caseComposition?.mode==="explore";
        const casePicking = available && state.tool==="recordings" && caseTargets?.picture?.device===this.device;
        const review=state.tool==="recordings" && state.draft?.review;
        const connectionPhase=this.workbench.connectionPhase;
        const loading=connectionPhase==="controls" || connectionPhase==="snapshot";
        const picking = Boolean(review || casePicking || (!loading && available && state.tool==="inspect" && state.elements?.picking===true));
        if (this.decision && (!this.panel.visible || !available || this.error || picking || !state.recording))
            this.cancelDecision();
        const wanted = this.panel.visible && !this.error && available ? this.device : undefined;
        if (this.feed?.device !== wanted) {
            this.retire();
            if (wanted) this.feed = { device: wanted, epoch: this.epoch, geometry: 0 };
        } else if (this.feed && (pauseChanged || Boolean(this.picking) !== picking || (this.loading && !loading))) {
            this.inspectorHints.cancel();
            // Keep the reader, but invalidate gestures and frames from the previous mode.
            const controls = this.feed.controls;
            this.feed.epoch = ++this.epoch;
            this.feed.geometry = 0;
            this.feed.first = undefined;
            this.feed.refresh = this.feed.minimumImage = this.feed.controlImage = undefined;
            this.feed.receipt = this.feed.lookup = this.feed.warm = this.feed.hover = this.feed.nextTap = undefined;
            this.feed.controls = this.feed.previousControls = undefined;
            // Resume has already read a new tree. Retain its pairing only
            // while the preview remained unchanged across that fresh read.
            const page=this.workbench.capture?.page || state.page;
            if (pauseChanged && !paused && state.recording && controls?.revision===this.screenRevision &&
                controls.frameId===page?.frameId) this.feed.controls={...controls,epoch:this.epoch};
            this.requestedFrame = undefined;
        }
        this.picking = picking;
        this.paused = paused;
        this.loading = loading;
        void this.panel.webview.postMessage({
            type: "state", epoch: this.epoch, streaming: Boolean(this.feed && !picking), connectionPhase,
            disconnected: Boolean(state.deviceDisconnected), error: this.error,
            discovering: state.discoveringDevices, lookupError: state.deviceLookupError,
            runtimeError: state.runtimeError || this.workbench.projectRuntime?.current?.error,
            captureActive: Boolean(this.workbench.networks?.activeCapture),
            device: this.device, devices: state.devices, connected, picking, casePicking, tool: state.tool, busy: Boolean(state.busy),
            caseEditing: Boolean(state.caseReview), caseExploration, focusPreview: Boolean(this.focusPreview),
            recording: Boolean(state.recording), draftLocation: state.draft?.location, draftFormat: state.draft?.stepFormat,
            paused:Boolean(state.draft?.paused),pausePhase:state.draft?.pausePhase,
            pauseWarning:paused && Boolean(state.draft?.phoneWarning),
            controlImage:state.recording ? this.feed?.controlImage : undefined,
            recordSource:this.workbench.recordingSource?.value || "auto",
            autoCoordinates: Boolean(state.recording && state.draft?.autoCoordinates),
            decision:this.decision?.prompt, uncertain:state.draft?.uncertain,
            review:review ? {id:review.id,revision:state.draft.stepRevision||0,point:review.point,
                hasImage:review.hasImage,selected:review.choices.find(c=>c.id===review.selected)?.bounds} : undefined,
            phonePending:state.recording && !paused && state.draft?.location==="phone" &&
                !state.draft.autoCoordinates && state.draft.steps.some(s=>s.capture==="pending"),
            phoneRecordingUnavailable: Boolean(state.draft?.phoneUnavailable),
            phoneStatus:state.draft?.phoneStatus,
            steps: state.draft?.steps.length, language, text,
            aiProvider: this.workbench.aiProvider, copilotModel: this.workbench.copilotModel, activeCopilotModel:this.workbench.activeCopilotModel,
            organizingCase: Boolean(state.caseReview?.organization?.working),
            task: this.workbench.phoneTaskFor?.(state.device) ??
                (state.aiResults.phone?.key === state.device ? state.aiResults.phone : undefined),
            focusTask: Boolean(this.focusTask),
        });
        if (this.sentReview!==review?.id) {
            this.sentReview=review?.id;
            const photo=review && frozenFrame(state.draft);
            if (photo) void this.panel.webview.postMessage({type:"recordedFrame",id:review.id,
                width:photo.width,height:photo.height,mime:photo.mime,
                data:photo.data.buffer.slice(photo.data.byteOffset,photo.data.byteOffset+photo.data.byteLength)});
        }
        this.focusTask = this.focusPreview = false;
    }

    retire() {
        this.stopRetry();
        this.inspectorHints.cancel();
        this.cancelDecision();
        const feed = this.feed;
        this.feed = undefined;
        this.requestedFrame = undefined;
        this.latestScreen = undefined;
        this.screenRevision = Symbol();
        this.epoch++;
        if (feed?.opening) {
            const close = feed.opening.then(display => display?.close(), () => {});
            this.closing = Promise.all([feed.reading, close]).catch(error => {
                console.warn("Harmony Agent display cleanup", error);
            });
        }
    }

    runtimeChanged() {
        this.retiredSessions.push(...this.sessions.values());
        this.sessions.clear();
        this.retire();
        this.error = undefined;
    }

    async receive(message) {
        if (this.stopped) return;
        const bench = this.workbench;
        switch (message.type) {
            case "hoverTarget":
                this.hoverTarget(message);
                break;
            case "setRecordSource":
                if (!bench.state.recording && !bench.state.draft && !bench.state.busy && bench.recordingSource) {
                    await bench.recordingSource.select(message.source);
                    this.sync();
                }
                break;
            case "recordDecision":
                if (this.decision && this.decision.prompt.id===message.id) {
                    this.cancelDecision(["remember","once"].includes(message.answer) ? message.answer : undefined);
                    this.sync();
                }
                break;
            case "recordOutcome": {
                const draft=bench.state.draft;
                if (!bench.state.busy && confirmOutcome(draft,message.id,message.happened)) {
                    bench.state.page=bench.state.liveImage=undefined;
                    bench.state.error="";
                    bench.lastScreenStepAt=undefined;
                    if (!bench.state.recording && !draft.steps.length) {
                        bench.state.draft=undefined;
                        bench.state.mode="recordings";
                    }
                    bench.publish();
                }
                break;
            }
            case "keepPhonePositions": {
                const draft=bench.state.draft;
                if (bench.state.recording && !this.paused && draft?.location==="phone" && draft.deferred &&
                    !bench.state.busy && message.epoch===this.epoch && message.count===draft.steps.length &&
                    draft.steps.some(s=>s.capture==="pending")) {
                    for (const step of draft.steps) if (step.capture==="pending") step.capture="position";
                    draft.logVersion=(draft.logVersion||0)+1;
                    draft.autoCoordinates=true;
                    bench.publish();
                }
                break;
            }
            case "refresh":
                await bench.listDevices();
                break;
            case "device":
                await this.select(() => bench.selectDevice(message.device));
                break;
            case "workbench":
                bench.open();
                break;
            case "phoneTask":
                if (message.device && message.device !== bench.state.device) return;
                await bench.runAI("phone", message.readOnly ? bench.text.readPageGoal : message.goal, Boolean(message.readOnly));
                break;
            case "cancelAI":
                if (bench.aiJob?.kind === "phone") bench.cancelAI();
                break;
            case "aiProvider":
                await bench.setAIProvider(message.provider);
                break;
            case "reviewTask":
                if (message.device && message.device !== bench.state.device) return;
                bench.reviewAITask(message.id);
                break;
            case "pauseRecord": case "resumeRecord":
                if (message.epoch!==undefined && message.epoch!==this.epoch) return;
                await bench.perform(()=>setRecordingPaused(bench,message.type==="pauseRecord"),
                    {runtime:false,operation:message.type});
                break;
            case "stopRecord":
                if (bench.capture) {
                    await bench.finishPhoneDraft();
                    break;
                }
                await bench.perform(async () => {
                    if (!bench.state.recording) return;
                    bench.state.tool = "recordings";
                    await bench.stopRecording();
                },{operation:"stopRecord"});
                break;
            case "disconnect": case "reconnect":
                await this.changeConnection(message);
                break;
            case "nextFrame": {
                const feed=this.feed;
                if (!feed || feed.epoch!==message.epoch) break;
                // Extend only the comparison candidate. A stale tap still has
                // to resolve to the same element on a fresh control tree.
                const prev=feed.previousControls;
                if (prev?.bar && !feed.controls && (prev.change?.count ?? 0)<maxLocalChanges &&
                    prev.epoch===feed.epoch && message.drawnImage===feed.imageId &&
                    feed.imageId===prev.imageId+1 && !feed.refresh && this.workbench.recordingControls) {
                    const chain=prev.chain ??= {};
                    const same=message.sameBodyAs===prev.imageId && message.bodyChange===undefined;
                    const local=message.bodyChange?.imageId===prev.imageId && message.sameBodyAs===undefined;
                    if (local) chain.local=true;
                    const change=same ? prev.change : local && mergeChange(prev,message.bodyChange.bounds,feed);
                    if (same || change) feed.controls={epoch:feed.epoch,revision:this.screenRevision,frameId:prev.frameId,
                        bar:prev.bar,bodyOnly:true,chain,change};
                }
                await this.frame(feed, message.drawnImage);
                break;
            }
            case "decodeError":
                if (this.feed && this.feed.epoch === message.epoch) {
                    this.error = bench.text.liveDecode;
                    this.sync();
                }
                break;
            case "gesture":
                await this.gesture(message);
                break;
            case "prepareTap":
                this.prepareTap(message);
                break;
        }
    }

    async changeConnection({type, epoch}) {
        const bench = this.workbench, device = this.device;
        const {state} = bench;
        if (epoch !== this.epoch || device !== state.device || !state.devices.includes(device) || state.busy) return;
        if (type === "disconnect") {
            if (!state.deviceDisconnected && !state.recording)
                await bench.perform(() => bench.disconnectDevice(device,this),{operation:type});
        } else if (state.deviceDisconnected) {
            await bench.perform(() => bench.reconnectDevice(device,this),{operation:type});
        } else if (this.error) {
            this.error = undefined;
            this.sync();
        }
    }

    async detachDeviceSession(device) {
        const session = this.sessions.get(device);
        if (!session) return;
        await session.agent.call("detach",{session:session.id});
        this.sessions.delete(device);
    }

    async select(action) {
        const error = await this.workbench.perform(action,{operation:"reconnect"});
        if (error) {
            this.error = error;
            this.sync();
        }
    }

    async withDeviceOperation(action) {
        // Keep the canvas and its geometry, while waiting for every active capture on this feed.
        this.holdFrames = true;
        const feed = this.feed;
        try {
            await Promise.all([feed?.reading, this.closing]);
            if (feed?.opening) {
                const display = await feed.opening.catch(() => undefined);
                await display?.drain();
            }
            return await action();
        } finally {
            this.holdFrames = false;
            this.flushFrameRequest();
        }
    }

    flushFrameRequest() {
        const feed = this.requestedFrame;
        if (!feed || feed.reading || this.holdFrames) return;
        this.requestedFrame = undefined;
        void this.frame(feed);
    }

    frame(feed, drawnImage) {
        if (this.feed !== feed || this.picking) return;
        if (feed.controlImage && drawnImage>=feed.controlImage) feed.controlImage=undefined;
        if (this.loading && feed.geometry) return;
        if (this.holdFrames || (feed.reading && feed.readingEpoch !== feed.epoch)) {
            this.requestedFrame = feed;
        } else if (!feed.reading) {
            feed.readingEpoch = feed.epoch;
            if (this.loading) feed.previewEpoch=feed.epoch;
            feed.reading = this.readFrame(feed, feed.epoch, drawnImage).finally(() => {
                feed.reading = undefined;
                this.flushFrameRequest();
            });
        }
        return feed.reading;
    }

    async readFrame(feed, epoch, drawnImage) {
        const current = () => this.feed === feed && feed.epoch === epoch && !this.picking;
        try {
            const display = await this.openDisplay(feed);
            if (!current()) return;
            const fresh = !feed.geometry;
            const first=feed.first;
            feed.first=undefined;
            const early=first && await first;
            if (fresh) await display.drain();
            if (!current()) return;
            let image;
            // A queued sample may already confirm the first post-tap image.
            if (!feed.refresh || feed.refresh.receipt?.last) image = fresh && early && Date.now()-early.time<1000 ? early.image :
                await display.nextFrame({discardBuffered:fresh,single:this.loading});
            if (!current()) return;
            const receipt=feed.receipt;
            if (image && receipt) receipt.sample(feed,image,display.deliveredStart,this.latestScreen?.equals(image.data));
            // An in-flight capture can finish after the action, even when it
            // started before it. Satisfy the same canvas request with a new
            // capture, never with the pending result or a prefetched image.
            let refresh;
            if (image && receipt && feed.refresh?.receipt===receipt && receipt.ready(feed)) {
                refresh=feed.refresh;
                feed.refresh=undefined;
            }
            while (feed.refresh) {
                await display.drain();
                if (!current()) return;
                refresh=feed.refresh;
                image=await display.nextFrame({discardBuffered:true,single:true});
                if (!current()) return;
                if (refresh===feed.refresh) feed.refresh=undefined;
            }
            if (refresh) feed.receipt=undefined;
            const {data,mime,width,height}=image;
            // Fresh frames are still required for touch. Compare their content so
            // an unchanged live screen can keep its paired inspector snapshot.
            const identical = this.latestScreen?.equals(data);
            this.retryCount=0;
            feed.samples=(feed.samples||0)+1;
            if (!identical) {
                feed.nextTap=undefined;
                // The webview waits briefly to distinguish a double tap.
                // Keep only the immediately preceding paired image eligible
                // for independent element validation during that interval.
                feed.previousControls=feed.controls?.revision===this.screenRevision ?
                    {...feed.controls,imageId:feed.imageId,replacedAt:performance.now()} : undefined;
                feed.controls=undefined;
                this.latestScreen = data;
                this.screenRevision = Symbol();
                feed.changedAt=(feed.imageId||0)+1;
            }
            if (!feed.geometry || feed.width !== width || feed.height !== height) {
                feed.previousControls=undefined;
                feed.geometry++;
                feed.width = width;
                feed.height = height;
            } else if (!refresh && identical && feed.imageId && feed.imageId === drawnImage) {
                // Only an acknowledgement from the canvas in this epoch
                // permits an empty response. Missing acknowledgements resync.
                void this.panel.webview.postMessage({type:"frame", epoch, geometry:feed.geometry,
                    imageId:feed.imageId, unchanged:true,...this.nextTapSignals(feed,receipt,data)});
                return;
            }
            feed.imageId = (feed.imageId || 0) + 1;
            feed.mime=mime;
            if (refresh?.page && refresh.page===this.workbench.state.page)
                this.pairControls(refresh.page,this.screenRevision);
            const previous=feed.previousControls;
            void this.panel.webview.postMessage({ type: "frame", epoch, geometry: feed.geometry, imageId:feed.imageId,
                ...this.nextTapSignals(feed,receipt,data,refresh,identical && drawnImage===feed.imageId-1),
                ...(!refresh && previous?.bar && previous.imageId===feed.imageId-1 &&
                    (previous.change?.count ?? 0)<maxLocalChanges && this.workbench.recordingControls &&
                    {compareBody:{imageId:previous.imageId,top:previous.bar}}),
                ...(refresh?.origin===this.screenRevision && {sameScreen:true}),
                width, height, mime, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) });
        } catch (error) {
            if (!current()) return;
            this.error = this.workbench.errorMessage(error);
            this.sync();
            this.workbench.checkLostPhone?.(feed.device);
        }
    }

    // On the first new frame the canvas can mark one intended tap. A
    // candidate has no authority to dispatch. Only two identical captures
    // started after acknowledgement can issue a host-side permission.
    nextTapSignals(feed,receipt,data,refresh,sameDrawn=false) {
        const next=receipt?.next;
        const {state,recordingControls}=this.workbench;
        if (!next || !receipt.last || receipt.epoch!==feed.epoch || receipt.geometry!==feed.geometry ||
            !recordingControls || state.draft!==next.draft || next.draft.location!=="preview" ||
            next.draft.uncertain || this.decision || next.before.equals(data)) return;
        // The result can arrive between the two matching samples. A forced
        // redraw increments imageId even if the bytes are identical. Carry
        // only that exact, already painted image through the redraw.
        if (refresh) {
            if (!sameDrawn || refresh.receipt!==receipt || !next.committed || !receipt.ready(feed) ||
                next.offered!==feed.imageId-1 || refresh.page!==state.page) return;
        } else {
            if (!this.input) return;
            if (!receipt.ready(feed)) {
                if (next.offered===feed.imageId) return;
                next.offered=feed.imageId;
                return {nextCandidate:next.id};
            }
        }
        receipt.next=undefined;
        feed.nextTap={draft:next.draft,base:next.base,parent:next.id,point:next.point,
            imageId:feed.imageId,expires:performance.now()+1400,confirmed:Boolean(refresh)};
        return {nextTap:next.id,...(refresh && {sameTapImage:next.offered})};
    }

    acceptsNextTap(last,message,draft) {
        const {feed,workbench}=this;
        const {input,afterGesture,imageId}=message;
        return last?.confirmed && last.parent===afterGesture && last.draft===draft &&
            Number.isSafeInteger(message.gestureId) && message.gestureId>last.parent &&
            draft.location==="preview" && !draft.uncertain && draft.steps.length===last.base+1 &&
            workbench.recordingControls && !workbench.state.busy && !this.decision && !feed.refresh &&
            last.imageId===imageId && feed.imageId===imageId && input.kind==="click" &&
            performance.now()<last.expires && this.pairedControls(workbench.state.page,this.screenRevision,input) &&
            Math.hypot(last.point.x-input.x,last.point.y-input.y)>Math.min(feed.width,feed.height)*.04;
    }

    // Reuse the paired page for immediate visual feedback. At most one
    // independent lookup per image can start from an actual mouse move.
    hoverTarget({epoch,geometry,imageId,point,hoverId,userMove}) {
        const feed=this.feed, bench=this.workbench;
        const {draft}=bench.state;
        if (!feed?.geometry || feed.epoch!==epoch || feed.geometry!==geometry || imageId!==feed.imageId ||
            bench.state.device!==feed.device || bench.state.deviceDisconnected ||
            feed.refresh || this.input || this.picking || this.decision || !this.panel.visible || bench.state.busy ||
            !bench.recordingControls || !["preview","auto"].includes(draft?.location) || draft.uncertain || !point ||
            !Number.isSafeInteger(hoverId) || hoverId<1 ||
            !Number.isInteger(point.x) || !Number.isInteger(point.y) || point.x<0 || point.y<0 ||
            point.x>=feed.width || point.y>=feed.height) return;
        const reply=(status,bounds,watch)=>void this.panel.webview.postMessage({
            type:"hoverResult",epoch,geometry,imageId,hoverId,status,...(bounds && {bounds}),...(watch && {watch:true}),
        });
        const show=(page,watch,pick=this.cachedPressTarget(page,point) ?? controlTarget(page,"press",point))=>{
            feed.hover={page,x:point.x,y:point.y,pick};
            const box=pick.owner?.bounds || pick.node?.bounds;
            if (pick.node && validBox(box,feed,0) && pick.node.visible!==false && pick.owner?.attributes?.enabled!==false) {
                reply("element",box,watch);
                return true;
            }
            reply(["recordingOverlap","recordingPickControl","recordingAmbiguous"].includes(pick.issue) ? "ambiguous" : "unknown");
        };
        const current=()=>this.feed===feed && this.panel.visible && feed.epoch===epoch && feed.geometry===geometry &&
            feed.imageId===imageId && bench.state.draft===draft && bench.recordingControls &&
            !bench.state.busy && !this.input && !this.decision && !draft.uncertain && feed.hoverId===hoverId &&
            !feed.refresh && !this.picking && !bench.state.deviceDisconnected && bench.state.device===feed.device;
        feed.hoverId=hoverId;
        const location=draft.location;
        const source=location==="auto" ? bench.capture?.page : bench.state.page;
        const page=this.pairedControls(source,this.screenRevision,point) ||
            (feed.warm?.imageId===imageId && feed.warm.page);
        // An unpaired preview can show a possible outline while UiTest reads
        // the page. For older paired images watch for a changed modal/target.
        // This channel cannot populate feed.hover, feed.warm, or any tap state.
        let hint,waiting=false,finished=false;
        const pick=page ? this.cachedPressTarget(page,point) ?? controlTarget(page,"press",point) : undefined;
        if (userMove===true && source && (!page ||
            (page===source && (feed.controls?.bodyOnly || performance.now()-feed.controls?.pairedAt>1000))) &&
            (!bench.recordingWorker || bench.recordingWorker.device===feed.device) &&
            bench.config?.get("recordingInspectorHints",true)===true) {
            try {
                const previous=pick?.owner?.bounds || pick?.node?.bounds;
                hint=this.inspectorHints.lookup({feed,page:source,point,previous,hdcPath:projectHdc(bench)});
            } catch { /* A missing optional reader cannot delay the normal worker. */ }
        }
        const known=page && show(page,Boolean(hint),pick);
        hint?.then(result=>{
            if (finished || !current() || location!==draft.location ||
                source!==(location==="auto" ? bench.capture?.page : bench.state.page) ||
                bench.config.get("recordingInspectorHints",true)!==true) return;
            if (result && (!page || (known && result.status==="changed"))) reply(result.status,result.bounds);
            else if (!page && !waiting) reply("unknown");
        });
        const finish=tree=>{
            finished=true;
            if (!current() || (page && !hint)) return;
            if (tree) show(tree);
            else if (!page) reply("unknown");
        };
        // The lookup reads the whole page. Follow a new highlighted target
        // on that same page only after another actual pointer move.
        if (userMove && known && feed.warm?.page===page && feed.warm.imageId===imageId)
            Object.assign(feed.warm,{x:point.x,y:point.y});
        const worker=bench.recordingWorker;
        if (!page) reply("preparing");
        // Native touch monitoring owns UiTest until automatic mode resolves.
        if (draft.location!=="preview" || !worker || worker.closed || worker.device!==feed.device ||
            feed.warm?.imageId===imageId || worker.pending || !userMove || (page && !known)) {
            if ((!page || hint) && feed.warm?.imageId===imageId && feed.warm.claim.available()) {
                waiting=true;
                feed.warm.show=finish;
            } else if (!page && !hint) reply("unknown");
            return;
        }
        waiting=true;
        const warm={draft,imageId,worker,at:performance.now(),x:point.x,y:point.y,page,show:finish};
        feed.warm=warm;
        warm.claim=preparePress(worker,observation=>{
            if (this.feed!==feed || feed.warm!==warm || feed.imageId!==imageId || bench.state.draft!==draft) return;
            const tree=observation && pageView(observation,{elements:true});
            if (tree?.complete && !tree.truncated) warm.page=tree;
            warm.show(tree?.complete && !tree.truncated ? tree : undefined);
            warm.show=undefined;
        });
    }

    cachedPressTarget(page,point) {
        const hover=this.feed?.hover;
        if (hover && hover.page===page && hover.x===point.x && hover.y===point.y) return hover.pick;
    }

    prepareTap(message) {
        const feed=this.feed, bench=this.workbench, {draft,busy}=bench.state;
        const worker=bench.recordingWorker;
        if (!worker || worker.closed || worker.device!==feed?.device || !feed?.geometry ||
            !this.panel.visible || this.input || this.picking || this.loading || busy || feed.refresh || this.decision ||
            !bench.recordingControls || draft?.location!=="preview" || draft.uncertain || !Number.isSafeInteger(message.gestureId) ||
            message.input?.kind!=="click" || message.epoch!==feed.epoch || message.geometry!==feed.geometry ||
            message.imageId!==feed.imageId || message.imageId<feed.minimumImage) return;
        try { validateGesture(message.input,feed); } catch { return; }
        const warm=feed.warm;
        const useWarm=warm && warm.imageId===message.imageId && warm.worker===worker && warm.draft===draft &&
            warm.x===message.input.x && warm.y===message.input.y && warm.page && warm.claim.available() &&
            performance.now()-warm.at<1400 && warm.page===bench.state.page;
        if (!worker.pending || useWarm) feed.lookup={draft,message,at:performance.now(),
            claim:useWarm ? warm.claim : preparePress(worker),fromHover:Boolean(useWarm)};
    }

    async gesture(message) {
        const feed = this.feed;
        const state=this.workbench.state;
        const draft=state.recording && state.draft;
        let waitForImage;
        const current = () => Boolean(feed?.geometry && this.feed === feed && this.panel.visible && !this.picking && !this.loading &&
            feed.epoch === message.epoch && feed.geometry === message.geometry);
        let error = this.workbench.text.liveChanged;
        if (draft?.paused || draft?.pausePhase) {
            error = draft.pausePhase==="resuming" ? this.workbench.text.recordResuming :
                draft.pausePhase==="pausing" ? this.workbench.text.recordPausing : this.workbench.text.recordPaused;
        } else if (this.input) {
            error = this.workbench.text.deviceBusy;
        } else if (current()) {
            let revision=this.screenRevision;
            const lookup=feed.lookup, last=feed.nextTap, before=this.latestScreen, base=draft?.steps?.length;
            feed.lookup=feed.receipt=feed.warm=feed.nextTap=undefined;
            const pipeline={
                progress:stage=>{
                    if (!draft || state.draft!==draft || !state.recording || !current() || this.stopped) return;
                    if (stage==="acknowledged") {
                        feed.receipt=new PressFrames(feed);
                        if (before && draft.location==="preview" && this.workbench.recordingControls &&
                            message.input.kind==="click" && Number.isSafeInteger(message.gestureId) &&
                            message.gestureId>0 && Number.isInteger(base))
                            feed.receipt.next={draft,base,before,id:message.gestureId,point:message.input};
                    }
                    void this.panel.webview.postMessage({type:"gestureStage",epoch:feed.epoch,gestureId:message.gestureId,stage});
                },
            };
            try {
                validateGesture(message.input, feed);
                if (message.afterGesture!==undefined) {
                    if (!this.acceptsNextTap(last,message,draft)) throw new Error(this.workbench.text.recordingScreenChanged);
                    pipeline.strict=pipeline.next=true;
                }
                if (draft && message.imageId!==undefined && (!Number.isInteger(message.imageId) ||
                    message.imageId<feed.minimumImage || message.imageId>feed.imageId))
                    throw new Error(this.workbench.text.recordingScreenChanged);
                const anchor = message.input.kind === "swipe" && this.workbench.recordingControls ? message.anchor : undefined;
                if (anchor) validateGesture({kind:"click",x:anchor.x,y:anchor.y},feed);
                if (this.workbench.recordingControls && message.input.kind==="click" && message.imageId<feed.changedAt) {
                    const key=feed.previousControls;
                    if (!key || key.imageId!==message.imageId || performance.now()-key.replacedAt>500)
                        throw new Error(this.workbench.text.recordingScreenChanged);
                    revision=key.revision;
                }
                const photo=this.workbench.state.recording && this.snapshot();
                // Background webview timers can deliver a single click after
                // 500 ms. Only an unfinished read can still be claimed.
                if (lookup && lookup.draft===draft && message.input.kind==="click" && performance.now()-lookup.at<=1200 &&
                    lookup.message.gestureId===message.gestureId && lookup.message.imageId===message.imageId &&
                    lookup.message.input.x===message.input.x && lookup.message.input.y===message.input.y) {
                    pipeline.claim=lookup.claim;
                    pipeline.fromHover=lookup.fromHover;
                }
                const action = this.workbench.sendLiveGesture(feed.device, message.input, current, this.sessions, anchor, photo, revision,pipeline);
                this.input = action;
                try { error = await action; } finally { if (this.input === action) this.input = undefined; }
            } catch (failure) {
                error = this.workbench.errorMessage(failure);
            }
            // Rejecting the worker's provisional choice invalidates its refs.
            // Restore the inspector and pair it with a new screenshot so the
            // next user gesture has a baseline. Never resubmit the old tap.
            let observed;
            if (error && error===this.workbench.text.recordingScreenChanged && draft?.location==="preview" &&
                state.draft===draft && this.workbench.recordingControls && !draft.uncertain && current()) {
                const read=this.workbench.perform(async()=>{
                    if (!current() || state.draft!==draft || !this.workbench.recordingControls) return;
                    await this.workbench.observe(current,true);
                    observed=state.page;
                },{operation:"observe"});
                this.input=read;
                try { await read; } finally { if (this.input===read) this.input=undefined; }
            }
            if (draft && state.draft===draft && state.recording && this.feed===feed && feed.epoch===message.epoch &&
                (!error || error===this.workbench.text.recordingScreenChanged)) {
                if (feed.receipt?.next) feed.receipt.next.committed=Boolean(!error && current() &&
                    !draft.uncertain && draft.steps.length===base+1);
                waitForImage=this.refreshAfterInput(error ? {page:observed} : {page:state.page,origin:revision,receipt:feed.receipt});
            }
            if (feed.nextTap) {
                const next=feed.nextTap;
                next.confirmed=Boolean(!error && current() && waitForImage===next.imageId && !feed.refresh &&
                    draft===state.draft && !draft.uncertain && draft.steps.length===next.base+1);
                if (!next.confirmed) feed.nextTap=undefined;
            }
            if (!feed.refresh?.receipt) feed.receipt=undefined;
        }
        if (!this.stopped) void this.panel.webview.postMessage({ type: "gestureResult", epoch: message.epoch,
            ...(Number.isSafeInteger(message.gestureId) && {gestureId:message.gestureId}),
            ...(waitForImage && {waitForImage}),
            ...(error?.cancelled ? {cancelled:true} : {error}) });
    }

    async stop() {
        this.stopped = true;
        this.retire();
        await Promise.all([this.input, this.closing]);
        const bench = this.workbench;
        for (const { id, agent } of [...this.retiredSessions, ...this.sessions.values()]) {
            try { await agent.call("detach", { session: id }); }
            catch (error) {
                bench.state.error = bench.errorMessage(error);
                bench.publish();
            }
        }
    }
}

module.exports = { LiveDevicePanel };

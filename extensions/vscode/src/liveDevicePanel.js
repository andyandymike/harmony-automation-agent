"use strict";

const { openLiveDisplay } = require("./liveDisplay");
const { validateGesture } = require("./deviceRecorder");
const { projectHdc } = require("./projectRuntime");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { confirmOutcome, frozenFrame } = require("./recordingJournal");

class LiveDevicePanel {
    constructor(workbench, panel) {
        this.workbench = workbench;
        this.panel = panel;
        this.epoch = 0;
        this.screenRevision = Symbol();
        this.sessions = new Map();
        this.retiredSessions = [];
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
        this.retryTimer=undefined;
    }

    retryDisplay(device) {
        this.stopRetry();
        const wait=[1000,2500,5000][this.retryCount||0];
        if (!wait) return;
        this.retryCount=(this.retryCount||0)+1;
        this.retryTimer=setTimeout(()=>{
            this.retryTimer=undefined;
            const b=this.workbench,s=b.state;
            if (!this.error || this.stopped || !this.panel.visible || s.device!==device || !s.devices.includes(device) ||
                s.deviceDisconnected || s.draft || s.busy || s.deviceLookupError || b.networks.activeCapture) return;
            this.error=undefined;
            this.sync();
            void b.ensureInspector();
        },wait);
        this.retryTimer.unref?.();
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
        } else if (this.feed && (Boolean(this.picking) !== picking || (this.loading && !loading))) {
            // Keep the reader, but invalidate gestures and frames from the previous mode.
            this.feed.epoch = ++this.epoch;
            this.feed.geometry = 0;
            this.feed.first = undefined;
            this.requestedFrame = undefined;
        }
        this.picking = picking;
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
            autoCoordinates: Boolean(state.recording && state.draft?.autoCoordinates),
            decision:this.decision?.prompt, uncertain:state.draft?.uncertain,
            review:review ? {id:review.id,revision:state.draft.stepRevision||0,point:review.point,
                hasImage:review.hasImage,selected:review.choices.find(c=>c.id===review.selected)?.bounds} : undefined,
            phonePending:state.recording && state.draft?.location==="phone" &&
                !state.draft.autoCoordinates && state.draft.steps.some(s=>s.capture==="pending"),
            phoneRecordingUnavailable: Boolean(state.draft?.phoneUnavailable),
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
                if (bench.state.recording && draft?.location==="phone" && draft.deferred &&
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
            case "stopRecord":
                await bench.perform(async () => {
                    if (!bench.state.recording) return;
                    bench.state.tool = "recordings";
                    await bench.stopRecording();
                });
                break;
            case "disconnect": case "reconnect":
                await this.changeConnection(message);
                break;
            case "nextFrame":
                if (this.feed && this.feed.epoch === message.epoch) await this.frame(this.feed, message.drawnImage);
                break;
            case "decodeError":
                if (this.feed && this.feed.epoch === message.epoch) {
                    this.error = bench.text.liveDecode;
                    this.sync();
                }
                break;
            case "gesture":
                await this.gesture(message);
                break;
        }
    }

    async changeConnection({type, epoch}) {
        const bench = this.workbench, device = this.device;
        const {state} = bench;
        if (epoch !== this.epoch || device !== state.device || !state.devices.includes(device) || state.busy) return;
        if (type === "disconnect") {
            if (!state.deviceDisconnected && !state.recording)
                await bench.perform(() => bench.disconnectDevice(device,this));
        } else if (state.deviceDisconnected) {
            await bench.perform(() => bench.reconnectDevice(device,this));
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
        const error = await this.workbench.perform(action);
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
            const {data,mime,width,height} = fresh && early && Date.now()-early.time<1000 ? early.image :
                await display.nextFrame({discardBuffered:fresh,single:this.loading});
            if (!current()) return;
            // Fresh frames are still required for touch. Compare their content so
            // an unchanged live screen can keep its paired inspector snapshot.
            const identical = this.latestScreen?.equals(data);
            this.retryCount=0;
            feed.samples=(feed.samples||0)+1;
            if (!identical) {
                this.latestScreen = data;
                this.screenRevision = Symbol();
                feed.changedAt=(feed.imageId||0)+1;
            }
            if (!feed.geometry || feed.width !== width || feed.height !== height) {
                feed.geometry++;
                feed.width = width;
                feed.height = height;
            } else if (identical && feed.imageId && feed.imageId === drawnImage) {
                // Only an acknowledgement from the canvas in this epoch
                // permits an empty response. Missing acknowledgements resync.
                void this.panel.webview.postMessage({type:"frame", epoch, geometry:feed.geometry,
                    imageId:feed.imageId, unchanged:true});
                return;
            }
            feed.imageId = (feed.imageId || 0) + 1;
            feed.mime=mime;
            void this.panel.webview.postMessage({ type: "frame", epoch, geometry: feed.geometry, imageId:feed.imageId,
                width, height, mime, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) });
        } catch (error) {
            if (!current()) return;
            this.error = this.workbench.errorMessage(error);
            this.sync();
            this.workbench.checkLostPhone?.(feed.device);
        }
    }

    async gesture(message) {
        const feed = this.feed;
        const current = () => Boolean(feed?.geometry && this.feed === feed && this.panel.visible && !this.picking && !this.loading &&
            feed.epoch === message.epoch && feed.geometry === message.geometry);
        let error = this.workbench.text.liveChanged;
        if (this.input) {
            error = this.workbench.text.deviceBusy;
        } else if (current()) {
            try {
                validateGesture(message.input, feed);
                const anchor = message.input.kind === "swipe" && this.workbench.recordingControls ? message.anchor : undefined;
                if (anchor) validateGesture({kind:"click",x:anchor.x,y:anchor.y},feed);
                if (this.workbench.recordingControls && message.input.kind==="click" && message.imageId!==undefined &&
                    (!Number.isInteger(message.imageId) || message.imageId<feed.changedAt || message.imageId>feed.imageId))
                    throw new Error(this.workbench.text.recordingScreenChanged);
                const photo=this.workbench.state.recording && this.snapshot();
                const action = this.workbench.sendLiveGesture(feed.device, message.input, current, this.sessions, anchor, photo);
                this.input = action;
                try { error = await action; } finally { if (this.input === action) this.input = undefined; }
            } catch (failure) {
                error = this.workbench.errorMessage(failure);
            }
        }
        if (!this.stopped) void this.panel.webview.postMessage({ type: "gestureResult", epoch: message.epoch,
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

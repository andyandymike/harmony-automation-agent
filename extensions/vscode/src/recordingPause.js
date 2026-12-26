"use strict";

const { boundaryControls } = require("./controlRecording");
const { transientLayout } = require("./phoneRecording");

// A hidden listener would still see gestures used to rearrange the phone.
// Finish the current stream, including its last callbacks, before letting
// the user touch the phone off the record. No gesture crosses this boundary.
async function pause(bench,draft) {
    const capture=bench.capture;
    if (capture) {
        try {
            await bench.closePhoneRecording(capture);
        } catch (error) {
            // A lost stop receipt cannot establish a safe pause. Finalize
            // with the same rejected close promise, never retry the signal.
            await bench.stopRecording();
            throw error;
        }
        if (capture.incomplete) {
            draft.phoneWarning=true;
            if (draft.location==="auto") draft.location="phone";
        }
        bench.capture=undefined;
        delete draft.phoneStatus;
    }
    bench.state.page=bench.state.liveImage=undefined;
    draft.paused=true;
}

async function resume(bench,draft) {
    bench.requireDevice();
    const {state,livePanel}=bench;
    const device=state.device;
    if (bench.recordingWorker?.closed) bench.openRecordingWorker();
    const revision=livePanel?.screenRevision;
    // A transient malformed tree can be retried only before the new
    // recorder starts. Never reuse a pre-pause observation or its refs.
    const page=await bench.readPage(true).catch(error=>{
        if (transientLayout(error)) return bench.readPage(true);
        throw error;
    });
    if (!page?.complete || page.truncated || !page.nodes.length)
        throw new Error(bench.text.recordResumeFailed);
    if (state.draft!==draft || !state.recording || bench.capture || state.device!==device ||
        state.deviceDisconnected || bench.livePanel!==livePanel || livePanel?.stopped)
        throw new Error(bench.text.liveChanged);
    const first=!draft.steps.length && !draft.removedSteps?.length;
    const controls=draft.stepFormat==="controls";
    if (draft.location==="preview") {
        if (controls) state.page=page;
    } else {
        await bench.startPhoneRecording(draft,page,revision,true);
    }
    if (controls) {
        if (first) draft.start=boundaryControls(page);
        livePanel?.pairControls(page,revision);
    }
    delete draft.paused;
}

async function setRecordingPaused(bench,paused) {
    const {recording,draft}=bench.state;
    if (!recording || !draft || draft.finishing || draft.pausePhase || draft.uncertain ||
        draft.review || bench.livePanel?.decision || bench.livePanel?.input ||
        Boolean(draft.paused)===paused) return;
    draft.pausePhase=paused?"pausing":"resuming";
    bench.lastScreenStepAt=undefined;
    bench.publish();
    try {
        if (paused) await pause(bench,draft);
        else await resume(bench,draft);
    } finally {
        delete draft.pausePhase;
        bench.publish();
    }
}

module.exports={setRecordingPaused};

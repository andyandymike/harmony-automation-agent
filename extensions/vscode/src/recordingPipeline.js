"use strict";

// Start the read half of the normal worker handshake during double-tap
// detection. No target is available until the actual gesture claims it.
// An early response or a cancelled gesture releases the read without input.
function preparePress(worker,onIdleRead) {
    let open=true, pick, notify;
    const close=()=>{ open=false; };
    // Both hover and double-tap detection are speculative. Never create
    // a failed press receipt for an unclaimed read.
    const result=worker.request("preparePress",{},observation=>{
        close();
        if (pick) return pick(observation);
        // An idle hover can populate an outline, never a device selection.
        onIdleRead?.(observation);
    },()=>notify?.());
    // Malformed trees and closed transports can end a read before choose.
    const settle=()=>{
        if (!open) return;
        close();
        onIdleRead?.();
    };
    result.then(settle,settle);
    const claim=(active,choose,onAcknowledged)=>{
        if (!open || active!==worker || worker.closed) return;
        close();
        pick=choose;
        notify=onAcknowledged;
        return result;
    };
    claim.available=()=>open;
    return claim;
}

// A frame is eligible only if its capture *started* after the tap receipt.
// Captures already running on the device can finish after the tap but still
// show the previous screen. Wait for two matching post-tap samples.
class PressFrames {
    constructor(feed) {
        this.epoch=feed.epoch;
        this.geometry=feed.geometry;
        this.at=performance.now();
        this.firstImage=feed.imageId;
    }

    sample(feed,image,start,identical) {
        if (!(start>this.at) || this.epoch!==feed.epoch || this.geometry!==feed.geometry ||
            feed.width!==image.width || feed.height!==image.height) {
            this.last=undefined;
            this.stable=false;
            return;
        }
        this.stable=Boolean(identical && this.last && start>this.last);
        this.last=start;
    }

    ready(feed) {
        return this.stable && this.epoch===feed.epoch && this.geometry===feed.geometry &&
            performance.now()-this.last<1000;
    }
}

module.exports={preparePress,PressFrames};

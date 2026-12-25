"use strict";

const {phoneControlStep} = require("./controlRecording");
const {canPressDirect} = require("../media/pressTarget");

// During a burst, W1 (the native touch-down record) supplies the target.
// A recent complete tree may corroborate that identity, never infer one.
const evidenceLifetime = 2000;
const repeatLifetime = 1000;
const contextFields = ["bundleName","hostWindowId","displayId","abilityName","pagePath"];
const edges = ["left","top","right","bottom"];
const transientLayout = error=>["INVALID_LAYOUT","LAYOUT_INVALID"].includes(error?.code);

function directControl(page, control) {
    if (!page?.complete || page.truncated || !control?.id || !control.type ||
        !control.bundleName || !control.bounds || page.nodes.some(n=>n.type==="Dialog" && n.visible!==false)) return;
    const node=page.nodes.find(n=>n.id===control.id && n.type===control.type && n.bundle===control.bundleName);
    // pageView assigns an ID selector only if it is unique, possibly by type.
    if (node?.selector?.id!==control.id || node.editable || node.visible!==true ||
        node.attributes.clickable!==true || (control.text && control.text!==node.text) ||
        !edges.every(k=>Number.isFinite(control.bounds[k]) && control.bounds[k]===node.bounds?.[k]) ||
        !canPressDirect(page,node)) return;
    return node;
}

function sameContext(node, previous) {
    return contextFields.every(k=>node.attributes[k]===previous.attributes[k]);
}

function timestamp(page) {
    return page?.capturedAt ? Date.parse(page.capturedAt) : Date.now();
}

function recentEvidence(evidence, control, now) {
    if (!evidence) return;
    const age=now-evidence.at;
    if (age>=0 && age<=evidenceLifetime) return evidence;
    // The user may have paused on the first screen. For an old tree only
    // accept an exact repeat of the touch just verified against that tree.
    // Additional repeats never extend this window.
    const previous=evidence.control, elapsed=now-evidence.verifiedAt;
    if (age>evidenceLifetime && elapsed>=0 && elapsed<repeatLifetime &&
        control.id===previous.id && control.type===previous.type && control.bundleName===previous.bundleName &&
        control.text===previous.text && edges.every(k=>control.bounds?.[k]===previous.bounds[k])) return evidence;
}

function acceptPhonePage(capture, page, touches) {
    capture.readFailed=!page;
    if (touches===capture.touches) {
        capture.page=page;
        capture.pageAt=timestamp(page);
        capture.evidence=undefined;
    } else if (capture.evidence) {
        // An intervening touch prevents promotion to a general-purpose page.
        // Only future direct W1 records with the same context can use this read.
        const {control,node,verifiedAt}=capture.evidence;
        const current=directControl(page,control);
        capture.evidence=current && sameContext(current,node) ?
            {page,at:timestamp(page),control,node:current,verifiedAt} : undefined;
    }
}

function resolvePhoneStep(capture, step, control, elements) {
    const {page,evidence}=capture;
    capture.evidence=undefined;
    capture.page=undefined;
    capture.touches++;
    if (!elements) return {step};
    if (step.input.kind!=="click" || !control) return phoneControlStep(page,step,control);
    const now=Date.now();
    const previous=page ? undefined : recentEvidence(evidence,control,now);
    const tree=page || previous?.page;
    if (!tree) return {step,issue:capture.readFailed ? "recordingTreeFailed" : "recordingTreePending"};
    if (tree.truncated) return {step,issue:"recordingIncompleteTree"};
    const result=phoneControlStep(tree,step,control);
    const target=result.step?.input?.target;
    const node=target?.id && target.id===control.id && !target.within &&
        (!target.type || target.type===control.type) && directControl(tree,control);
    if (previous && (!node || !sameContext(node,previous.node))) return {step,issue:"recordingTreePending"};
    if (node) {
        capture.evidence={page:tree,at:previous?.at ?? capture.pageAt,control,node,verifiedAt:previous?.verifiedAt ?? now};
        // The stored locator must include all identity fields confirmed at touch-down.
        if (previous) result.step.input.target={...target,type:control.type};
    }
    return result;
}

module.exports={acceptPhonePage,resolvePhoneStep,transientLayout};

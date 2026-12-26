"use strict";

const {pageView}=require("./model");
const {resolvePhoneOutcome}=require("./phoneOutcome");
const {resolvePhoneStep,acceptPhonePage}=require("./phoneRecording");
const {ancestors}=require("../media/elementsLocator");

// Native events can arrive well after the corresponding touch. Their layout
// is an *after* image, never a pre-action page for the same event. Keep this
// stream private; start/observe would contend with the running phone monitor.
async function decodePage(worker,layout) {
    if (!worker || worker.closed || !layout) return;
    try {
        const result=await worker.request("recordedLayout",{layout});
        const page=pageView(result.observation,{elements:true});
        if (page?.complete && !page.truncated && page.nodes.length) return page;
    } catch { /* Keep this physical touch for review. Do not retry a live read. */ }
}

// W1 proves where a finger landed, not which part of a compound control
// reacted. Without a post-action layout keep only exact, direct leaf hits.
function simpleHit(evidence,meta) {
    if (!evidence) return false;
    const {page,node}=evidence;
    if ((meta.bundleName && node.bundle!==meta.bundleName) ||
        (meta.abilityName && node.attributes.abilityName && node.attributes.abilityName!==meta.abilityName) ||
        page.nodes.some(n=>n.parent===node.ref)) return false;
    return ![node,...ancestors(page.nodes,node)].some(n=>n.attributes.checkable ||
        /^(CheckBox(Group)?|Radio|Toggle|Switch)$/i.test(n.type));
}

function classify(capture,item,after) {
    const {step,control,elements,meta,sequence}=item;
    const before=capture.page;
    if (!meta || (sequence===meta.sequence && meta.issue==="recordingLayoutUnavailable")) {
        const result=resolvePhoneStep(capture,step,control,elements);
        if (meta && elements && step.input.kind==="click" && !simpleHit(capture.evidence,meta)) {
            capture.evidence=undefined;
            return {before,step,issue:meta.issue};
        }
        return {before,...result};
    }
    const paired=sequence===meta.sequence && !meta.issue && !!after;
    capture.touches++;
    acceptPhonePage(capture,paired ? after : undefined,capture.touches);
    if (!elements) return {step};
    if (!paired && step.input.kind==="click") return {step,issue:"recordingLayoutInvalid"};
    const result=resolvePhoneOutcome({before,after,step,control,
        bundleName:meta.bundleName,abilityName:meta.abilityName});
    return {before,...result};
}

// Snapshot the user's recording mode on arrival, even if a layout is still
// being normalized. A missing layout must never move later touches forward.
function enqueuePhoneStep(capture,worker,item,save) {
    const sequence=++capture.received;
    item={...item,sequence};
    const apply=after=>{
        let result;
        try { result=classify(capture,item,after); }
        catch {
            capture.touches=sequence;
            acceptPhonePage(capture,undefined,sequence);
            result={step:item.step,issue:"recordingLayoutInvalid"};
        }
        save(result);
    };
    const meta=item.meta;
    // Bound retained trees on a stalled worker without dropping any events.
    if (meta?.layout && (sequence-capture.touches>4 || meta.issue || meta.sequence!==sequence))
        item.meta={sequence,issue:"recordingLayoutInvalid"};
    if (!capture.processing && !item.meta?.layout) return apply();
    const run=async()=>apply(await decodePage(worker,item.meta?.layout));
    // Each failure is reported separately. A rejected save must never consume
    // another touch already in the queue.
    const processing=Promise.resolve(capture.processing).then(run,run).finally(()=>{
        if (capture.processing===processing) capture.processing=undefined;
    });
    capture.processing=processing;
    return processing;
}

// A late change is a reason to warn, never a reason to manufacture a tap.
function differentEnd(before,after) {
    if (!before?.complete || before.truncated || !after?.complete || after.truncated) return false;
    const summary=page=>page.nodes.filter(n=>n.visible===true && n.bundle && n.bundle!=="com.ohos.sceneboard" &&
        (n.type==="Dialog" || n.pressable || n.id || n.text)).map(n=>[
        n.bundle,n.attributes.abilityName,n.attributes.pagePath,n.attributes.hostWindowId,n.attributes.displayId,
        n.type,n.id,n.text,n.attributes.checked,n.attributes.selected,n.attributes.enabled
    ]);
    return JSON.stringify(summary(before))!==JSON.stringify(summary(after));
}

module.exports={enqueuePhoneStep,differentEnd};

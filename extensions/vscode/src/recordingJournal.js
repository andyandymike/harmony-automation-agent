"use strict";

const {randomUUID} = require("node:crypto");
const {recordingChoices,choiceAt} = require("./recordingChoices");

// Only draft objects own their private evidence. Never put pixels, original
// frames or candidate locators on the step that can be serialized into a plan.
const journals=new WeakMap();
const maxPixelsBytes=16*1024*1024;
function journal(draft) {
    if (!journals.has(draft)) journals.set(draft,{steps:new WeakMap(),images:new Map(),bytes:0});
    return journals.get(draft);
}

function remember(draft,step,{page,photo,issue,native=false}={}) {
    if (!draft.deferred || !issue) return;
    const state=journal(draft);
    const input=step.input;
    const data={issue,choices:[]};
    state.steps.set(step,data);
    if (input.kind!=="click" || !page?.complete || page.truncated || !Array.isArray(page.nodes)) return;
    // No analysis failure may invalidate a successful device operation.
    try {
        const options=recordingChoices(page,input);
        data.choices=options.choices;
        data.recommended=options.recommended;
        if (!native && step.capture==="position") data.automatic=options.automatic;
    } catch { /* offer keep/skip even if the tree cannot be interpreted */ }
    if (!photo?.data || photo.data.length>maxPixelsBytes || input.x>=photo.width || input.y>=photo.height ||
        page.nodes.some(n=>!n || n.visible!==false && ((n.editable || n.attributes?.editable) && (n.text || n.attributes?.focused) ||
            /password|passcode|one.?time.?code|\botp\b|\bpin\b|\bcvv\b|密码|口令|验证码/i.test(
                [n.type,n.id,n.text,n.attributes?.hint,n.attributes?.description].join(" "))))) return;
    state.images.set(data,photo);
    state.bytes+=photo.data.length;
    while (state.bytes>maxPixelsBytes || state.images.size>48) {
        const oldest=state.images.keys().next().value;
        state.bytes-=state.images.get(oldest).data.length;
        state.images.delete(oldest);
    }
}

function frozenFrame(draft) {
    const review=draft?.review;
    if (!review) return;
    const state=journal(draft);
    return state.images.get(state.steps.get(draft.steps[review.index]));
}

function rememberUncertain(draft,step,evidence) {
    if (!draft?.deferred || !step || draft.uncertain) return;
    const id=randomUUID();
    if (evidence) remember(draft,step,{...evidence,native:true});
    journal(draft).unconfirmed={id,step};
    draft.uncertain=id;
}
function confirmOutcome(draft,id,happened) {
    if (!draft?.uncertain || draft.uncertain!==id || typeof happened!=="boolean") return false;
    const state=journal(draft), item=state.unconfirmed;
    if (!item || item.id!==id) return false;
    if (happened) draft.steps.push(item.step);
    else {
        const data=state.steps.get(item.step), image=state.images.get(data);
        if (image) {
            state.bytes-=image.data.length;
            state.images.delete(data);
        }
    }
    delete state.unconfirmed;
    delete draft.uncertain;
    return true;
}

function corrected(choice,capture) {
    return {command:"press",input:{target:choice.locator},label:choice.label,capture};
}

function saveUndo(draft) {
    journal(draft).undo={steps:[...draft.steps],format:draft.stepFormat};
    draft.canUndoRepair=true;
}
function forgetUndo(draft) {
    const state=journals.get(draft);
    if (state) delete state.undo;
    delete draft.canUndoRepair;
}

function optimizeDraft(draft) {
    if (!draft.deferred) return;
    const state=journal(draft);
    let changed=false;
    for (const [index,step] of draft.steps.entries()) {
        if (step.capture!=="position") continue;
        const data=state.steps.get(step);
        if (!data?.automatic) continue;
        const choice=data.choices.find(c=>c.id===data.automatic);
        if (!choice) continue;
        if (!changed) saveUndo(draft);
        draft.steps[index]=corrected(choice,"optimized");
        changed=true;
    }
    if (changed) {
        draft.stepFormat="controls";
        draft.stepRevision=(draft.stepRevision||0)+1;
    }
}

// Group consecutive inconclusive results without inferring the time between
// fingers from delayed device messages. Decisions still apply one at a time.
function unclearRange(steps,state,index) {
    const unclear=step=>step && state.steps.get(step)?.issue==="recordingOutcomeUnclear";
    if (!unclear(steps[index])) return;
    let first=index,last=index;
    while (unclear(steps[first-1])) first--;
    while (unclear(steps[last+1])) last++;
    if (first<last) return {first:first+1,last:last+1};
}

function handleReview(draft,message) {
    if (!draft || draft.uncertain || message.revision!==(draft.stepRevision||0)) return;
    const {action,index,choice,id}=message;
    const state=journal(draft);
    const review=draft.review;
    if (!review && action==="undo" && state.undo) {
        draft.steps=state.undo.steps;
        draft.stepFormat=state.undo.format;
        forgetUndo(draft);
    } else if (!review && action==="open") {
        if (!Number.isInteger(index)) return;
        const step=draft.steps[index];
        if (!["position","pending"].includes(step?.capture)) return;
        const data=state.steps.get(step);
        const choices=(data?.choices||[]).map(({id,label,detail,bounds})=>({id,label,detail,bounds}));
        const recommended=data?.recommended;
        draft.review={id:randomUUID(),index,choices,recommended,selected:recommended,issue:data?.issue,
            range:unclearRange(draft.steps,state,index),
            hasImage:state.images.has(data),point:{x:step.input.x,y:step.input.y}};
        return;
    } else {
        if (!review || review.id!==id) return;
        const step=draft.steps[review.index], data=state.steps.get(step);
        if (action==="close") { delete draft.review; return; }
        if (action==="point" || action==="select") {
            const target=action==="point" && review.hasImage && Number.isFinite(message.point?.x) && Number.isFinite(message.point?.y)
                ? choiceAt(data.choices,message.point) : action==="select" && data?.choices.find(c=>c.id===choice);
            review.selected=target?.id;
            review.noMatch=!target;
            return;
        }
        if (action==="apply") {
            if (choice!==undefined && choice!==review.selected) return;
            const target=data?.choices.find(c=>c.id===review.selected);
            if (!target || review.noMatch) return;
            saveUndo(draft);
            draft.steps[review.index]=corrected(target,"fixed");
            draft.stepFormat="controls";
        } else if (action==="keep") {
            saveUndo(draft);
            draft.steps[review.index]={...step,capture:"kept"};
        } else if (action==="skip" && step.capture==="pending") {
            saveUndo(draft);
            draft.steps.splice(review.index,1);
        } else return;
        delete draft.review;
    }
    delete draft.removedSteps;
    draft.stepRevision=(draft.stepRevision||0)+1;
    return true;
}

module.exports={remember,frozenFrame,rememberUncertain,confirmOutcome,forgetUndo,optimizeDraft,handleReview};

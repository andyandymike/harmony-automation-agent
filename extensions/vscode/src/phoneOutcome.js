"use strict";

const {isDeepStrictEqual} = require("node:util");
const {controlTarget,phoneControlStep} = require("./controlRecording");
const {activeDialog,ancestors,hitsAt,selectNodes} = require("../media/elementsLocator");
const {canPressDirect} = require("../media/pressTarget");

const context=["hostWindowId","displayId","abilityName","pagePath"];
const sameScope=(a,b)=>a.bundle===b.bundle && context.every(k=>a.attributes[k]===b.attributes[k]);
const contains=(b,p)=>b && p.x>=b.left && p.x<b.right && p.y>=b.top && p.y<b.bottom;
const only=values=>values.length===1 ? values[0] : undefined;
const changedFlag=(a,b)=>typeof a==="boolean" && typeof b==="boolean" && a!==b;

// A layout is an observation of the whole screen, possibly *after another tap*.
// Compare only the touched window. Keep its covered page separate from the
// dialog, even when ArkUI reports both as visible in the same window.
function scene(page,owner) {
    const dialog=activeDialog(page.nodes);
    if (page.nodes.some(n=>n.type==="Dialog" && n.visible!==false) && (!dialog || !sameScope(dialog,owner))) return;
    const overlay=new Set(), body=[], labels=new Map(), titles=new Set(), selected=[];
    const nearest=new Map(), lists=new Map(), hidden=new Set();
    for (const n of page.nodes) {
        if (n===dialog || overlay.has(n.parent)) overlay.add(n.ref);
        if (n.visible===false || hidden.has(n.parent)) hidden.add(n.ref);
        if (hidden.has(n.ref) || n.visible!==true || !sameScope(owner,n)) continue;
        const action=n.pressable ? n : nearest.get(n.parent);
        nearest.set(n.ref,action);
        if (overlay.has(n.ref)) {
            lists.set(n.ref,n.type==="List" ? n : lists.get(n.parent));
            if (n.pressTarget && n.attributes.checkable && n.attributes.checked) selected.push(n);
            if (n.type==="Text" && n.text && (!action || action===dialog)) titles.add(n.text);
        } else {
            body.push(n);
            if (!action || !n.text) continue;
            if (!labels.has(action)) labels.set(action,new Set());
            labels.get(action).add(n.text);
        }
    }
    return {dialog,body,labels,titles,selected:only(selected),lists};
}

// Match the dialog heading to a single named control on the covered page.
// The previous selection must also be there: a caption elsewhere on the
// screen (including one in another list) cannot prove the tapped choice.
function fieldFor(scene) {
    const previous=scene.selected?.pressTarget.label;
    if (!previous) return;
    return only([...scene.labels].filter(([n,texts])=>n.id && n.attributes.enabled===true &&
        texts.has(previous) && [...texts].some(t=>t!==previous && scene.titles.has(t))))?.[0];
}

// A dependent form can legitimately reflow after a choice. A simultaneous
// edit or toggle on another persistent control needs human review.
function stableValues(body) {
    const values=new Map();
    for (const n of body) {
        if (!n.id || !(n.attributes.clickable || n.attributes.checkable || n.attributes.editable)) continue;
        const key=JSON.stringify([n.type,n.id]);
        values.set(key,values.has(key) ? undefined : n);
    }
    return values;
}

function changedElsewhere(before,after,field) {
    const latest=stableValues(after.body);
    for (const [key,node] of stableValues(before.body)) {
        const next=latest.get(key);
        if (!node || !next || node===field) continue;
        const a=node.attributes,b=next.attributes;
        if (changedFlag(a.checked,b.checked) || changedFlag(a.selected,b.selected) ||
            (a.editable && b.editable && node.text!==next.text)) return true;
    }
    return false;
}

function orientation(page) {
    const bounds=only(page.nodes.filter(n=>!n.parent && !n.bundle && !n.type))?.bounds;
    if (!bounds) return 0;
    const width=bounds.right-bounds.left,height=bounds.bottom-bounds.top;
    return width>0 && height>0 ? Math.sign(width-height) : 0;
}

function selectedOption(before,after,owner) {
    if (owner.attributes.checked!==false || !owner.pressTarget || after.dialog) return false;
    if (!before.selected || !before.lists.get(owner.ref) ||
        before.lists.get(owner.ref)!==before.lists.get(before.selected.ref)) return false;
    const field=fieldFor(before);
    if (!field || !field.selector || before.labels.get(field).has(owner.pressTarget.label)) return false;
    const updated=only(selectNodes(after.body,field.selector));
    if (!updated || updated.type!==field.type || !isDeepStrictEqual(updated.bounds,field.bounds)) return false;
    const expected=new Set(before.labels.get(field));
    expected.delete(before.selected.pressTarget.label);
    expected.add(owner.pressTarget.label);
    return isDeepStrictEqual(after.labels.get(updated),expected) && !changedElsewhere(before,after,field);
}

function pageFacts(scene,skip) {
    return scene.body.filter(n=>n!==skip && (n.pressable || n.editable || n.id || n.text)).map(n=>
        [n.id,n.type,n.text,n.bounds,n.attributes.checked,n.attributes.selected,n.attributes.enabled,n.pressable]);
}

// W1 sometimes names an inert, covered Text at the touch point. Accept
// this discrepancy only when an exact dialog choice was independently
// confirmed by the value transition in its originating field.
function coveredText(scene,point,control) {
    if (control.type!=="Text" || !control.text || !control.bounds || !contains(scene.dialog.bounds,point)) return false;
    return !!only(scene.body.filter(n=>n.type==="Text" && !n.pressable && !n.editable &&
        (!control.id || control.id===n.id) && n.text===control.text &&
        contains(n.bounds,point) && isDeepStrictEqual(n.bounds,control.bounds)));
}

function confirmed(before,after,pick,native) {
    const {owner,locator}=pick;
    if (before.dialog && !after.dialog) {
        if (owner.attributes.checkable) return selectedOption(before,after,owner);
        // Dismissal must leave the original page intact, including its form values.
        return (native || (owner.id && owner===pick.node)) && pageFacts(before).length>0 &&
            isDeepStrictEqual(pageFacts(before),pageFacts(after));
    }
    if (!before.dialog && after.dialog) {
        const trigger=fieldFor(after);
        return !owner.attributes.checkable && !!trigger && trigger.id===owner.id && trigger.type===owner.type &&
            isDeepStrictEqual(pageFacts(before),pageFacts(after));
    }
    if (before.dialog || after.dialog || owner!==pick.node) return false;
    const next=only(selectNodes(after.body,locator));
    if (!next || next.type!==owner.type || !isDeepStrictEqual(next.bounds,owner.bounds) ||
        !isDeepStrictEqual(pageFacts(before,owner),pageFacts(after,next))) return false;
    const from=owner.attributes, to=next.attributes;
    if (from.checkable) return to.checkable===true && changedFlag(from.checked,to.checked);
    // A page refresh, unrelated text change or a second click that restored
    // the first state is not an effect of the proposed control.
    return !!native && (changedFlag(from.selected,to.selected) ||
        changedFlag(from.enabled,to.enabled) || (owner.id && owner.text && next.text && owner.text!==next.text));
}

function resolvePhoneOutcome({before,after,step,control,bundleName,abilityName}) {
    if (step.input.kind!=="click") return phoneControlStep(before,step,control);
    const point=step.input;
    const reject=(issue,reviewable=false)=>({step,issue,reviewable});
    if (![point.x,point.y].every(v=>Number.isSafeInteger(v) && v>=0)) return reject("recordingNoControl");
    if (!before) return reject("recordingTreePending");
    if (!before.complete || before.truncated) return reject("recordingIncompleteTree");
    const pick=controlTarget(before,"press",point);
    if (pick.issue) return reject(pick.issue);
    const {owner,node,locator}=pick;
    const bundle=bundleName || control?.bundleName;
    if (!bundle || bundle!==owner.bundle || (control?.bundleName && control.bundleName!==bundle) ||
        (abilityName && owner.attributes.abilityName && abilityName!==owner.attributes.abilityName) ||
        owner.attributes.hostWindowId==null || owner.attributes.displayId==null || !sameScope(node,owner))
        return reject("recordingTouchMismatch");
    const hits=hitsAt(before.nodes,point);
    if (!contains(owner.bounds,point) || owner.editable || owner.visible!==true || owner.attributes.enabled!==true ||
        hits.some(n=>n.bundle && !sameScope(owner,n)) ||
        [hits[0],...ancestors(before.nodes,hits[0])].some(n=>n.visible===false || n.attributes.enabled===false) ||
        (node===owner && !canPressDirect(before,owner)) ||
        !(locator.id || locator.text || locator.description || locator.hint))
        return reject("recordingPickControl");

    if (!after) return reject("recordingLayoutUnavailable",true);
    if (!after.complete || after.truncated) return reject("recordingIncompleteTree",true);
    if (before===after || (before.frameId && before.frameId===after.frameId))
        return reject("recordingOutcomeUnclear",true);
    if (orientation(before)*orientation(after)<0) return reject("recordingTouchMismatch");
    const first=scene(before,owner), last=scene(after,owner);
    if (!first || !last || !last.body.length || hitsAt(after.nodes,point).some(n=>n.bundle && !sameScope(owner,n)))
        return reject("recordingTouchMismatch");
    const native=control && phoneControlStep(before,step,control).step.command==="press";
    if (control && !native && !(first.dialog && owner.attributes.checkable &&
        coveredText(first,point,control) && !last.dialog))
        return reject("recordingTouchMismatch",true);
    if (!confirmed(first,last,pick,native)) return reject("recordingOutcomeUnclear",true);
    return {step:{command:"press",input:{target:locator},label:node.label}};
}

module.exports={resolvePhoneOutcome};

"use strict";

const {ancestors,hitsAt,activeDialog} = require("../media/elementsLocator");
const {buttonLabelTarget,controlTarget} = require("../media/pressTarget");

const controlCommands = new Map([["click","press"],["swipe","scroll"],["fling","scroll"],["typeText","fill"],["back","back"]]);

// Some buttons and modal list rows only expose a caption. Keep its press ref
// paired with the scoped selector, while its parent owns the touch region.
function linkButtonLabels(nodes) {
    const dialog=activeDialog(nodes);
    const buttons = nodes.filter(n=>(n.type==="Button" || (dialog && n.type==="Row" && n.attributes.checkable)) &&
        n.attributes.clickable && n.pressable &&
        !n.editable && !n.id && !n.text && !n.attributes.description && !n.attributes.hint && n.bounds);
    if (!buttons.length) return;
    const children = new Map(), byRef = new Map(), counts = new Map();
    for (const node of nodes) {
        byRef.set(node.ref,node);
        if (!children.has(node.parent)) children.set(node.parent,[]);
        children.get(node.parent).push(node);
    }
    // Count all matches, including hidden duplicates, without rescanning the
    // entire page for each button when populating the recording list.
    const key = (n,type)=>JSON.stringify([n.bundle,n.text,type]);
    for (const node of nodes) {
        if (node.type!=="Text" || !node.text) continue;
        let button=false,row=false;
        for (let parent=byRef.get(node.parent); parent?.ref; parent=byRef.get(parent.parent)) {
            if (parent.bundle!==node.bundle) continue;
            if (parent.type==="Button" && parent.attributes.clickable) button=true;
            if (parent.type==="Row" && parent.attributes.clickable && parent.attributes.checkable) row=true;
            if (parent===dialog && row) increment(key(node,"Row"));
        }
        if (button) increment(key(node,"Button"));
    }
    function increment(id) {counts.set(id,(counts.get(id)||0)+1);}
    for (const button of buttons) {
        const option=button.type==="Row";
        if (option) {
            let item=false, parent=byRef.get(button.parent);
            while (parent && parent!==dialog) {
                if (parent.type==="ListItem") item=true;
                parent=byRef.get(parent.parent);
            }
            if (!parent || !item || dialog.bundle!==button.bundle) continue;
        }
        const pending = [...(children.get(button.ref) || [])];
        let label,indicator;
        while (pending.length) {
            const child = pending.pop();
            // An option may include an independent radio button beside its
            // text. This does not make a tap on that button a tap on the row.
            if (option && !indicator && child.type==="Button" && child.pressable && child.bounds &&
                child.bundle===button.bundle && child.visible!==false && !child.id && !child.text &&
                !child.attributes.description && !child.attributes.hint &&
                (children.get(child.ref)||[]).every(mark=>mark.type==="Circle" && !mark.pressable &&
                    !mark.editable && !mark.scrollable && !children.has(mark.ref) && mark.visible!==false &&
                    mark.bundle===button.bundle && mark.attributes.hostWindowId===button.attributes.hostWindowId &&
                    mark.attributes.displayId===button.attributes.displayId) &&
                child.attributes.hostWindowId===button.attributes.hostWindowId &&
                child.attributes.displayId===button.attributes.displayId) {
                indicator=child;
                continue;
            }
            if (child.pressable || child.editable || child.scrollable || child.type==="Button" ||
                child.visible===false || child.attributes.enabled===false || child.bundle!==button.bundle ||
                child.attributes.hostWindowId!==button.attributes.hostWindowId ||
                child.attributes.displayId!==button.attributes.displayId) {
                label = undefined;
                break;
            }
            if (child.type==="Text" && child.text?.trim()) {
                if (label) { label=undefined; break; }
                label=child;
            }
            pending.push(...(children.get(child.ref) || []));
        }
        if (!label?.bounds || label.text.length>120 || counts.get(key(label,button.type))!==1 ||
            /pass(?:word|code)|secret|token|密码|口令|验证码/i.test(label.text)) continue;
        const b=label.bounds;
        if (b.left>=b.right || b.top>=b.bottom || b.left<button.bounds.left || b.right>button.bounds.right ||
            b.top<button.bounds.top || b.bottom>button.bounds.bottom) continue;
        if (indicator && indicator.bounds.left<b.right && indicator.bounds.right>b.left) continue;
        const scope=button.bundle ? {bundleName:button.bundle} : {};
        const within={...scope,type:button.type,clickable:true,
            ...(option && {checkable:true,within:{...scope,type:"Dialog"}})};
        const locator={...scope,type:"Text",text:label.text,within};
        button.pressTarget={ref:label.ref,label:label.text,locator};
        if (!label.id) label.selector=locator;
    }
}

function phoneControlStep(page, step, control) {
    const kind = step.input.kind;
    if (kind === "back") return {step:{command:"back",input:{}}};
    if (kind === "unsupported") return {step}; // Review flags this as non-replayable.
    if (kind !== "click") return {step,issue:"recordingGestureOnly"};
    if (!page || !control) return {step,issue:"recordingMissingTouch"};
    if (!page.complete) return {step,issue:"recordingIncompleteTree"};
    const {bounds, ...attributes} = control;
    const hits = hitsAt(page.nodes, step.input).filter(node =>
        Object.entries(attributes).every(([field, value]) => node.attributes[field] === value ||
            (field==="text" && bounds && control.type==="Button" && control.bundleName && node.pressTarget?.label===value)) &&
        (!bounds || Object.entries(bounds).every(([edge, value]) => node.bounds[edge] === value)));
    if (!hits.length) return {step,issue:"recordingPickControl"};

    const {node, locator, owner, issue} = controlTarget(page, "press", step.input);
    if (issue) return {step,issue};
    if (!(locator.id || locator.text || locator.description || locator.hint) || (node.editable && !locator.id))
        return {step,issue:"recordingPickControl"};
    // The same ID may be reported for the row and its non-interactive caption.
    // Never merge hits across unrelated controls.
    if (hits.length>1 && (!control.id || owner.id!==control.id || !hits.includes(owner)))
        return {step,issue:"recordingPickControl"};
    if (!hits.every(hit=>hit===owner || ancestors(page.nodes,hit).includes(owner)))
        return {step,issue:"recordingPickControl"};
    return {step:{command:"press", input:{target:locator}, label:node.editable ? node.id : node.label}};
}

function scrollDirection({x,y,toX,toY}) {
    const dx = toX - x, dy = toY - y;
    if (!dx && !dy) return;
    if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? "right" : "left";
    return dy < 0 ? "down" : "up";
}

function boundaryControls(page) {
    return (page?.nodes || []).filter(node=>node.visible !== false && node.selector)
        .map(({ref,id,type,label,editable,text,visible,selector,bundle,pressable,scrollable})=>
            ({ref,id,type,label,editable,text,visible,selector,bundle,pressable,scrollable}));
}

module.exports = {controlCommands,controlTarget,phoneControlStep,scrollDirection,boundaryControls,linkButtonLabels,buttonLabelTarget};

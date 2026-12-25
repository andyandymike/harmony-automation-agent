"use strict";

const {activeDialog,dialogContent,hitsAt,selectNodes} = require("../media/elementsLocator");
const {buttonLabelTarget,canPressDirect} = require("../media/pressTarget");
const {stepEvidence} = require("./casePresentation");
const {sensitive: highImpact} = require("./explorationScope");

const fields=["id","description","text","hint"];
const contains=(b,p)=>b && p.x>=b.left && p.x<b.right && p.y>=b.top && p.y<b.bottom;
const center=b=>({x:Math.trunc((b.left+b.right)/2),y:Math.trunc((b.top+b.bottom)/2)});
const usable=b=>b && [b.left,b.top,b.right,b.bottom].every(Number.isFinite) && b.left>=0 && b.top>=0 &&
    b.left<b.right && b.top<b.bottom;
const blocked=n=>n.visible===false || n.attributes.enabled===false || n.editable;
const scope=n=>n.bundle ? {bundleName:n.bundle} : {};
const sameWindow=(a,b)=>a.bundle===b.bundle && a.attributes.hostWindowId===b.attributes.hostWindowId &&
    a.attributes.displayId===b.attributes.displayId;

function choiceAt(choices,point) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    const hits=choices.filter(c=>contains(c.bounds,point));
    if (hits.length===1) return hits[0];
}

function safe(value) {
    return typeof value==="string" && value.length>0 && value.length<=120 &&
        !/(?:\botp\b|\bpin\b|\bcvv\b|[*•]{3}|安全码|动态码|一次性代码)/i.test(value) &&
        stepEvidence({control:value})?.control===value;
}

const safeControl=n=>safe(n.type) && !fields.some(k=>n.attributes[k] && !safe(n.attributes[k]));

function identity(n) {
    const attrs=n.attributes;
    const values=fields.filter(k=>safe(attrs[k]) && !(k==="id" && /^\d+$/.test(attrs[k])));
    const options=values.map(k=>({[k]:attrs[k]}));
    // Each field may be repeated even if the combination is unique.
    if (values[0]==="id") for (const k of values.slice(1))
        options.push({id:attrs.id,[k]:attrs[k]});
    return options;
}

function labelOf(locator) {
    return locator.text || locator.description || locator.hint || locator.id;
}

// Only a complete pre-action page may produce a replacement press. No receipt,
// frame ref, touch coordinates, temporary ID or mutable state enters the locator.
function recordingChoices(page,input) {
    const result={choices:[]};
    if (!page?.complete || page.truncated || input?.kind!=="click" || !Array.isArray(page.nodes) ||
        ![input.x,input.y].every(value=>Number.isFinite(value) && value>=0)) return result;
    const {nodes}=page;
    const byRef=new Map(),children=new Map();
    for (const n of nodes) {
        if (!n?.ref || !n.attributes || byRef.has(n.ref) || (n.parent && !byRef.has(n.parent))) return result;
        byRef.set(n.ref,n);
        if (!children.has(n.parent)) children.set(n.parent,[]);
        children.get(n.parent).push(n);
    }
    function parents(node) {
        const path=[];
        for (let p=byRef.get(node.parent);p;p=byRef.get(p.parent)) path.push(p);
        return path;
    }
    const content=dialogContent(nodes), dialog=activeDialog(nodes);
    if (content && !content.size) return result;
    const modal=dialog && {...scope(dialog),type:"Dialog"};
    function ownerAt(point) {
        const hits=hitsAt(nodes,point);
        if (!hits.length) return;
        const path=[hits[0],...parents(hits[0])];
        const controls=hits.filter(n=>n.pressable || n.editable);
        const owner=controls[0];
        if (!owner || owner===dialog || path.some(blocked) || !sameWindow(owner,hits[0]) ||
            controls.some(n=>!path.includes(n)) ||
            (content && !content.has(owner))) return;
        if (owner.type==="Button" && controls[1]?.pressTarget?.indicatorRef===owner.ref) return controls[1];
        return owner;
    }
    const original=ownerAt(input);
    // Repeated rows usually share their selector failures as well. Cache
    // negative lookups without retaining a second copy of the node tree.
    const resolved=new Map();
    function match(target,attrs,within) {
        const locator={...scope(target),type:target.type,...attrs,...(within && {within})};
        const key=JSON.stringify(locator);
        if (!resolved.has(key)) {
            const matches=selectNodes(nodes,locator);
            resolved.set(key,matches.length===1 ? matches[0] : null);
        }
        if (resolved.get(key)===target) return locator;
    }
    function direct(node,path) {
        const options=identity(node);
        for (const attrs of options) {
            const locator=match(node,attrs,modal);
            if (locator) return locator;
        }
        // A named container can disambiguate two identical actions. With
        // only a type under that container we require an explicit user pick.
        if (!options.length && !fields.some(k=>node.attributes[k]) && node.attributes.clickable)
            options.push({clickable:true});
        for (const p of path) {
            if (p===dialog || !sameWindow(p,node)) break;
            if (!safeControl(p)) continue;
            for (const name of identity(p)) {
                const within={...scope(p),type:p.type,...name,...(modal && {within:modal})};
                for (const attrs of options) {
                    const locator=match(node,attrs,within);
                    if (locator) return locator;
                }
            }
        }
    }

    function caption(node) {
        if (node.pressTarget) {
            const target=buttonLabelTarget(nodes,node);
            if (target.node && safe(target.locator.text)) return target;
            return;
        }
        // Custom clickable layouts may expose their entire name on a single
        // descendant. Never infer ownership across a second action or input.
        if (!node.attributes.clickable || fields.some(k=>node.attributes[k])) return;
        const pending=[...(children.get(node.ref)||[])];
        let label;
        while (pending.length) {
            const child=pending.pop();
            if (blocked(child) || child.pressable || child.scrollable || child.type==="Button" ||
                !sameWindow(node,child)) return;
            if (child.text) {
                if (label || child.type!=="Text" || !safe(child.text)) return;
                label=child;
            }
            pending.push(...(children.get(child.ref)||[]));
        }
        if (!usable(label?.bounds) || label.bounds.left<node.bounds.left || label.bounds.right>node.bounds.right ||
            label.bounds.top<node.bounds.top || label.bounds.bottom>node.bounds.bottom ||
            ownerAt(center(label.bounds))!==node) return;
        const within={...scope(node),type:node.type,clickable:true,...(modal && {within:modal})};
        const locator=match(label,{text:label.text},within);
        if (locator) return {node:label,locator};
    }

    // Work near the original touch first. Bound the number of full-page
    // uniqueness and hit checks on long lists, never truncate the match set.
    const distance=b=>Math.max(b.left-input.x,0,input.x-b.right)+Math.max(b.top-input.y,0,input.y-b.bottom);
    const candidates=nodes.filter(n=>n.pressable && n.type && n.type!=="Dialog" && !blocked(n) && usable(n.bounds) &&
        (!content || content.has(n)) && (!original || sameWindow(n,original)))
        .sort((a,b)=>distance(a.bounds)-distance(b.bounds));
    let exact;
    for (const owner of candidates.slice(0,64)) {
        const path=parents(owner);
        if (path.some(blocked) || !safeControl(owner)) continue;
        if (owner.type==="Button" && path.some(p=>p.type==="Row" && p.pressTarget && p.attributes.checkable)) continue;
        const title=caption(owner);
        if (owner.pressTarget && !title) continue;
        const locator=title?.locator || direct(owner,path);
        if (!locator || (!title && !canPressDirect(page,owner))) continue;
        const anchor=labelOf(locator.within || {});
        const label=title?.node.text || owner.text || labelOf(locator) || anchor;
        if (!label) continue;
        const ambiguousRadio=title && owner.type==="Row" && !owner.pressTarget?.indicatorRef &&
            owner.attributes.checkable;
        const bounds=ambiguousRadio ? title.node.bounds : owner.bounds;
        const id="c"+result.choices.length;
        const detail=[owner.type,anchor].filter(x=>x && x!==label).join(" · ");
        result.choices.push({id,label,detail,bounds:{...bounds},locator});
        if (owner===original) {
            result.recommended=id;
            if (owner.bundle && owner.visible===true && labelOf(locator) &&
                !highImpact.test([label,anchor,...fields.map(k=>owner.attributes[k])].join(" ")))
                exact=id;
        } else if (!result.recommended && ambiguousRadio && original?.type==="Button" &&
            !fields.some(k=>original.attributes[k]) && !original.attributes.longClickable &&
            !original.attributes.checkable && parents(original).includes(owner)) {
            // Slight layout differences can break radio grouping. Let the user
            // opt in to the scoped caption without merging actions silently.
            result.recommended=id;
        }
    }
    if (exact && choiceAt(result.choices,input)?.id===exact) result.automatic=exact;
    return result;
}

module.exports={recordingChoices,choiceAt};

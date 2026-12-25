"use strict";

const {ancestors,hitsAt,selectNodes,suggestLocator,activeDialog,dialogContent} = typeof module === "object" && module.exports ?
    require("./elementsLocator") : globalThis.harmonyElementLocators;

function buttonLabelTarget(nodes, owner) {
    const {locator}=owner.pressTarget;
    if (!locator) return {issue:"recordingPickControl"};
    const matches=selectNodes(nodes,locator);
    const node=matches[0];
    if (matches.length!==1 || node.ref!==owner.pressTarget.ref) return {issue:"recordingPickControl"};
    // Replay taps the label center, which may differ from the original tap.
    const b=node.bounds;
    const hits=hitsAt(nodes,{x:Math.trunc((b.left+b.right)/2),y:Math.trunc((b.top+b.bottom)/2)});
    const path=new Set([node,...ancestors(nodes,node)]);
    if (!path.has(owner) || !hits.includes(owner) || !path.has(hits[0]) ||
        hits.some(n=>(n.pressable || n.editable) && !path.has(n)) ||
        [...path].some(n=>n.attributes.enabled===false || n.visible===false)) return {issue:"recordingPickControl"};
    return {node,locator,owner};
}

function controlTarget(page, command, point) {
    if (!page?.complete) return {issue:"recordingIncompleteTree"};
    const {nodes} = page;
    let node;
    if (command === "fill") {
        const focused = nodes.filter(item=>item.visible !== false && item.editable && item.attributes.focused === true);
        if (focused.length !== 1 || !focused[0].id) return {issue:"recordingFocusInput"};
        [node] = focused;
    } else {
        const hits = hitsAt(nodes,point);
        const leaf = hits[0];
        if (!leaf) return {issue:command === "scroll" ? "recordingScrollControl" : "recordingNoControl"};
        const path = new Set([leaf,...ancestors(nodes,leaf)]);
        const eligible = hits.filter(item=>command === "scroll" ? item.scrollable : item.pressable || item.editable);
        // A tap on a label can target its button, but two overlapping sibling controls are ambiguous.
        if (eligible.some(item=>!path.has(item))) return {issue:"recordingOverlap"};
        node = eligible[0];
        if (!node || node.type==="Dialog") return {issue:command === "scroll" ? "recordingScrollControl" : "recordingNoControl"};
        if (command==="press" && node.type==="Button" && node.ref && eligible[1]?.pressTarget?.indicatorRef===node.ref) {
            if ([...path].some(n=>n.attributes.enabled===false || n.visible===false)) return {issue:"recordingPickControl"};
            node=eligible[1];
        }
        if (command==="press" && [...path].some(n=>n.type==="Dialog") &&
            !node.pressTarget && !node.id && !node.text && !node.attributes.hint && !node.attributes.description)
            return {issue:"recordingPickControl"};
    }
    const content=dialogContent(nodes);
    if (content && !content.has(node)) return {issue:"recordingOverlap"};
    if (command==="press" && node.pressTarget) return buttonLabelTarget(nodes,node);
    const locator = suggestLocator(nodes,node);
    const matches = locator ? selectNodes(nodes,locator) : [];
    if (matches.length !== 1 || matches[0] !== node) return {issue:"recordingPickControl"};
    return {node,locator,owner:node};
}

// The inspector keeps the exact picked node for copy and watch. Only a press
// may use an enclosing control, and only if both tap centers agree on its owner.
function indirectPress(page, source) {
    if (!page?.complete || !source?.bounds || source.editable || source.scrollable) return;
    const path = [source,...ancestors(page.nodes,source).reverse()];
    let owner = path.find(n=>n.pressable || n.editable || n.scrollable || n.type==="Button");
    if (owner?.ref && owner.type==="Button")
        owner=path.find(n=>n.pressTarget?.indicatorRef===owner.ref) || owner;
    if (!owner?.pressable || owner.editable || owner.scrollable || !owner.bounds ||
        (owner===source && !owner.pressTarget) ||
        path.some(n=>n.visible===false || n.attributes.enabled===false)) return;
    for (const item of path) {
        if (item===owner) break;
        if (item.bundle!==owner.bundle || item.attributes.hostWindowId!==owner.attributes.hostWindowId ||
            item.attributes.displayId!==owner.attributes.displayId) return;
    }
    const b=source.bounds, box=owner.bounds;
    if (b.left>=b.right || b.top>=b.bottom || b.left<box.left || b.top<box.top ||
        b.right>box.right || b.bottom>box.bottom) return;
    const center = r=>({x:Math.trunc((r.left+r.right)/2),y:Math.trunc((r.top+r.bottom)/2)});
    const target = controlTarget(page,"press",center(b));
    if (target.owner!==owner) return;
    const {locator} = target;
    if (!(locator.id || locator.text || locator.description || locator.hint)) return;
    // buttonLabelTarget already verifies the center of the scoped label.
    if (!owner.pressTarget && !canPressDirect(page,owner)) return;
    return target;
}

// A unique locator may still resolve to a control behind a dialog. Validate
// the center independently of the selector, including hand-written locators.
function canPressDirect(page,node) {
    if (!page || !node?.pressable || node.type==="Dialog") return false;
    if (node.type==="Button" && node.ref && ancestors(page.nodes,node).some(n=>n.pressTarget?.indicatorRef===node.ref))
        return false;
    const content=dialogContent(page.nodes);
    if (content && !content.has(node)) return false;
    const disabled = n=>n.visible===false || n.attributes?.enabled===false;
    if (disabled(node)) return false;
    const b=node.bounds;
    // Legacy ref-only observations do not carry geometry or tree quality.
    // Creating a workflow step still requires a complete snapshot at the caller.
    if (!b) return !activeDialog(page.nodes) && !ancestors(page.nodes,node).some(disabled);
    if (!page.complete) return false;
    const hits=hitsAt(page.nodes,{x:Math.trunc((b.left+b.right)/2),y:Math.trunc((b.top+b.bottom)/2)});
    const leaf=hits[0];
    if (!leaf) return false;
    const path=new Set([leaf,...ancestors(page.nodes,leaf)]);
    const interactive=hits.filter(n=>n.pressable || n.editable);
    return interactive[0]===node && interactive.every(n=>path.has(n)) && ![...path].some(disabled);
}

const pressTargets = {buttonLabelTarget,controlTarget,indirectPress,canPressDirect};
if (typeof module === "object" && module.exports) module.exports = pressTargets;
else globalThis.harmonyPressTargets = pressTargets;

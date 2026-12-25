// Field names and literal comparisons follow harmony_agent.observation.select_nodes.
const flags = new Set(["enabled","visible","clickable","longClickable","checkable","checked","selected","focused","scrollable","editable"]);
const fields = new Set([...flags,"bundleName","abilityName","pagePath","hostWindowId","displayId","id","key","text","originalText","type","hint","description","value","accessibilityId","uniqueId","textPrefix"]);
const aliases = {app:"bundleName",window:"hostWindowId",windowId:"hostWindowId",display:"displayId"};

function parseLocator(input) {
    const object = typeof input === "string" ? JSON.parse(input) : input;
    if (!object || typeof object !== "object" || Array.isArray(object) || !Object.keys(object).length)
        throw Error("object");
    const parsed = {};
    for (const [key, value] of Object.entries(object)) {
        const field = Object.hasOwn(aliases,key) ? aliases[key] : key;
        if (Object.hasOwn(parsed, field)) throw Error(key);
        if (field === "within") { parsed.within = parseLocator(value); continue; }
        if (!fields.has(field) || field === "textPrefix" && !value ||
            (flags.has(field) ? typeof value !== "boolean" : typeof value !== "string")) throw Error(key);
        parsed[field] = value;
    }
    return parsed;
}

// Locators are parsed before use. Reordering their JSON fields does not change a watch.
const locatorKeys = [...fields, "within"];
function watchFor(watches, locator, property) {
    const key = JSON.stringify(locator,locatorKeys);
    return watches?.find(watch=>watch.property === property && JSON.stringify(watch.locator,locatorKeys) === key);
}

function selectNodes(nodes, locator) {
    const {within, ...tests} = locator;
    const predicates = Object.entries(tests);
    const local = nodes.filter(node => predicates.every(([field,value]) => field === "textPrefix" ?
        node.attributes?.text?.startsWith(value) : node.attributes?.[field] === value));
    if (!within) return local;
    const scopes = new Set(selectNodes(nodes, within).map(n => n.ref));
    const parents = new Map(nodes.map(n => [n.ref, n.parent]));
    return local.filter(n => {
        for (let ref = n.parent; ref; ref = parents.get(ref)) if (scopes.has(ref)) return true;
        return false;
    });
}

function ancestors(nodes, node) {
    const parents = new Map(nodes.map(n => [n.ref,n]));
    const chain = [];
    for (let parent=parents.get(node?.parent); parent; parent=parents.get(parent.parent)) chain.unshift(parent);
    return chain;
}

function suggestLocator(nodes, node) {
    if (node.selector && selectNodes(nodes,node.selector).length === 1) return node.selector;
    const attrs = node.attributes || {};
    const scope = attrs.bundleName ? {bundleName:attrs.bundleName} : {};
    const candidates = [];
    for (const field of ["id","description","hint","text"]) if (attrs[field]) {
        candidates.push({...scope,[field]:attrs[field],...(field !== "id" && attrs.type && {type:attrs.type})});
    }
    if (!candidates.length && attrs.type) candidates.push({...scope,type:attrs.type});
    for (const target of candidates) if (selectNodes(nodes,target).length === 1) return target;
    for (const parent of ancestors(nodes,node).reverse()) {
        if (!parent.selector) continue;
        for (const target of candidates) {
            const scoped = {...target,within:parent.selector};
            if (selectNodes(nodes,scoped).length === 1) return scoped;
        }
    }
    return candidates[0];
}

function visibleDialog(n) {
    return n.type==="Dialog" && n.visible!==false && n.attributes?.visible!==false;
}

function activeDialog(nodes) {
    const dialogs=nodes.filter(visibleDialog);
    if (dialogs.length!==1) return;
    const [dialog]=dialogs, b=dialog.bounds;
    if (dialog.ref && b && b.right>b.left && b.bottom>b.top) return dialog;
}

function dialogSurface(n, parent, dialog, children) {
    const a=n.attributes || n;
    return n.type==="Column" && parent?.type==="Stack" && (n.pressable || a.clickable) && !n.editable && !n.scrollable &&
        !n.id && !n.text && !a.description && !a.hint && !children.has(n.ref) &&
        ["left","top","right","bottom"].every(k=>n.bounds?.[k]===dialog.bounds[k]);
}

// Return the eligible subtree for a raw observation or a projected page. No
// modal means no filter. Competing or unbounded dialogs have no safe targets.
function dialogContent(nodes) {
    if (!nodes.some(visibleDialog)) return;
    const dialog=activeDialog(nodes), content=new Set();
    if (!dialog) return content;
    const children=new Map(), scope=dialog.attributes || dialog;
    for (const node of nodes) {
        if (!node.parent || node.visible===false || node.attributes?.visible===false) continue;
        if (!children.has(node.parent)) children.set(node.parent,[]);
        children.get(node.parent).push(node);
    }
    const pending=[dialog];
    while (pending.length) {
        const parent=pending.pop();
        for (const node of children.get(parent.ref) || []) {
            const a=node.attributes || node;
            if (node===dialog || content.has(node) || a.bundleName!==scope.bundleName ||
                a.hostWindowId!==scope.hostWindowId || a.displayId!==scope.displayId ||
                dialogSurface(node,parent,dialog,children)) continue;
            content.add(node);
            pending.push(node);
        }
    }
    return content;
}

// ArkUI can leave the page visible behind a modal. Keep competing windows
// and real controls in the dialog, including same-size interactive siblings.
function dialogHits(nodes, hits, dialog) {
    const all=new Map(nodes.map(n=>[n.ref,n]));
    const children=new Set(nodes.map(n=>n.parent));
    const scope=n=>n.bundle===dialog.bundle && n.attributes?.hostWindowId===dialog.attributes?.hostWindowId &&
        n.attributes?.displayId===dialog.attributes?.displayId;
    const inside=n=>{
        for (let p=n;p;p=all.get(p.parent)) if (p===dialog) return true;
        return false;
    };
    const index=nodes.indexOf(dialog);
    return hits.filter(n=>{
        if (!scope(n)) return true;
        if (!inside(n)) return nodes.indexOf(n)>index;
        // The first child of this Stack is an empty full-screen dismiss
        // surface. Its later sibling contains the actual dialog content.
        const stack=all.get(n.parent);
        if (!dialogSurface(n,stack,dialog,children)) return true;
        return !hits.some(other=>other.parent===stack.ref && scope(other) && children.has(other.ref) &&
            nodes.indexOf(other)>nodes.indexOf(n));
    });
}

function hitsAt(nodes, point) {
    const hits=nodes.map((node,index) => ({node,index})).filter(({node})=>{
        const b=node.bounds;
        return b && node.attributes?.visible !== false && point.x>=b.left && point.y>=b.top && point.x<b.right && point.y<b.bottom;
    }).sort((a,b)=>{
        const size=n=>(n.bounds.right-n.bounds.left)*(n.bounds.bottom-n.bounds.top);
        return size(a.node)-size(b.node) || b.index-a.index;
    }).map(hit=>hit.node);
    const dialog=activeDialog(hits);
    return dialog ? dialogHits(nodes,hits,dialog) : hits;
}

// Shared by the extension host (CommonJS) and the sandboxed webview (module).
const elementLocators = {parseLocator, selectNodes, ancestors, suggestLocator, hitsAt, watchFor, activeDialog, dialogContent};
if (typeof module === "object" && module.exports) module.exports = elementLocators;
else globalThis.harmonyElementLocators = elementLocators;

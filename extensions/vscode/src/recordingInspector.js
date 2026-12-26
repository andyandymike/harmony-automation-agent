"use strict";

const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const {hdcExecutable}=require("./deviceRecorder");

const execute=promisify(execFile);
const maxBytes=2*1024*1024;
const windowNumber=/^\d{1,10}$/;

// Only query a window already reported by a complete native observation.
// Never take a window, device, bundle, or command from the webview.
function inspectorWindow(page) {
    if (!page?.frameId || !page.complete || page.truncated) return;
    const roots=page.nodes.filter(n=>n.type==="root" && n.visible===true);
    if (roots.length!==1) return;
    const {attributes:a,bundle}=roots[0];
    const id=String(a?.hostWindowId);
    if (!windowNumber.test(id) || a?.focused!==true || String(a.displayId)!=="0" ||
        !bundle || bundle==="com.ohos.sceneboard") return;
    return {id,bundle,dialog:page.nodes.some(n=>n.type==="Dialog" && n.visible!==false)};
}

async function readInspector({hdcPath,device,id,signal}) {
    if (!windowNumber.test(id) || !device) return;
    const command="hidumper -s WindowManagerService -a '-w "+id+" -inspector'";
    const {stdout}=await execute(hdcExecutable(hdcPath),["-t",device,"shell",command],
        {encoding:"utf8",windowsHide:true,timeout:900,maxBuffer:maxBytes,signal});
    return stdout;
}

// No text, attributes, selectors or refs leave this parser. Inspector trees
// include inactive navigation pages and omit some accessibility properties.
// In particular, checked and enabled cannot be inferred from their output.
function inspectorGeometry(text,{id,bundle,width,height}) {
    if (!text || text.length>maxBytes) return;
    const first=text.indexOf("|-> ");
    if (first<0) return;
    const header=text.slice(0,first);
    if (header.match(/^[ \t]*WinId:\s*(\d+)\s*$/m)?.[1]!==id ||
        header.match(/^[ \t]*bundleName:\s*(\S+)\s*$/m)?.[1]!==bundle ||
        !/^[ \t]*DisplayId:\s*0\s*$/m.test(header) || !/^[ \t]*IsVisible:\s*true\s*$/m.test(header) ||
        /^[ \t]*isPrivacyMode:\s*(true|1)\s*$/m.test(header)) return;
    const nodes=[],stack=[];
    let node,dialog;
    for (const line of text.split("\n")) {
        const start=/^(\s*)\|-> (\S+) childSize:(\d+)\s*$/.exec(line);
        if (start) {
            const depth=start[1].length;
            while (stack.length && stack.at(-1).depth>=depth) stack.pop();
            const parent=stack.at(-1);
            if ((!parent && (nodes.length || start[2]!=="root")) || stack.length>128 || nodes.length>=5000) return;
            if (parent) parent.remaining--;
            node={depth,parent,type:start[2],remaining:Number(start[3])};
            stack.push(node);
            nodes.push(node);
            continue;
        }
        if (!node) continue;
        const prop=/^(?:\s*\|)?\s*(top|left|width|height|visible|clickable):\s*(-?\d+(?:\.\d+)?)\s*$/.exec(line);
        if (!prop) continue;
        if (Object.hasOwn(node,prop[1])) return;
        node[prop[1]]=Number(prop[2]);
    }
    if (!nodes.length) return;
    const boxes=[];
    for (const n of nodes) {
        if (n.remaining!==0 || n.visible==null || n.clickable==null) return;
        n.active=Boolean(n.visible===1 && (!n.parent || n.parent.active));
        if (!n.active) continue;
        if (n.type==="Dialog") {
            if (dialog) return;
            dialog=n;
        }
        n.modal=n===dialog || !!n.parent?.modal;
        if (n.clickable!==1 || n.type==="Dialog") continue;
        const bounds={left:Math.floor(n.left),top:Math.floor(n.top),
            right:Math.ceil(n.left+n.width),bottom:Math.ceil(n.top+n.height)};
        const {left,top,right,bottom}=bounds;
        if (!(left>=0 && top>=0 && right>left && bottom>top && right<=width && bottom<=height)) continue;
        if (right-left===width && bottom-top>height*.8) continue;
        boxes.push({bounds,modal:n.modal});
    }
    return {dialog:Boolean(dialog),boxes:boxes.filter(b=>b.modal===Boolean(dialog)).map(b=>b.bounds)};
}

function outline(scene,target,point,previous) {
    if (!scene) return;
    const hits=scene.boxes.filter(b=>point.x>=b.left && point.x<b.right && point.y>=b.top && point.y<b.bottom);
    // A newly opened dialog invalidates the old highlight even if the
    // background has an identical button at the same coordinates.
    if (scene.dialog!==target.dialog) return {status:"changed"};
    if (hits.length!==1) return;
    const [bounds]=hits;
    if (previous && Object.keys(bounds).some(k=>Math.abs(previous[k]-bounds[k])>1))
        return {status:"changed"};
    return {status:"candidate",bounds};
}

// One bounded read per image, shared across mouse positions. A new image
// never queues behind a slow reader. A device without Inspector backs off.
class RecordingInspector {
    constructor(read=readInspector) {this.read=read;}
    cancel() {
        this.sample?.controller.abort();
        this.sample=undefined;
        this.nextRead=0;
    }
    lookup({page,feed,hdcPath,point,previous}) {
        const window=inspectorWindow(page);
        if (!window) return;
        const {device,epoch,geometry,imageId,width,height}=feed;
        const frameId=page.frameId,now=performance.now();
        let sample=this.sample;
        if (sample && sample.device===device && sample.epoch===epoch && sample.geometry===geometry &&
            sample.imageId===imageId && sample.frameId===frameId) {
            if (now-sample.at>1000) return;
        } else {
            if (sample?.busy || now<this.nextRead) return;
            this.nextRead=now+400;
            const controller=new AbortController();
            sample=this.sample={device,epoch,geometry,imageId,frameId,at:now,controller,busy:true};
            sample.result=Promise.resolve().then(async()=>{
                if (controller.signal.aborted) return;
                const raw=await this.read({device,id:window.id,hdcPath,signal:controller.signal});
                return inspectorGeometry(raw,{...window,width,height});
            }).catch(()=>undefined).then(scene=>{
                sample.busy=false;
                if (this.sample!==sample) return;
                if (!scene) this.nextRead=performance.now()+30000;
                return scene;
            });
        }
        return sample.result.then(scene=>{
            if (this.sample===sample && performance.now()-sample.at<=1000) return outline(scene,window,point,previous);
        });
    }
}

module.exports={RecordingInspector,inspectorGeometry};

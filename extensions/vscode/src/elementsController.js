"use strict";

const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { pageView } = require("./model");
const { parseLocator, selectNodes, watchFor } = require("../media/elementsLocator");
const { indirectPress, canPressDirect } = require("../media/pressTarget");
const properties = ["text","visible","enabled","checked","selected","focused"];
const phoneReady = state => state.device && !state.deviceDisconnected && (!state.devices || state.devices.includes(state.device));

class ElementsController {
    constructor(bench, vscode) {
        this.bench = bench;
        this.vscode = vscode;
        this.picking = true;
        this.view = bench.state.elements = {picking:true, watches:[], steps:bench.context.workspaceState.get("elements.steps",[])};
    }

    canReuseSnapshot() {
        const b = this.bench;
        return Boolean(phoneReady(b.state) && b.state.page?.elements && this.snapshot?.page === b.state.page && this.device === b.state.device &&
            this.snapshot.screenRevision === b.livePanel?.screenRevision && this.view.picture?.src);
    }

    invalidateSnapshot() {
        this.clearPreview();
        this.view.copied = this.view.copiedSelection = undefined;
        this.lastPage = this.snapshot = this.view.picture = undefined;
    }

    clearPreview() {
        const file=this.preview;
        if (!file) return;
        this.preview=undefined;
        this.lastPage=this.snapshot=this.view.picture=undefined;
        return fs.unlink(file).catch(()=>{});
    }

    async previewPicture(page,live) {
        const b=this.bench;
        const current=()=>b.livePanel===live && live.panel.visible && b.state.page===page &&
            b.state.device===this.device && phoneReady(b.state) && b.connectionPhase==="snapshot";
        const image=await live.inspectorImage(b.state.device);
        if (!image || !current()) return;
        const capturedAt=new Date().toISOString();
        // Only the active picker needs this image. It is not case evidence.
        await fs.mkdir(b.previewDir,{recursive:true,mode:0o700});
        const file=path.join(b.previewDir,randomUUID()+".jpeg");
        await fs.writeFile(file,image.data,{flag:"wx",mode:0o600});
        const src=current() && b.image(file,b.previewDir);
        if (!src) {
            await fs.unlink(file).catch(()=>{});
            return;
        }
        this.preview=file;
        return {src,capturedAt,frameId:page.frameId};
    }

    async picture(page) {
        const b = this.bench;
        const capture = () => b.agent.call("screenshot",{session:b.session});
        const image = await (b.livePanel ? b.livePanel.withDeviceOperation(capture) : capture());
        return {src:b.image(image.path),capturedAt:image.capturedAt,frameId:page.frameId};
    }

    async sync() {
        const b = this.bench, view = this.view, page = b.state.page;
        view.picking = this.picking;
        if (this.device !== b.state.device) {
            this.device = b.state.device;
            view.watches = [];
            this.removedWatches = view.undoUnwatch = undefined;
            this.invalidateSnapshot();
        }
        if ((b.state.tool ?? b.state.mode) !== "inspect" || !phoneReady(b.state) || !page?.elements || page === this.lastPage) return;
        this.lastPage = page;
        const changes = [];
        for (const watch of view.watches) {
            const nodes = selectNodes(page.nodes, watch.locator);
            const value = nodes.length === 1 && nodes[0].attributes[watch.property];
            const result = !page.complete ? {state:"partial"} : nodes.length !== 1 ?
                {state:"matches",count:nodes.length} : value == null ? {state:"unknown"} : {state:"value",value};
            if (JSON.stringify(result) === JSON.stringify(watch.current)) continue;
            const entry = {frameId:page.frameId,time:page.capturedAt,previous:watch.current,current:result};
            changes.push(entry);
            watch.history.unshift(entry);
            watch.history.length = Math.min(watch.history.length,20);
            watch.current = result;
        }
        if (this.picking || changes.length) {
            if (this.preview) {
                this.clearPreview();
                this.lastPage=page;
            }
            let picture;
            const live=b.livePanel;
            if (b.connectionPhase==="controls" && this.picking && live) {
                b.inspectorPhase="snapshot";
                b.publish();
                if (!changes.length) picture=await this.previewPicture(page,live).catch(()=>undefined);
                if (b.livePanel!==live || !live.panel.visible || b.state.page!==page || b.state.tool!=="inspect" ||
                    b.state.device!==this.device || !phoneReady(b.state)) {
                    if (this.lastPage===page) this.invalidateSnapshot();
                    return;
                }
            }
            picture ??= await this.picture(page);
            const screenRevision = live?.screenRevision;
            if (this.picking) {
                view.picture = picture;
                this.snapshot = {page, screenRevision};
            }
            for (const entry of changes) entry.picture = picture;
        }
    }

    async handle(message) {
        const b = this.bench, v = this.vscode, state = b.state, view = this.view;
        if ((state.tool ?? state.mode) !== "inspect" || !state.device) return;
        if (["elementMode","elementSample"].includes(message.type) && !phoneReady(state)) return;
        if (state.draft && ["elementStep","elementRemove","elementRemoveSelected","elementUndoRemoval","elementSave"].includes(message.type)) {
            const zh=/^zh/i.test(b.language);
            throw new Error(state.recording ?
                (zh ? "正在录制。请先结束录制并处理草稿，再编辑元素流程。" : "Stop and review the recording before editing this workflow.") :
                (zh ? "请先保存或放弃录制草稿，再编辑元素流程。" : "Save or discard the recording draft before editing this workflow."));
        }
        if (message.type === "elementMode") {
            if (this.picking === (message.picking === true)) return;
            this.picking = view.picking = message.picking === true;
            if (this.picking && !this.canReuseSnapshot()) {
                await b.observe();
            }
            return;
        }
        if (message.type === "elementSample") {
            if (!this.picking && view.watches.length) {
                const result = await b.agent.call("start",{session:b.session,device:state.device,max_nodes:5000,compact:false});
                state.page = pageView(result.observation,{elements:true});
            }
            return;
        }
        if (message.type === "elementUnwatch" || message.type === "elementUnwatchSelected") {
            const ids=new Set(message.type==="elementUnwatch" ? [message.id] : Array.isArray(message.ids) ? message.ids : []);
            const removed=view.watches.map((watch,index)=>({watch,index})).filter(({watch})=>ids.has(watch.id));
            if (!removed.length) return;
            // Keep just one undo group locally. History may contain large snapshots.
            this.removedWatches = removed;
            view.undoUnwatch = randomUUID();
            view.watches=view.watches.filter(watch=>!ids.has(watch.id));
            return;
        }
        if (message.type === "elementUndoUnwatch") {
            if (!this.removedWatches || message.id !== view.undoUnwatch || this.device !== state.device) return;
            for (const {watch,index} of this.removedWatches) view.watches.splice(index,0,watch);
            this.removedWatches = view.undoUnwatch = undefined;
            return;
        }
        if (["elementRemove","elementRemoveSelected","elementUndoRemoval"].includes(message.type)) {
            const revision=view.stepsRevision || 0;
            if (message.type!=="elementRemove" && message.revision!==revision) return;
            const steps=[...view.steps];
            let removed;
            if (message.type==="elementUndoRemoval") {
                if (!view.removedSteps?.length) return;
                for (const {index,step} of view.removedSteps) steps.splice(index,0,step);
            } else {
                const indices=message.type==="elementRemove" ? [message.index] :
                    Array.isArray(message.indices) ? [...new Set(message.indices)] : [];
                if (!indices.length || indices.some(index=>!Number.isInteger(index) || !steps[index])) return;
                removed=indices.sort((a,b)=>a-b).map(index=>({index,step:steps[index]}));
                for (const index of indices.toReversed()) steps.splice(index,1);
            }
            await b.context.workspaceState.update("elements.steps",steps);
            Object.assign(view,{steps,removedSteps:removed,stepsRevision:revision+1});
            return;
        }
        if (message.type === "elementSave") {
            if (state.caseReview) throw new Error(b.text.stationEditFirst);
            if (!view.steps.length) return;
            const folder = v.workspace.workspaceFolders?.[0];
            const uri = await v.window.showSaveDialog({filters:{JSON:["json"]},
                defaultUri:folder && v.Uri.joinPath(folder.uri,"inspected-controls.plan.json")});
            if (!uri) return;
            await v.workspace.fs.writeFile(uri,Buffer.from(JSON.stringify({version:"1",steps:view.steps},null,2)+"\n"));
            await b.setPlan(uri);
            state.tool = "recordings";
            await b.context.workspaceState.update("elements.steps",[]);
            Object.assign(view,{steps:[],removedSteps:undefined,stepsRevision:(view.stepsRevision || 0)+1});
            return;
        }
        if (!["elementCopySelected","elementCopy","elementWatch","elementStep"].includes(message.type)) return;
        const page = state.page;
        if (!page?.elements || page.frameId !== message.frameId) throw new Error(b.text.stalePage);
        if (message.type === "elementCopySelected") {
            const refs=[...new Set(Array.isArray(message.refs) ? message.refs : [])];
            const nodes=new Map(page.nodes.map(node=>[node.ref,node]));
            if (!refs.length || refs.some(ref=>!nodes.get(ref)?.selector)) throw new Error(b.text.stalePage);
            const locators=refs.map(ref=>parseLocator(nodes.get(ref).selector));
            await v.env.clipboard.writeText(JSON.stringify(locators,null,2));
            view.copiedSelection={frameId:page.frameId,count:locators.length};
            return;
        }
        const locator = parseLocator(message.locator);
        if (message.type === "elementCopy") {
            await v.env.clipboard.writeText(JSON.stringify(locator,null,2));
            view.copied = {frameId:page.frameId,key:JSON.stringify(locator)};
            return;
        }
        const matches = selectNodes(page.nodes,locator);
        if (!page.complete || matches.length !== 1) throw new Error(b.text.uniqueTarget);
        const node=matches[0], property=message.property, value=node.attributes[property];
        if (message.type === "elementWatch") {
            if (!properties.includes(property) || value == null) throw new Error(b.text.invalidObservation);
            if (!watchFor(view.watches,locator,property)) {
                this.removedWatches = view.undoUnwatch = undefined;
                view.watches.push({id:randomUUID(),label:node.label,locator,property,current:{state:"value",value},history:[]});
            }
            return;
        }
        if (message.sourceRef!==undefined) {
            const source=page.nodes.find(item=>item.ref===message.sourceRef);
            const target=indirectPress(page,source);
            if (!target || target.node!==node || !isDeepStrictEqual(target.locator,locator)) throw new Error(b.text.chooseElement);
        } else if (!canPressDirect(page,node)) throw new Error(b.text.chooseElement);
        view.steps.push({command:"press",input:{target:locator}});
        await b.context.workspaceState.update("elements.steps",view.steps);
        view.removedSteps=undefined;
        view.stepsRevision=(view.stepsRevision || 0)+1;
    }
}

module.exports = {ElementsController};

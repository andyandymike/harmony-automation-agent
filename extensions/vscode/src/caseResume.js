"use strict";

const {createHash,randomUUID} = require("node:crypto");
const {isDeepStrictEqual} = require("node:util");
const {pageView} = require("./model");
const {canonicalLocator, observationsForStep, stepLocator} = require("./caseLocators");
const {readWorkflow, requireExecutableWorkflow} = require("./workflowFile");
const {readCaseMetadata} = require("./caseLibrary");
const {createBdd} = require("./caseBdd");
const {stepEvidence,transferPresentation} = require("./casePresentation");
const {controlTarget} = require("./controlRecording");
const {dialogContent,selectNodes} = require("../media/elementsLocator");

const lookups = new Set(["TARGET_NOT_FOUND","TARGET_AMBIGUOUS","AMBIGUOUS_TARGET"]);
const supported = new Set(["press","fill","scroll"]);

// Only the terminal command may be replaced. In particular, a failed check
// after an acknowledged action is NOT a safe place to dispatch it again.
function resumePoint(run) {
    const entry=run?.entry, step=run?.steps?.at(-1);
    if (!entry?.sourceDigest || !entry.device || entry.status!=="failed" || run.status!=="failed" || entry.cleanup==="failed" ||
        entry.source || entry.compositionTrial || entry.repairOf || entry.repairTarget || entry.resumeFrom ||
        step?.kind!=="command" || step.status!=="failed" || step.dispatched!=="no" || !supported.has(step.command) ||
        !lookups.has(step.errorCode) || !step.before) return;
    const index=Number(/^steps\[(\d+)\]$/.exec(step.path)?.[1]);
    if (!Number.isSafeInteger(index)) return;
    const prior=run.steps.slice(0,-1);
    const checks=prior.length-index;
    if (checks<0 || !prior.every((s,i)=>i<checks ?
        s.kind==="precondition" && s.status==="passed" && s.path==="preconditions["+i+"]" :
        s.kind==="command" && s.status==="completed" && s.dispatched==="acknowledged" && s.path==="steps["+(i-checks)+"]")) return;
    return {entry,step,index,commands:prior.slice(checks),checks};
}

function checkedPlan(plan,point) {
    const {step,index,commands}=point;
    if (plan?.version!=="1" || plan.format || !Array.isArray(plan.steps) || (plan.preconditions?.length || 0)!==point.checks ||
        !plan.steps.every(s=>supported.has(s.command) || ["open","back","deviceGesture"].includes(s.command)) ||
        commands.some((s,i)=>s.command!==plan.steps[i]?.command) || plan.steps[index]?.command!==step.command) return;
    const target=canonicalLocator(plan.steps[index].input?.target);
    return target?.bundleName && target;
}

// Keep only controls corroborated by both the failure frame and the current
// screen. Never pass a raw node ref, input value or client-supplied locator.
function replacements(observation, operation, app) {
    if (observation?.quality?.complete!==true || observation.quality.truncated || !Array.isArray(observation.nodes)) return [];
    const page=pageView(observation,{elements:true}), modal=dialogContent(page.nodes);
    const {choices}=observationsForStep(stepLocator(operation),[{...page,source:"live"}]);
    const result=[];
    for (const {selector,bounds} of choices) {
        if (selector.bundleName!==app || !bounds) continue;
        const matches=selectNodes(page.nodes,selector), node=matches[0];
        if (matches.length!==1 || !node.type || modal && !modal.has(node)) continue;
        let reliable=selector;
        if (operation.command==="fill") {
            if (!selector.id || !node.editable) continue;
        } else {
            const center={x:Math.trunc((bounds.left+bounds.right)/2),y:Math.trunc((bounds.top+bounds.bottom)/2)};
            const hit=controlTarget(page,operation.command,center);
            if (hit.node!==node) continue;
            if (selector.key || selector.accessibilityId) reliable=hit.locator;
        }
        if (reliable?.bundleName!==app || !(reliable.id || reliable.text || reliable.hint || reliable.description)) continue;
        const attr=node.attributes;
        const label=stepEvidence({control:(!node.editable && node.text) || attr.description || attr.hint || node.id})?.control;
        if (!label || /pass(?:word|code)|secret|token|密码|口令|验证码/i.test(JSON.stringify(reliable))) continue;
        const target={...reliable,type:node.type};
        if (attr.pagePath && !/[?#]/.test(attr.pagePath)) target.pagePath=attr.pagePath;
        result.push({label,target,bounds,window:attr.hostWindowId,display:attr.displayId,modal:Boolean(modal),
            ability:attr.abilityName,route:attr.pagePath});
    }
    return result;
}

class CaseResume {
    constructor(repair) {
        this.repair=repair;
        this.b=repair.b;
    }

    point(run) {
        const state=this.b.state;
        if (!run?.entry?.id || state.run!==run || state.runs?.[0]?.id!==run.entry.id ||
            state.mode!=="run" || state.tool!=="recordings" || state.draft || state.caseReview ||
            state.planSummary?.controlFlow?.length || state.planSummary?.scenarioName || state.planSummary?.ruleSteps ||
            state.compositionStale || state.caseBdd?.steps?.some(item=>item.reference || item.branches) ||
            state.deviceDisconnected || state.device!==run.entry.device || !state.devices?.includes(state.device) ||
            state.plan?.uri!==run.entry.plan?.uri || state.planDigest!==run.entry.sourceDigest) return;
        return resumePoint(run);
    }

    view(run) {
        if (run?.entry?.id && run.entry.id===this.finished?.trial && run.entry.sourceDigest===this.b.state.planDigest)
            return {trial:run.entry.id};
        const point=this.point(run);
        if (!point) return;
        const pending=this.pending?.run===run && this.pending;
        return {id:point.entry.id,step:point.index+1,...(pending && {
            token:pending.token,label:pending.selection.label,remaining:pending.remaining,
        })};
    }

    async document(point) {
        const {entry}=point,b=this.b;
        const doc=await this.repair.source(entry);
        const source=doc.getText(), file=readWorkflow(source);
        requireExecutableWorkflow(file,b.language);
        const metadata=await readCaseMetadata(doc.uri);
        const target=checkedPlan(file.plan,point);
        if (!target || metadata?.composition || file.scenario || b.networks.bindings[entry.plan.uri] ||
            await b.networks.scenarioForRun?.(entry.id))
            throw new Error(this.repair.word("Continue requires a linear workbench recording with app-scoped controls and no rule group.",
                "从中断处继续适用于按顺序执行、控件包含应用标识且未绑定规则组的工作台录制用例。"));
        return {doc,source,metadata,plan:file.plan,target};
    }

    // executePlan reopens the document and resolves the runtime asynchronously.
    // Revalidate the original immediately before creating a new run.
    requireOriginal(resume,selected,document,contents,metadata) {
        const point=this.point(this.b.state.run);
        if (!point || point.entry.id!==resume.id || point.index+1!==resume.step || selected.uri!==point.entry.plan.uri ||
            document.getText()!==contents || createHash("sha256").update(contents).digest("hex")!==point.entry.sourceDigest ||
            metadata?.composition || this.b.networks.bindings[selected.uri])
            throw new Error(this.repair.word("The case or device changed. Check the original run before continuing.",
                "用例或设备已变更。请核对原运行记录后再继续。"));
    }

    async handle({id,phase,ref}) {
        const b=this.b, run=b.state.run, w=this.repair.word.bind(this.repair);
        if (!run?.entry?.id || id!==run.entry.id || b.state.draft || b.state.caseReview) return;
        if (phase==="draft" && this.finished?.trial===id) {
            const {point,target}=this.finished;
            const {doc,source,metadata,plan}=await this.document(point);
            const corrected=structuredClone(plan);
            corrected.steps[point.index].input.target=target;
            return b.caseAuthoring.beginRepair({doc,metadata,source,plan:corrected,entry:point.entry,
                presentation:transferPresentation(plan,corrected,metadata?.presentation)});
        }
        const point=this.point(run);
        if (!point) return;
        const pending=this.pending;
        this.pending=undefined;
        const pick=phase==="choose";
        if (!pick && !(phase==="continue" && pending?.run===run && pending.token===ref)) return;
        const {entry,index,step}=point, signal=b.actionController.signal;
        const {target,plan}=await this.document(point);
        const operation=plan.steps[index];
        const previous=pick && await b.reportAgent(entry).call("inspect",
            {run_id:id,frame_id:step.before,max_nodes:5000,compact:false},{signal});
        const live=await b.readRepairObservation(entry.device,signal);
        const options=replacements(live,operation,target.bundleName);
        const changed=()=>new Error(w("No matching control on the current page. Check the device and choose again.",
            "当前页面无法核对该控件。请确认手机仍停在失败页面，再重新选择。"));
        signal.throwIfAborted();
        if (typeof live?.device==="string" && live.device!==entry.device) throw changed();
        if (pick) {
            if (previous?.frameId!==step.before) throw changed();
            if (typeof previous.device==="string" && previous.device!==entry.device) throw changed();
            const before=new Map(replacements(previous,operation,target.bundleName).map(item=>[JSON.stringify(item.target),item]));
            const choices=options.filter(item=>isDeepStrictEqual(item,before.get(JSON.stringify(item.target)))).map(item=>({
                label:item.label,description:[item.target.type,item.target.id].filter(Boolean).join(" · "),
                detail:w("Screen position ","屏幕位置 ")+item.bounds.left+", "+item.bounds.top,item,
            }));
            if (!choices.length) throw changed();
            const chosen=await this.repair.v.window.showQuickPick(choices,{
                title:w("Choose the control for step ","选择第 ")+(index+1)+w(""," 步的控件"),
                placeHolder:w("Select a replacement to review before continuing","选择替代控件，确认后才会继续执行"),
                matchOnDescription:true,
            });
            if (choices.includes(chosen) && this.point(run) && !signal.aborted) this.pending={
                run,token:randomUUID(),selection:structuredClone(chosen.item),remaining:plan.steps.length-index,
            };
            return;
        }
        if (!options.some(item=>isDeepStrictEqual(item,pending.selection))) throw changed();
        const tail=structuredClone(plan);
        tail.steps=tail.steps.slice(index);
        // Original entry conditions only describe the page before the prefix.
        // Keep all authored action guards and final checks. Force a fresh lookup.
        tail.preconditions=index ? [] : tail.preconditions || [];
        if (tail.preconditions.length<16) tail.preconditions.push({selector:pending.selection.target,property:"visible",equals:true});
        tail.steps[0].input.target=pending.selection.target;
        tail.steps[0].refresh=true;
        await this.repair.source(entry);
        signal.throwIfAborted();
        if (!this.point(run)) return;
        const result=await b.executePlan(true,{contents:JSON.stringify(tail),compositionTrial:true,
            bdd:createBdd(tail,b.language),resumeFrom:{id,step:index+1}});
        if (result) this.finished={trial:result.id,point,target:pending.selection.target};
    }
}

module.exports={CaseResume};

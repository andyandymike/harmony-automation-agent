import {actionButton,escapeHtml as h} from "./controls.js";
import {itemMenu} from "./itemActions.js";

const needsReview = step=>step.capture==="pending" || step.capture==="position";

function label(step,w) {
    if (step.input?.kind==="unsupported") return w("Unsupported","暂不支持");
    if (["home","typeText"].includes(step.input?.kind)) return w("Device action","设备操作");
    switch (step.capture) {
        case "pending": return w("Pending","待确认");
        case "position": return w("By position","按位置");
        case "manual": return w("Manual coordinates","手动坐标");
        case "kept": return w("Position kept","已保留位置");
        case "fixed": return w("Updated element","已改为元素");
        case "optimized": return w("Optimized","已优化");
    }
    if (step.command==="deviceGesture") return w("Coordinates","坐标");
    return step.input?.target ? w("Element","元素") : "";
}

export function stepBadge(step,w,index,busy) {
    const text=label(step,w);
    if (!text) return "";
    const review=needsReview(step);
    const tone=review || step.input?.kind==="unsupported" ? "note" :
        step.command==="deviceGesture" ? "neutral" : "ok";
    const className="rec-badge rec-badge-"+tone;
    if (review && index!==undefined) {
        return actionButton(text+" ›",{className,quiet:true,disabled:busy,attrs:{
            "data-rec":"open","data-index":index,
            "aria-label":w("Review step "+(index+1),"检查第 "+(index+1)+" 步")+" · "+text,
        }});
    }
    return '<span class="'+className+'">'+text+'</span>';
}

export function reviewStatus(steps) {
    const pending=steps.filter(step=>step.capture==="pending").length;
    const positions=steps.filter(step=>step.capture==="position").length;
    const unsupported=steps.some(step=>step.input?.kind==="unsupported");
    const next=steps.findIndex(step=>step.capture===(pending ? "pending" : "position"));
    return {pending,positions,unsupported,next,canSave:!pending && !unsupported && steps.length>0};
}

export function reviewNotice({pending,positions,next,unsupported},w,disabled) {
    if (!pending && !positions) return "";
    const headline=pending ? w(pending===1?"1 phone action needs a decision":pending+" phone actions need a decision",
        "有 "+pending+" 步真机操作待确认") :
        w(positions===1?"1 step uses a screen position":positions+" steps use screen positions",
            "有 "+positions+" 步按位置记录");
    const detail=pending ? w("Choose how to record these touches before saving. They won't run again.",
        "保存前请选择如何记录这些触摸。不会重复操作手机。") :
        unsupported ? w("Check these steps if the layout might change.","如果页面布局可能变化，建议先检查。") :
            w("You can save now or check these steps if the layout might change.",
                "可直接保存。如果页面布局可能变化，建议先检查。");
    const inspect=actionButton(w("Check step "+(next+1),"检查第 "+(next+1)+" 步"),
        {primary:!!pending,disabled,attrs:{"data-rec":"open","data-index":next}});
    return '<section class="rec-notice"><div role="status"><strong>'+headline+'</strong><p>'+detail+'</p></div>'+inspect+'</section>';
}

export function undoRepair(draft,w,busy) {
    return draft.canUndoRepair ? actionButton(w("Undo change","撤销修改"),
        {disabled:busy,attrs:{"data-rec":"undo"}}) : "";
}

// A late touch can still turn a clean draft into one that needs a decision.
// The host checks the final list again before entering the normal save flow.
function needsDecision(draft,summary) {
    return Boolean(draft.phoneWarning || draft.uncertain || draft.review || summary.pending || summary.unsupported);
}

function finishControls(draft,summary,w,t) {
    const queued=Boolean(draft.queuedSaveName);
    const blocked=needsDecision(draft,summary);
    const progress=draft.phoneStatus==="recordingPhoneVerified" ? t.recordingPhoneVerified || w("Verification complete.","核验完成。") :
        draft.phoneStatus==="recordingPhoneVerifying" ? t.recordingPhoneVerifying : t.recordingPhoneClosing;
    const detail=blocked ? w("Review the steps before saving. This draft will not save automatically.",
        "这份草稿需要人工核对，请检查步骤后手动保存。") :
        queued && draft.choosingSaveFolder ? w("Choose a folder in VS Code, or close the picker to cancel.",
            "请在 VS Code 中选择保存目录，关闭选择框可取消保存。") :
        queued ? w("Folder selected. The case will save automatically if verification passes.",
            "已选好目录，核验通过后将自动保存。") :
        w("You can name the case and choose a folder now.","可先填写用例名称并选择保存目录。");
    const label=queued ? w("Cancel automatic save","取消自动保存") : w("Save after verification","核验完成后保存");
    return {
        button:actionButton(label,{primary:!queued,disabled:!draft.finishId || !queued && blocked,attrs:{
            id:"recording-queue-save","data-queue-save":queued?"cancel":"queue","data-finish-id":draft.finishId,
            "aria-describedby":"recording-progress","data-name-error":w("Use a valid case name of up to 70 characters.",
                "请输入不超过 70 个字符的有效用例名称。"),
        }}),
        status:'<p class="guide-copy" role="status" aria-atomic="true" id="recording-progress">'+
            h(progress)+" "+h(detail)+"</p>",
    };
}

// Only a click on this draft's dedicated button may queue or cancel a save.
// Enter in the name field and the workbench save shortcut never opt in.
export function queueReviewClick(control,model,root,send) {
    const action=control.dataset.queueSave;
    if (!action) return false;
    const draft=model?.draft;
    const finishId=control.dataset.finishId;
    if (control.disabled || !finishId || !draft?.finishing || draft.finishId!==finishId ||
        model.recording || model.tool!=="recordings") return true;
    if (action==="cancel" && draft.queuedSaveName) {
        send({type:"cancelRecordingSave",finishId});
    } else if (action==="queue" && !draft.queuedSaveName && !needsDecision(draft,reviewStatus(draft.steps))) {
        const input=root.querySelector("#recording-name");
        if (!input || input.disabled || input.readOnly) return true;
        const recordingName=input.value.trim();
        // Mirror safeCaseName for immediate feedback. The host validates independently.
        const valid=recordingName.length<=70 && /^[\p{L}\p{N}_-]+(?:[ .][\p{L}\p{N}_-]+)*$/u.test(recordingName) &&
            !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(recordingName);
        if (!valid) {
            input.setCustomValidity(control.dataset.nameError);
            input.reportValidity();
            input.addEventListener("input",()=>input.setCustomValidity(""),{once:true});
            return true;
        }
        send({type:"queueRecordingSave",finishId,recordingName});
    }
    return true;
}

// Keep the append-only log while the phone drains its final events. The
// editor must not make a decision from an incomplete list or end screen.
export function reviewStage(draft,{name,dimensions,w,t,busy,selecting},editor) {
    const summary=reviewStatus(draft.steps);
    const blocked=busy || draft.finishing;
    const locked=blocked || !summary.canSave || draft.uncertain;
    const action=(text,type,disabled)=>actionButton(text,{disabled,attrs:{"data-type":type}});
    const more=action(w("Edit case…","编辑用例…"),"caseReview",locked) +
        action(w("Save as JSON…","另存为 JSON…"),"savePlan",locked) + action(t.discard+"…","discardRecord",blocked);
    const finish=draft.finishing && finishControls(draft,summary,w,t);
    const queued=finish && draft.queuedSaveName;
    const status=finish ? finish.status :
        draft.phoneWarning ? `<p class="setup-note" role="alert">${h(t.recordingPhoneIncomplete)}</p>` :
        summary.next<0 && summary.canSave ? `<p class="guide-copy" role="status">${draft.canUndoRepair ?
            w("Draft updated. Save and replay to verify the changes.","草稿已更新，可直接保存。请通过回放验证修改。") :
            w("Ready to save. Verify the case in replay.","可以直接保存。保存后请通过回放验证。")}</p>` : "";
    return `<section class="review-stage"><header class="stage-head"><p class="kicker">${dimensions}</p><h1>${h(t.reviewTitle)}</h1>
        <div class="toolbar recording-save" data-item-actions="recording" aria-busy="${Boolean(busy && !finish)}">
          <label for="recording-name">${w("Case name","用例名称")}</label>
          <input id="recording-name" maxlength="70" value="${h(queued || name)}" ${queued ? "readonly" : busy && !finish ? "disabled" : ""}>
          ${finish ? finish.button : actionButton(w("Save case","保存用例"),{primary:true,disabled:locked,attrs:{"data-type":"saveRecordingCase",
            id:"recording-save-case",title:locked?undefined:t.reviewHint,"aria-keyshortcuts":"Control+S Meta+S"}})}
          ${itemMenu(w("More recording actions","更多录制操作"),more,blocked)}
        </div>${status}${draft.finishing ? "" : reviewNotice(summary,w,busy || selecting)}</header>
        ${draft.finishing ? `<section class="review-body">
            <h2 id="live-log-heading">${h(t.counter.replace("{n}",draft.steps.length))}</h2>
            <div id="live-log-pages"></div>
            <div id="live-step-log" role="region" aria-labelledby="live-log-heading" tabindex="0"></div>
        </section>` : editor(summary)}</section>`;
}

export function saveReview(event,model,root) {
    event.preventDefault();
    if (event.repeat || model.busy || model.draft?.finishing || model.draft?.review) return;
    root.querySelector("#recording-save-case")?.click();
}

function selectedOption(review) {
    if (!review.noMatch) return review.choices.find(c=>c.id===review.selected);
}

// Only candidate IDs cross the bridge. Locators and tap coordinates come from the host's snapshot.
export function reviewPanel(draft,info,w,busy,issue) {
    const {review}=draft, step=draft.steps[review.index];
    const n=review.index+1, pending=step.capture==="pending";
    const selected=selectedOption(review);
    const intro=pending ? w("This touch already happened. Choose what to save.","这次触摸已发生，请选择如何记录。") :
        w("Changes affect this draft only. Nothing will run on the phone.","这里只修改草稿，不会操作手机。");
    const hasChoices=review.choices.length>0;
    const hint=!hasChoices ? w("No unique element was found in the recorded page.","录制时的页面中没有找到可唯一定位的元素。") :
        review.hasImage ? w("Choose a target in the recorded image or the list.","在录制时的画面或下方列表中选择目标。") :
            w("No image is available. Choose a target from the recorded page.","没有可用画面，可从当时的控件列表中选择。");
    const action=(name,text,primary=false,off=false)=>actionButton(text,{
        primary,disabled:busy||off,quiet:name==="close" || name==="skip",attrs:{"data-rec":name},
    });
    const options=review.choices.map((choice,index)=>{
        const active=selected===choice;
        const recommended=review.recommended===choice.id;
        return `<button type="button" class="recording-option" data-rec="select" data-option="${index}"
            aria-pressed="${active}" ${busy?"disabled":""}><span>${h(choice.label)}
            ${choice.detail?`<small>${h(choice.detail)}</small>`:""}</span>
            ${recommended?`<small>${w("Suggested","推荐")}</small>`:""}</button>`;
    }).join("");
    const message=review.noMatch ? w("No single target here. Try a different point or choose from the list.",
        "此处无法唯一定位。请换个位置，或从列表中选择。") :
        selected ? w("Selected ","已选 ")+selected.label : "";
    return `<section class="recording-repair">
        <header><h1 tabindex="-1" id="rec-review-title">${w("Review step "+n,"检查第 "+n+" 步")}</h1>
            ${action("close",w("Back","返回"))}</header>
        <p class="rec-review-original">${h(info.title)} ${h(info.detail)} ${stepBadge(step,w)}</p>
        <p class="guide-copy">${issue?h(issue)+" ":""}${intro}</p>
        ${review.range ? `<p class="setup-note">${h(w(
            "Steps "+review.range.first+"–"+review.range.last+" lack clear results. Check the sequence before choosing each target.",
            "第 "+review.range.first+"–"+review.range.last+" 步的结果都无法确认。请按实际操作顺序逐步核对。"))}</p>` : ""}
        <p class="guide-copy">${hint}</p>
        ${hasChoices?`<div id="rec-options" role="group" data-scroll-key="${h(review.id)}" aria-label="${w("Recorded elements","录制时的元素")}">${options}</div>
            <p id="rec-choice-status" role="status">${h(message)}</p>`:""}
        <div class="toolbar">
            ${hasChoices?action("apply",w("Use selected element","改用所选元素"),true,!selected):""}
            ${action("keep",pending ? w("Allow this position","允许保存这次位置") : w("Keep position","保留位置"),!hasChoices)}
            ${pending?action("skip",w("Skip this step","跳过这一步")):""}
        </div>
        <p class="guide-copy">${w("Position replay depends on the same screen layout. Verify changes during replay.",
            "按位置回放需要相同的屏幕布局。修改后请通过回放验证。")}</p>
    </section>`;
}

export function reviewMessage(draft,{rec:action,index,option}) {
    if (draft.uncertain || draft.finishing) return;
    const {review}=draft;
    const message={type:"recordingReview",action,revision:draft.stepRevision || 0};
    if (!review) {
        if (action==="undo" && draft.canUndoRepair) return message;
        if (action==="open" && draft.steps[index] && needsReview(draft.steps[index])) return {...message,index:Number(index)};
        return;
    }
    const current={...message,id:review.id};
    if (action==="apply" || action==="select") {
        const choice=action==="apply" ? selectedOption(review) : review.choices[option];
        if (choice) return {...current,choice:choice.id};
    } else if (action==="keep" || action==="close" || action==="skip" && draft.steps[review.index].capture==="pending")
        return current;
}

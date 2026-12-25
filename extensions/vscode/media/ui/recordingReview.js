import {actionButton,escapeHtml as h} from "./controls.js";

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
    if (draft.uncertain) return;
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

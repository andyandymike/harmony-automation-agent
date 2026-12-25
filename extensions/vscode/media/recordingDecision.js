import { vscode } from "./bridge.js";

const el=id=>document.getElementById(id);
const yes=el("decision-yes"), no=el("decision-no"), remember=el("decision-remember");
const overlay=el("tap-feedback"), canvas=el("recorded-frame"), empty=el("recorded-empty");
const post=message=>vscode.postMessage({...message,channel:"live"});
let current, photo, activeToken, failedPhoto;

function decide(approved) {
    const {decision,uncertain,epoch,phonePending,steps}=current;
    if (yes.disabled || no.disabled && !approved) return;
    if (decision) post({type:"recordDecision",id:decision.id,answer:approved ? remember.checked?"remember":"once" : "cancel"});
    else if (uncertain) post({type:"recordOutcome",id:uncertain,happened:approved});
    else if (phonePending && approved) post({type:"keepPhonePositions",epoch,count:steps});
    else return;
    yes.disabled=no.disabled=true;
}
yes.addEventListener("click",()=>decide(true));
no.addEventListener("click",()=>decide(false));
window.addEventListener("keydown",event=>{
    if (event.key==="Escape" && current?.decision && !event.isComposing) {
        event.preventDefault();
        decide(false);
    }
});

function pin(context,point,width) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y) || !context.arc) return;
    const r=Math.max(6,width*.024);
    context.beginPath();
    context.arc(point.x,point.y,r,0,Math.PI*2);
    context.fillStyle="#fca629b0";
    context.fill();
    context.lineWidth=Math.max(2,r*.16);
    context.strokeStyle="#fff6d7";
    context.stroke();
}

export function markTap(frame,point) {
    overlay.hidden=!frame || !point || !Number.isFinite(point.x);
    if (overlay.hidden) return;
    overlay.width=frame.width;
    overlay.height=frame.height;
    pin(overlay.getContext("2d"),point,frame.width);
}

function renderPhoto() {
    const {review,text}=current;
    if (!review || review.id!==photo?.id) {
        photo?.bitmap.close();
        photo=undefined;
        if (!canvas.hidden) canvas.width=1;
        canvas.hidden=true;
        empty.hidden=!review;
        if (review) empty.textContent=review.hasImage && failedPhoto!==review.id ? text.liveConnecting : text.recordNoImage;
        return;
    }
    empty.hidden=true;
    canvas.hidden=false;
    canvas.width=photo.width;
    canvas.height=photo.height;
    canvas.setAttribute("aria-label",text.recordFrameHint);
    canvas.title=text.recordFrameHint;
    const ctx=canvas.getContext("2d");
    ctx.drawImage(photo.bitmap,0,0,photo.width,photo.height);
    const b=review.selected;
    if (b) {
        ctx.strokeStyle="#29d7a4";
        ctx.lineWidth=Math.max(3,photo.width*.007);
        ctx.strokeRect(b.left,b.top,b.right-b.left,b.bottom-b.top);
    }
    pin(ctx,review.point,photo.width);
}

export async function recordedFrame(data) {
    if (current?.review?.id!==data.id) return;
    try {
        const bitmap=await createImageBitmap(new Blob([data.data],{type:data.mime}));
        if (current.review?.id!==data.id) return bitmap.close();
        photo?.bitmap.close();
        photo={id:data.id,bitmap,width:data.width,height:data.height};
        renderPhoto();
    } catch {
        if (current.review?.id===data.id) {
            failedPhoto=data.id;
            empty.textContent=current.text.recordNoImage;
        }
    }
}

canvas.addEventListener("click",event=>{
    const review=current?.review;
    if (!review || !photo || review.id!==photo.id || current.busy) return;
    const rect=canvas.getBoundingClientRect(), scale=Math.min(rect.width/canvas.width,rect.height/canvas.height);
    if (!(scale>0)) return;
    const x=Math.floor((event.clientX-rect.left-(rect.width-scale*canvas.width)/2)/scale);
    const y=Math.floor((event.clientY-rect.top-(rect.height-scale*canvas.height)/2)/scale);
    if (x<0 || y<0 || x>=canvas.width || y>=canvas.height) return;
    vscode.postMessage({type:"recordingReview",action:"point",id:review.id,revision:review.revision,point:{x,y}});
});

export function decisionView(state) {
    const {text:t,decision,uncertain,phonePending}=state;
    current=state;
    renderPhoto();
    const token=decision?.id || uncertain || (phonePending && "phone");
    const fresh=activeToken!==token;
    activeToken=token;
    el("record-decision").hidden=!token;
    el("live-preview").dataset.decision=token==="phone"?"phone":token?"waiting":"";
    if (!token) return;
    if (fresh) remember.checked=false;
    el("decision-title").textContent=decision?t.recordDecision:uncertain?t.recordOutcome:t.recordPhonePending;
    el("decision-detail").textContent=decision ?
        [decision.action,t[decision.issue],t.recordWaitingDecision].filter(Boolean).join(" · ") :
        uncertain?t.recordOutcomeHint:t.recordPhoneLater;
    el("decision-option").hidden=!decision;
    el("decision-scope").textContent=t.recordDecisionScope;
    yes.textContent=decision?t.recordUsePosition:uncertain?t.recordHappened:t.recordPhoneAllow;
    no.textContent=decision?t.recordCancelTap:t.recordNotHappened;
    no.hidden=!decision && !uncertain;
    yes.disabled=no.disabled=!decision && Boolean(state.busy);
    if (fresh && decision) no.focus({preventScroll:true});
}

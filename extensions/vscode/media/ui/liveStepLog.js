import { actionButton, escapeHtml as h } from "./controls.js";
import { stepBadge } from "./recordingReview.js";

const pageSize = 40;

// Read the position before the surrounding workbench replaces its content.
export function captureLog(log) {
    const list = log?.firstElementChild;
    if (!list?.matches("ol")) return;
    return {list, start:list.start-1, total:Number(log.dataset.total), top:log.scrollTop,
        bottom:log.scrollHeight-log.clientHeight-log.scrollTop < 4};
}

// Keep the first visible page anchored while the user reads older steps.
export function logPage(total, previous, move) {
    const tail = Math.max(0,total-pageSize);
    let start = tail, top = Infinity;
    if (previous && previous.total<=total) {
        const following = previous.start+pageSize>=previous.total && previous.bottom;
        if (move==="first") { start=0; top=0; }
        else if (move==="earlier") {
            start=Math.max(0,previous.start-pageSize);
            // A short page overlaps the current one. Reveal the missing edge.
            if (previous.start<pageSize) top=0;
        } else if (move==="later") {
            start=Math.min(tail,previous.start+pageSize);
            if (start===previous.start+pageSize) top=0;
        }
        else if (!move && !following) { start=previous.start; top=previous.top; }
    }
    return {start,end:Math.min(total,start+pageSize),total,top};
}

export function logKey(event, previous) {
    if (!previous || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key==="Home") return "first";
    if (event.key==="End") return "latest";
    if (event.key==="PageUp" && previous.top<1 && previous.start>0) return "earlier";
    if (event.key==="PageDown" && previous.bottom && previous.start+pageSize<previous.total) return "later";
}

export function logNavigation({start,end,total}, w) {
    if (total<=pageSize) return "";
    const link=(move,label)=>actionButton(label,{quiet:true,attrs:{id:"log-"+move,
        "data-log-move":move,"aria-controls":"live-step-log"}});
    return '<small>'+w("Steps ","第 ")+(start+1)+"–"+end+w(""," 步")+"</small>"+
        (start ? link("earlier",w("Earlier","较早步骤")) : "")+
        (end+pageSize<total ? link("later",w("Later","较新步骤")) : "")+
        (end<total ? link("latest",w("Latest","回到最新")) : "");
}

// Only active recordings are append-only. Keep the overlap with the previous
// window and render just the new rows, even across a busy/idle host update.
export function updateLog(log, nav, previous, steps, describe, w, move) {
    const page=logPage(steps.length,previous,move);
    const {start,end,total,top}=page;
    const lang=w("en","zh");
    const reuse=previous && previous.list.lang===lang && start>=previous.start &&
        previous.list.captures?.every((value,i)=>value===steps[previous.start+i]?.capture) &&
        previous.total<=total && start<previous.start+previous.list.childElementCount;
    const list=reuse ? previous.list : document.createElement("ol");
    if (reuse) {
        for (let i=previous.start;i<start;i++) list.firstElementChild.remove();
    } else {
        list.className="action-log";
        list.lang=lang;
    }
    list.start=start+1;
    let rows="";
    for (let i=start+list.childElementCount;i<end;i++) {
        const info=describe(steps[i]);
        rows+='<li data-number="'+String(i+1).padStart(2,"0")+'"><div class="recorded-step-title"><strong>'+
            h(info.title)+'</strong>'+(info.detail?'<small>'+h(info.detail)+'</small>':"")+'</div>'+stepBadge(steps[i],w)+'</li>';
    }
    if (rows) list.insertAdjacentHTML("beforeend",rows);
    list.captures=steps.slice(start,end).map(step=>step.capture);
    if (log.firstElementChild!==list) log.replaceChildren(list);
    log.dataset.total=String(total);
    log.dataset.latest=String(end===total);
    nav.innerHTML=logNavigation(page,w);
    log.scrollTop=top===Infinity ? log.scrollHeight : top;
    if (move) log.focus({preventScroll:true});
}

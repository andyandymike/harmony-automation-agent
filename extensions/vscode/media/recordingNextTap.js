// A fresh, stable screenshot is necessary but a clock tick or ripple is not
// a new page. Sample the body locally and keep just one tiny thumbnail.
export function bodySample(canvas) {
    try {
        const small=document.createElement("canvas");
        small.width=32;
        small.height=48;
        const ctx=small.getContext("2d",{willReadFrequently:true});
        ctx.drawImage(canvas,0,canvas.height*.10,canvas.width,canvas.height*.84,0,0,32,48);
        return ctx.getImageData(0,0,32,48).data;
    } catch { return undefined; }
}

export function pageChanged(a,b) {
    if (!a || a.length!==32*48*4 || a.length!==b?.length) return false;
    let changed=0;
    for (let i=0;i<a.length;i+=4) {
        if (Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>65) changed++;
    }
    return changed>32*48*.08;
}

// One short click only. Never store a gesture for a later page, and never
// dispatch it before the parent succeeded and committed exactly one step.
export function installNextTap(canvas,{point,current,changed,dispatch}) {
    let slot;
    function reset() {
        if (!slot) return;
        clearTimeout(slot.timer);
        slot=undefined;
    }
    function cancel() {
        if (!slot) return;
        const dropped=Boolean(slot.press);
        reset();
        changed(dropped);
    }
    function flush() {
        if (!slot?.confirmed || !slot.stable || !slot.released) return;
        const {parent,frame,press}=slot;
        if (!current(frame) || performance.now()>=slot.expires) return cancel();
        reset();
        dispatch(press.point,frame,parent);
    }
    function offer(parent,frame,stable=true) {
        if (slot && slot.frame===frame && slot.parent===parent.gestureId) {
            if (stable) slot.stable=true;
            return;
        }
        if (slot || !current(frame)) return;
        const ttl=stable ? 1200 : 1800;
        slot={parent:parent.gestureId,frame,base:parent.base,origin:parent.tap,stable,
            timer:setTimeout(cancel,ttl),expires:performance.now()+ttl};
        changed(false);
    }
    function redraw(frame,message) {
        if (!slot) return;
        if (message.nextTap!==slot.parent || message.sameTapImage!==slot.frame.imageId ||
            frame.imageId!==slot.frame.imageId+1 || frame.epoch!==slot.frame.epoch ||
            frame.geometry!==slot.frame.geometry || !current(frame)) return cancel();
        slot.frame=frame;
        slot.stable=true;
    }
    function complete(result,steps) {
        if (!slot) return;
        if (!slot.press) return reset();
        if (!slot.stable || !current(slot.frame) || result.error || result.cancelled ||
            result.gestureId!==slot.parent || result.waitForImage!==slot.frame.imageId ||
            steps!==slot.base+1) return cancel();
        slot.confirmed=true;
        flush();
    }
    const moved=e=>Math.hypot(e.clientX-slot.press.x,e.clientY-slot.press.y)>7;
    canvas.addEventListener("pointerdown",e=>{
        if (!slot) return;
        e.stopImmediatePropagation();
        if (slot.released) return;
        if (slot.press || e.button!==0 || e.isPrimary===false || !current(slot.frame)) return cancel();
        const at=point(e), {width,height}=slot.frame;
        const rect=canvas.getBoundingClientRect();
        const scale=Math.min(rect.width/width,rect.height/height);
        if (!at || !scale || Math.hypot(slot.origin.x-at.x,slot.origin.y-at.y)<=Math.max(12/scale,Math.min(width,height)*.04)) return;
        e.preventDefault();
        slot.press={id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp,point:at};
        canvas.setPointerCapture(e.pointerId);
        changed(false,at);
    });
    canvas.addEventListener("pointermove",e=>{
        if (slot?.press && !slot.released && slot.press.id===e.pointerId && moved(e)) cancel();
    });
    canvas.addEventListener("pointerup",e=>{
        if (!slot?.press || slot.released || slot.press.id!==e.pointerId) return;
        e.stopImmediatePropagation();
        if (moved(e) || e.timeStamp-slot.press.time>=500 || !current(slot.frame)) return cancel();
        slot.released=true;
        flush();
    });
    for (const type of ["pointercancel","lostpointercapture"]) canvas.addEventListener(type,e=>{
        if (slot?.press && !slot.released && slot.press.id===e.pointerId) cancel();
    });
    for (const type of ["blur","resize"]) window.addEventListener(type,cancel);
    document.addEventListener?.("visibilitychange",cancel);
    return {reset,cancel,offer,complete,redraw,get available(){return Boolean(slot && !slot.press);},
        get checking(){return Boolean(slot?.press);},get base(){return slot?.base;}};
}

const labels={
    element:["Element identified","已识别元素"],
    ambiguous:["Multiple matches","多个候选"],
    unknown:["No element found","未识别到元素"],
    preparing:["Checking…","识别中…"],
    candidate:["Possible target","候选区域"],
    changed:["Screen changed","画面已变化"],
};

const clamp=(value,max)=>Math.max(0,Math.min(value,max));

// The image may be letterboxed, and its encoded dimensions can differ from
// the touch grid. Mirror the inverse mapping in the gesture handler.
export function projectHover(canvas,frame,point,bounds) {
    const {width,height}=canvas.getBoundingClientRect();
    const scale=Math.min(width/canvas.width,height/canvas.height);
    const w=canvas.width*scale,h=canvas.height*scale;
    const dx=(width-w)/2,dy=(height-h)/2;
    const x=value=>dx+clamp(value,frame.width)*w/frame.width;
    const y=value=>dy+clamp(value,frame.height)*h/frame.height;
    const view={width,height,margin:dx,x:x(point.x),y:y(point.y)};
    if (bounds) {
        const {left,top,right,bottom}=bounds;
        if ([left,top,right,bottom].every(Number.isFinite) && x(right)>x(left) && y(bottom)>y(top))
            view.box={left:x(left),top:y(top),width:x(right)-x(left),height:y(bottom)-y(top)};
    }
    return view;
}

function position(element,values) {
    for (const [name,value] of Object.entries(values)) element.style[name]=value+"px";
}

function placeLabel(view,label) {
    const {width,height,margin,x,y,box}=view;
    const {width:w,height:h}=label.getBoundingClientRect();
    const gap=8;
    // Prefer an unused side gutter, then the space above or below the
    // target. A full-screen target leaves the corner away from the cursor.
    if (margin>=w+gap) {
        position(label,{left:width-margin+gap,top:clamp(y-h/2,height-h)});
        return;
    }
    const above=Math.min(box?.top ?? y,y)-gap-h;
    const below=Math.max(box ? box.top+box.height : y,y)+gap;
    const top=above>=0 ? above : below+h<=height ? below : y>height/2 ? 0 : height-h;
    position(label,{left:clamp(x-w/2,width-w),top:Math.max(0,top)});
}

export function installRecordingHover(canvas,{postLive,point,getFrame,enabled,language}) {
    const layer=document.getElementById("record-hover");
    const outline=document.getElementById("record-hover-box");
    const label=document.getElementById("record-hover-label");
    let id=0, active, timer;

    function clear() {
        clearTimeout(timer);
        active=undefined;
        layer.hidden=true;
    }

    function move(event) {
        if (event.pointerType!=="mouse" || event.buttons || !enabled()) return clear();
        const at=point(event), frame=getFrame();
        if (!at || !frame) return clear();
        if (active?.frame===frame && active.at.x===at.x && active.at.y===at.y) return;
        clear();
        // A stationary cursor rechecked on a new image must not start a
        // fresh sequence of background reads.
        const {clientX,clientY}=event, userMove=event.isTrusted===true;
        const request=active={frame,at,hoverId:++id,cursor:{clientX,clientY,pointerType:"mouse"}};
        timer=setTimeout(()=>{
            if (active!==request || frame!==getFrame() || !enabled()) return;
            const {epoch,geometry,imageId}=frame;
            postLive({type:"hoverTarget",epoch,geometry,imageId,point:at,hoverId:request.hoverId,userMove});
        },60);
    }

    function receive(message) {
        const frame=getFrame();
        if (!active || active.done || !enabled() || active.frame!==frame ||
            message.hoverId!==active.hoverId || message.epoch!==frame.epoch ||
            message.geometry!==frame.geometry || message.imageId!==frame.imageId ||
            !Object.hasOwn(labels,message.status)) return;
        const {status,bounds}=message;
        active.done=!message.watch && !["preparing","candidate","changed"].includes(status);
        const view=projectHover(canvas,frame,active.at,bounds);
        if (!view.width || !view.height) return clear();
        layer.dataset.status=status;
        outline.hidden=!view.box;
        if (view.box) position(outline,view.box);
        label.textContent=labels[status][/^zh/i.test(language())?1:0];
        layer.hidden=false;
        placeLabel(view,label);
    }

    function sync() {
        if (!active) return;
        if (!enabled()) return clear();
        if (active.frame===getFrame()) return;
        const {cursor,frame}=active;
        clear();
        if (getFrame()?.epoch===frame.epoch && getFrame().geometry===frame.geometry) move(cursor);
    }

    canvas.addEventListener("pointermove",move);
    for (const type of ["pointerdown","pointerleave","pointercancel","wheel"])
        canvas.addEventListener(type,clear,{capture:true,passive:true});
    for (const type of ["blur","scroll","resize"]) window.addEventListener(type,clear,true);
    document.addEventListener?.("visibilitychange",clear);
    return {receive,sync};
}

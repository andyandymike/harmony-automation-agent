"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const loadView = require("../test-support/loadWebview");
const {messagesFor} = require("../src/strings");

const en=(english)=>english;
const zh=(_english,chinese)=>chinese;

test("recording presents confirmed steps before the optional phone controls in both languages",async()=>{
    const {recordingSections}=await loadView("recordingWorkspace");
    const {actionButton}=await loadView("ui/controls");
    const button=(label,type,{attrs}={})=>actionButton(label,{attrs:{"data-type":type,...attrs}});
    for (const word of [en,zh]) {
        const t=messagesFor(word("en","zh-CN"));
        const model={draft:{location:"preview",stepFormat:"controls",steps:[]},page:{frameId:"one"}};
        const render=options=>recordingSections(model,t,{word,button,previewHidden:false,filter:'a "<b>',
            placeholder:"Empty log",...options});
        const first=render();
        assert.ok(first.includes(t.counter.replace("{n}",0)));
        assert.ok(first.includes(t.recordPendingAction));
        assert.match(first,/id="live-step-log"[\s\S]*id="rec-pending-step" role="status" aria-atomic="true" hidden data-base="0"[\s\S]*<span>01<\/span>[\s\S]*id="rec-control-panel"/);
        assert.ok(first.includes(word("Finding element…","正在识别元素…")));
        assert.ok(first.includes(word("Phone responded · Checking screen…","手机已响应，正在核对画面…")));
        assert.match(first,/id="rec-pending-step"[\s\S]*id="rec-next-step" role="status" aria-atomic="true" hidden[\s\S]*id="rec-control-panel"/);
        assert.ok(first.includes(`<strong>${t.click}</strong><small>${word("Awaiting verification…","等待核对…")}</small>`));
        assert.ok(first.includes("Empty log"));
        assert.match(first,/<h1 id="live-log-heading">/);
        assert.match(first,/id="live-step-log"[\s\S]*<details id="rec-control-panel" class="control-section">/);
        assert.ok(first.includes(t.controls));
        assert.match(first,/<fieldset id="rec-control-inputs"[\s\S]*id="control-filter"[\s\S]*id="record-controls"[\s\S]*<\/fieldset>/);
        assert.match(first,/value="a &quot;&lt;b&gt;"/);
        assert.match(first,/id="record-controls" data-scroll-key="one"/);
        assert.doesNotMatch(first,/data-command="back"|<li\b/);
        model.draft.steps.push({command:"press"});
        const hidden=render({previewHidden:true});
        assert.ok(hidden.includes(t.counter.replace("{n}",1)));
        assert.match(hidden,/data-base="1"[\s\S]*<span>02<\/span>/);
        assert.doesNotMatch(hidden,/Empty log/);
        assert.match(hidden,/<h2 id="live-log-heading">/);
        assert.match(hidden,/<details id="rec-control-panel"[^>]* open>/);
        assert.match(hidden,/data-command="back"/);
        model.page=undefined;
        assert.ok(render().includes(t.checkDevice));
        assert.match(render(),/<details id="rec-control-panel"[^>]* open>/);
        assert.doesNotMatch(render(),/id="control-filter"/);
        for (const variant of [{location:"phone"},{location:"phone",phoneStatus:"recordingLayoutUnavailable"},
            {location:"phone",stepFormat:"coordinates"},{location:"auto"},{stepFormat:"coordinates"},{uncertain:"pending"}]) {
            const draft={...model.draft,...variant};
            const output=recordingSections({draft},t,{word,button});
            assert.match(output,/id="live-step-log"/);
            assert.doesNotMatch(output,/rec-control-panel/);
            assert.equal(output.includes('id="rec-pending-step"'),draft.location!=="phone" && !draft.uncertain);
            assert.equal(output.includes('id="rec-next-step"'),draft.location==="auto");
            assert.equal(output.includes(t.scopedPhone),draft.location==="phone");
            assert.equal(output.includes(t.recordingPhoneWait),
                draft.location==="phone" && draft.stepFormat==="controls" && !draft.phoneStatus);
            assert.equal(output.includes(t.recordingLayoutUnavailable),!!draft.phoneStatus);
        }
    }
});

test("a provisional gesture appears before the host is busy and never duplicates a confirmed step",async t=>{
    const {syncRecordingInputs}=await loadView("recordingWorkspace");
    const saved=global.document;
    t.after(()=>{if (saved===undefined) delete global.document; else global.document=saved;});
    for (const language of ["en","zh-CN"]) {
        const text=messagesFor(language), action={}, status={};
        const row={dataset:{base:"0",finding:"finding",executing:"executing",acknowledged:"acknowledged"},
            querySelector:name=>name==="strong" ? action : status};
        const data={recordState:"processing",recordBase:"0"};
        const nodes={"live-preview":{dataset:data},"rec-pending-step":row};
        global.document={getElementById:id=>nodes[id]};
        syncRecordingInputs(true,text);
        assert.ok(row.hidden); // A busy host alone doesn't imply an action.
        data.recordGesture="click";
        for (const stage of ["pending","executing","acknowledged",""]) {
            data.recordStage=stage;
            syncRecordingInputs(undefined,text);
            assert.equal(row.hidden,false);
            assert.equal(action.textContent,text.click);
            assert.equal(status.textContent,stage==="pending" ? "finding" : stage || text.recordPendingAction);
        }
        for (const kind of ["doubleClick","swipe","back","typeText","<private input>"]) {
            data.recordGesture=kind;
            syncRecordingInputs(true,text);
            assert.equal(action.textContent,kind==="back" ? text.phoneBack : text[kind] || text.deviceGesture);
        }
        row.dataset.base="1"; // The real step can arrive before gestureResult.
        syncRecordingInputs(undefined,text);
        assert.ok(row.hidden);
        row.dataset.base="0";
        syncRecordingInputs(false,text);
        assert.ok(row.hidden);
        for (const phase of ["syncing","ready",""]) {
            data.recordState=phase;
            syncRecordingInputs(undefined,text);
            assert.ok(row.hidden);
        }
    }
});

test("one provisional next click retains its number while the parent commits, without changing the paged log",async t=>{
    const {syncRecordingInputs}=await loadView("recordingWorkspace");
    const saved=global.document;
    t.after(()=>{if (saved===undefined) delete global.document; else global.document=saved;});
    for (const n of [0,39,40,137]) {
        const text=messagesFor("zh-CN"), number={};
        const data={recordState:"processing",recordGesture:"click",recordStage:"acknowledged",
            recordBase:String(n),nextBase:String(n+1)};
        const row={dataset:{base:String(n),acknowledged:"核对画面"},querySelector:()=>({})};
        const next={querySelector:selector=>{assert.equal(selector,"span");return number;}};
        const log={dataset:{latest:"false",total:String(n)},scrollTop:103};
        const nodes={"live-preview":{dataset:data},"rec-pending-step":row,"rec-next-step":next,
            "live-step-log":log,"rec-control-inputs":{}};
        global.document={getElementById:id=>nodes[id]};
        const label=String(n+2).padStart(2,"0");
        syncRecordingInputs(true,text);
        assert.ok(!row.hidden && !next.hidden && nodes["rec-control-inputs"].disabled);
        assert.equal(number.textContent,label);
        assert.deepEqual(log,{dataset:{latest:"false",total:String(n)},scrollTop:103});
        row.dataset.base=String(n+1);
        syncRecordingInputs(undefined,text);
        assert.ok(row.hidden && !next.hidden);
        assert.equal(number.textContent,label);
        data.recordGesture=data.recordStage=data.recordBase="";
        syncRecordingInputs(true,text);
        assert.ok(row.hidden && !next.hidden);
        assert.equal(number.textContent,label);
        Object.assign(data,{recordGesture:"click",recordBase:String(n+1),recordStage:"pending"});
        syncRecordingInputs(true,text);
        assert.ok(!row.hidden && next.hidden);
        row.dataset.base=String(n+2);
        syncRecordingInputs(true,text);
        assert.ok(row.hidden && next.hidden);
    }
});

test("next-click feedback clears on interruption, cancellation, or stale gesture metadata",async t=>{
    const {syncRecordingInputs}=await loadView("recordingWorkspace");
    const saved=global.document;
    t.after(()=>{if (saved===undefined) delete global.document; else global.document=saved;});
    const text=messagesFor("en");
    const data={recordState:"processing",recordGesture:"click",recordStage:"acknowledged",recordBase:"1",nextBase:"2"};
    const next={querySelector:()=>({})}, preview={dataset:data};
    const nodes={"live-preview":preview,"rec-pending-step":{dataset:{base:"1"},querySelector:()=>({})},"rec-next-step":next};
    global.document={getElementById:id=>nodes[id]};
    for (const changes of [{recordGesture:"swipe"},{recordStage:"executing"},{recordState:"ready"},
        {recordState:""},{nextBase:""},{nextBase:"stale"},{nextBase:"3"},{nextBase:"0"},{nextBase:"02"}]) {
        preview.dataset=data;
        syncRecordingInputs(true,text);
        assert.ok(!next.hidden);
        preview.dataset={...data,...changes};
        syncRecordingInputs(undefined,text);
        assert.ok(next.hidden);
    }
    preview.dataset=data;
    syncRecordingInputs(false,text);
    assert.ok(next.hidden);
    syncRecordingInputs(true,undefined);
    assert.ok(next.hidden);
});

test("only the control list is disabled from the first gesture until the fresh preview is drawn",async t=>{
    const {syncRecordingInputs}=await loadView("recordingWorkspace");
    const saved=global.document, preview={dataset:{}}, stop={disabled:false};
    const nodes={"live-preview":preview,record:stop};
    global.document={getElementById:id=>nodes[id]};
    t.after(()=>{if (saved===undefined) delete global.document; else global.document=saved;});
    syncRecordingInputs(true); // The panel may not yet be mounted.
    for (const phase of ["processing","syncing","ready",""]) {
        preview.dataset.recordState=phase;
        const inputs=nodes["rec-control-inputs"]={};
        syncRecordingInputs();
        assert.equal(inputs.disabled,phase==="processing" || phase==="syncing");
        syncRecordingInputs(true);
        assert.equal(inputs.disabled,true);
        syncRecordingInputs(false);
        assert.equal(inputs.disabled,false);
        assert.equal(stop.disabled,false);
    }
});

test("recording builds control rows only when first expanded, and restores them for new frames",async()=>{
    const {populateRecordingControls}=await loadView("recordingWorkspace");
    const {restoreDisclosures}=await loadView("ui/disclosures");
    let state=new Map(), calls=0;
    const rows=()=>"<div>"+(++calls)+"</div>";
    function refresh(){
        const list={get firstElementChild(){return !!this.innerHTML;}};
        const panel={id:"rec-control-panel",open:false,closest:()=>null,querySelector:()=>list};
        state=restoreDisclosures({querySelectorAll:()=>[panel]},state,"recording","tests");
        populateRecordingControls(panel,rows);
        return panel;
    }
    const panel=refresh();
    assert.equal(calls,0);
    panel.open=true;
    populateRecordingControls(panel,rows);
    populateRecordingControls(panel,rows);
    assert.equal(calls,1);
    const next=refresh();
    assert.equal(next.open,true);
    assert.equal(calls,2);
    next.open=false;
    assert.equal(refresh().open,false);
    assert.equal(calls,2);
});

test("live log follows the tail but leaves a reader on the same rows and scroll offset",async()=>{
    const {logPage}=await loadView("ui/liveStepLog");
    const tail=logPage(500);
    assert.deepEqual(tail,{start:460,end:500,total:500,top:Infinity});
    assert.deepEqual(logPage(501,{...tail,bottom:true}),{start:461,end:501,total:501,top:Infinity});
    const pinned=logPage(501,{...tail,bottom:false,top:125});
    assert.deepEqual(pinned,{start:460,end:500,total:501,top:125});
    assert.deepEqual(logPage(570,{...pinned,bottom:true}),{start:460,end:500,total:570,top:125});
    assert.deepEqual(logPage(570,pinned,"latest"),logPage(570));
    assert.deepEqual(logPage(2,pinned),logPage(2));
    assert.equal(logPage(41,{start:0,top:22,total:40,bottom:false}).start,0);
    assert.equal(logPage(41,{start:0,top:222,total:40,bottom:true}).start,1);
    const edge=logPage(41,logPage(41),"earlier");
    assert.deepEqual(edge,{start:0,end:40,total:41,top:0});
    assert.deepEqual(logPage(41,edge,"later"),logPage(41));
});

test("live log paging stays local, bilingual and keyboard accessible at either boundary",async()=>{
    const {logPage,logKey,logNavigation}=await loadView("ui/liveStepLog");
    const tail=logPage(137);
    const prior=logPage(137,tail,"earlier");
    assert.equal(logNavigation(logPage(40),en),"");
    assert.match(logNavigation(tail,zh),/第 98–137 步/);
    assert.match(logNavigation(tail,en),/Earlier/);
    assert.doesNotMatch(logNavigation(tail,en),/Latest/);
    assert.match(logNavigation(prior,zh),/回到最新/);
    assert.match(logNavigation(prior,en),/aria-controls="live-step-log"/);
    const first=logPage(137,prior,"first");
    assert.equal(first.start,0);
    assert.equal(first.top,0);
    assert.match(logNavigation(first,zh),/较新步骤/);
    assert.equal(logPage(137,first,"later").start,40);
    assert.equal(logKey({key:"Home"},prior),"first");
    assert.equal(logKey({key:"End"},prior),"latest");
    assert.equal(logKey({key:"PageUp"},first),undefined);
    assert.equal(logKey({key:"PageUp"},{...prior,top:6}),undefined);
    assert.equal(logKey({key:"PageUp"},{...prior,top:0}),"earlier");
    assert.equal(logKey({key:"PageDown"},{...prior,bottom:true}),"later");
    assert.equal(logKey({key:"PageDown"},{...prior,bottom:false}),undefined);
    assert.equal(logKey({key:"PageDown"},{...tail,bottom:true}),undefined);
    assert.equal(logKey({key:"Home",ctrlKey:true},prior),undefined);
});

test("only incoming active rows are rendered and the full draft survives navigation",async t=>{
    const {updateLog,captureLog}=await loadView("ui/liveStepLog");
    const original=global.document;
    global.document={createElement:()=>({
        rows:[],matches:tag=>tag==="ol",get childElementCount(){return this.rows.length;},
        get firstElementChild(){return {remove:()=>this.rows.shift()};},
        insertAdjacentHTML(side,html){
            assert.equal(side,"beforeend");
            this.rows.push(...html.match(/<li .*?<\/li>/g));
        }
    })};
    t.after(()=>{ if (original===undefined) delete global.document; else global.document=original; });
    const steps=Array.from({length:500},(_,i)=>({label:"Step "+(i+1)}));
    const snapshot=structuredClone(steps);
    const nav={};
    let log, calls=0;
    function update(move,language=en) {
        const old=captureLog(log);
        log={dataset:{},focus(){this.focused=true;},replaceChildren(el){this.firstElementChild=el;},
            clientHeight:0,scrollHeight:800};
        updateLog(log,nav,old,steps,s=>{calls++;return {title:s.label,detail:"<icon>"};},language,move);
        assert.equal(log.firstElementChild.rows.length,40);
        return log.firstElementChild;
    }
    const initial=update();
    assert.equal(initial.start,461);
    assert.equal(calls,40);
    assert.equal(update(),initial);
    assert.equal(calls,40);
    steps.push({label:"<label> & data"});
    const appended=update();
    assert.equal(calls,41);
    assert.equal(appended.start,462);
    assert.match(appended.rows[0],/data-number="462"/);
    assert.match(appended.rows.at(-1),/&lt;label&gt; &amp; data/);
    assert.match(appended.rows.at(-1),/&lt;icon&gt;/);
    assert.equal(update("earlier").start,422);
    assert.ok(log.focused);
    assert.equal(log.dataset.latest,"false");
    assert.equal(update("latest",zh).start,462);
    assert.equal(log.firstElementChild.lang,"zh");
    assert.equal(log.dataset.latest,"true");
    assert.deepEqual(steps.slice(0,500),snapshot);
    assert.equal(steps.length,501);
});

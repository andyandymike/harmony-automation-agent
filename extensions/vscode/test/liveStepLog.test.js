"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const loadView = require("../test-support/loadWebview");

const en=(english)=>english;
const zh=(_english,chinese)=>chinese;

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

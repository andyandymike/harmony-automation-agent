"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CaseRunReports } = require("../src/caseRunReport");
const fs = require("node:fs/promises");
const path = require("node:path");
const {tmpdir} = require("node:os");

test("full and offline reports retain the same unconfirmed action as a stopped workbench replay",async t=>{
    const stateDir=await fs.mkdtemp(path.join(tmpdir(),"ha-stopped-report-"));
    t.after(()=>fs.rm(stateDir,{recursive:true,force:true}));
    const id="stopped-run", folder=path.join(stateDir,"runs",id);
    const entry={id,status:"cancelled",failureMessage:"Run cancelled",plan:{name:"Counter"}};
    const plan={version:"1",steps:[{command:"press",input:{target:{id:"increment"}}},
        {command:"deviceGesture",input:{kind:"click",x:12,y:8}},{command:"back",input:{}}]};
    const record={schema:"harmony-run/1",runId:id,status:"running",frames:["frozen"],
        receipts:[{kind:"command",path:"steps[0]",command:"press",status:"completed"}],
        activeStep:{kind:"command",path:"steps[1]",command:"deviceGesture",status:"started",basisFrameId:"frozen"}};
    await fs.mkdir(folder,{recursive:true});
    await fs.writeFile(path.join(folder,"plan.json"),JSON.stringify(plan));
    await fs.writeFile(path.join(folder,"run.json"),JSON.stringify(record));
    const frames=[],uri={path:"/archive/stopped.html"};
    let exported;
    const bench={language:"en",stateDir,state:{runs:[entry]},context:{extensionUri:"extension"},
        planForEntry:()=>entry.plan,errorMessage:error=>error.message,
        reportAgent:()=>({call:async(command,request)=>{
            assert.equal(request.run_id,id);
            if (command==="report") return {...structuredClone(record),outcome:"unresolved"};
            assert.equal(command,"inspect");
            frames.push(request.frame_id);
            return {nodes:[]};
        }})};
    const webview={cspSource:"test",asWebviewUri:()=>"",onDidReceiveMessage(){}};
    const vscode={Uri:{joinPath:()=>uri},ProgressLocation:{Notification:1},ViewColumn:{Active:1},
        workspace:{workspaceFolders:[{uri}],fs:{writeFile:async(_,data)=>{exported=data.toString("utf8");}}},
        window:{createWebviewPanel:()=>({webview,onDidDispose(){}}),showSaveDialog:async()=>uri,
            withProgress:(_,work)=>work(),showInformationMessage(){},showErrorMessage:error=>assert.fail(error)}};
    const reports=new CaseRunReports(bench,vscode);
    await reports.open(id);
    const {rows}=reports.panels.get(id).model;
    assert.deepEqual(rows.map(row=>[row.path,row.status]),[["steps[0]","completed"],["steps[1]","unknown"]]);
    assert.equal(rows[1].before,"frozen");
    assert.match(webview.html,/Unconfirmed/);
    // Export without an open panel so the archived evidence has to be read again.
    await new CaseRunReports(bench,vscode).export(id);
    assert.match(exported,/Unconfirmed/);
    assert.match(exported,/id="archived-record-1" data-before="0"/);
    assert.deepEqual(frames,["frozen"]);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder,"run.json"),"utf8")),record);
});

test("single-run export defers archived reads, writes one offline file and freezes only its own evidence", async()=>{
    const id="recorded-run";
    const uri={path:"/archive/report.html"};
    const entry={id,source:"device",status:"failed",plan:{name:'Payment </title><script>bad()</script>'}};
    const markers="</template><script>bad()</script>";
    const rows=[
        {kind:"command",path:"steps[0]",status:"completed",before:"shared",after:"shared"},
        {kind:"assert",path:"steps[1]",status:"failed",before:"shared",after:"missing",expected:"Paid",actual:markers,
            at:"2026-01-01T00:00:01Z",elapsedMs:300,screenshot:"missing.png"},
        {kind:"assert",path:"steps[2]",status:"passed",label:"Password shows ••••",expected:"sensitive-value",actual:"sensitive-value"},
    ];
    let chosen,reads=0,html;
    const frames=[];
    const bench={language:"en",state:{runs:[entry,{id:"other-trial",source:"device",repairOf:id,status:"passed"}]},
        context:{workspaceState:{get:()=>{reads++;return {steps:rows};}}},stateDir:__dirname,
        reportAgent:()=>({call:async(kind,input)=>{
            assert.equal(kind,"inspect");
            assert.equal(input.run_id,id);
            frames.push(input.frame_id);
            if (input.frame_id==="missing") throw Error("unavailable");
            return {nodes:[{text:markers}]};
        }}),networks:{evidenceForStep:async()=>({records:[
            {path:"/payment?sensitive=secret",source:"fixture",caseRunId:id,status:503},
            {path:"/other-case",caseRunId:"other-run",status:204}],logs:[{message:"Bearer private-log-token",caseRunId:id}]})}};
    const vscode={Uri:{joinPath:()=>uri},ProgressLocation:{Notification:1},
        workspace:{workspaceFolders:[{uri}],fs:{writeFile:async(_,buffer)=>{html=buffer.toString("utf8");}}},
        window:{showSaveDialog:async()=>chosen,withProgress:(_,work)=>work(),showInformationMessage:async()=>undefined,
            showErrorMessage:error=>assert.fail(error)}};
    const reports=new CaseRunReports(bench,vscode);
    await reports.export(id);
    assert.equal(reads,0);
    chosen=uri;
    assert.equal(await reports.export(id),uri);
    assert.equal(reads,1);
    assert.deepEqual(frames.sort(),["missing","shared"]);
    assert.match(html,/<html lang="en" data-archived-report>/);
    assert.match(html,/--disclosure-angle:45deg/);
    assert.match(html,/id="archived-record-1" data-before="0" data-after="1"/);
    assert.equal(html.match(/<template id="archived-tree-/g).length,2);
    assert.doesNotMatch(html,/<button[^>]+(?:data-export-report|data-related)/);
    assert.match(html,/Related runs/);
    assert.match(html,/Archived UI tree unavailable/);
    assert.match(html,/Saved screenshot unavailable/);
    assert.match(html,/<code>\/payment<\/code>/);
    assert.doesNotMatch(html,/sensitive=secret|other-case|private-log-token|sensitive-value|<script>bad\(\)<\/script>|<script\s+src=|<link\s+rel="stylesheet"/);
    assert.match(html,/&lt;\/template&gt;&lt;script&gt;/);
    const nonce=html.match(/script-src 'nonce-([^']+)'/)[1];
    assert.ok(html.includes('<script nonce="'+nonce+'">'));
});

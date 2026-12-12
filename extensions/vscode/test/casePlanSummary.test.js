"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {summarizePlan} = require("../src/planSummary");
const {messagesFor} = require("../src/strings");
const loadWebview = require("../test-support/loadWebview");

test("mixed workflow breakpoints show the correct gesture and coordinates without typed text",async()=>{
    const inputs=[
        {kind:"click",x:5,y:11},
        {kind:"longClick",x:40,y:40},
        {kind:"swipe",x:20,y:30,toX:100,toY:150},
        {kind:"typeText",text:"private value"},
    ];
    const steps=[{command:"press",input:{target:{id:"menu"}}}, ...inputs.map(input=>({command:"deviceGesture",input}))];
    const planSummary=summarizePlan({version:"1",steps});
    assert.equal(planSummary.source,"workflow");
    assert.deepEqual(planSummary.rows.slice(1),[
        {kind:"click",detail:"(5, 11)"},
        {kind:"longClick",detail:"(40, 40)"},
        {kind:"swipe",detail:"(20, 30) → (100, 150)"},
        {kind:"typeText",detail:""},
    ]);
    const {workflowDebugView}=await loadWebview("flowDebug");
    const html=workflowDebugView({planSummary,plan:{uri:"test"},devices:[]},"zh-CN",messagesFor("zh-CN"));
    assert.match(html,/3\. 长按 · \(40, 40\)/);
    assert.match(html,/5\. 输入文字/);
    assert.doesNotMatch(html,/未知步骤|private value/);
});

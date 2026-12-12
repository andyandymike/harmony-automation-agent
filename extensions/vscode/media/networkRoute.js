"use strict";

// One matcher is used by the gateway, the history preview and the resend editor.
function matchRule(rule,method,url) {
    if (rule.enabled===false || (rule.method!=="*" && rule.method!==method)) return false;
    if (!rule.match) return rule.path===url.pathname;
    const {field,type,value}=rule.match;
    const target=field==="url" ? url.href : url.pathname;
    if (type==="exact") return target===value;
    if (type==="regex") return new RegExp(value).test(target);
    const glob=value.split("*").map(part=>part.replace(/[.*+?^$(){}|\[\]\\]/g,"\\$&")).join(".*");
    return new RegExp("^"+glob+"$").test(target);
}

function replayRoute(network,method,path) {
    const {running,baseUrl,upstream,caseRules,scenario,rulesEnabled,activeScenarioId,scenarioVersion}=network;
    if (!running || !baseUrl) return {kind:"stopped"};
    if (caseRules) return {kind:"case"};
    if (upstream && new URL(upstream).port===new URL(baseUrl).port) return {kind:"loop"};
    const url=new URL(path,upstream || baseUrl);
    const mode=rulesEnabled===false ? "off" : scenario.paused ? "paused" : "on";
    const rule=mode==="on" ? scenario.rules.find(r=>matchRule(r,method,url)) : undefined;
    const local=rule && (!rule.match || rule.action==="local");
    const kind=local ? "local" : upstream ? "upstream" : rule ? "missing" : "unmatched";
    const target=rule?.action==="replaceRequest" ? rule.request : rule?.action==="reroute" ? rule : undefined;
    const effective=rule?.action==="replaceRequest" ? rule.request.method : method;
    // Omit query values from the summary. The editor retains the complete input.
    const pathname=target ? new URL(target.path,url).pathname : url.pathname;
    return {kind,mode,rule:rule?.id,action:rule?.action,method:effective,pathname,
        confirm:kind==="upstream" && !["GET","HEAD","OPTIONS"].includes(effective),
        key:JSON.stringify([baseUrl,upstream,activeScenarioId,scenarioVersion,mode,rule?.id,kind,method,path,effective,pathname])};
}

const routes={matchRule,replayRoute};
if (typeof module==="object" && module.exports && module!==globalThis.module) module.exports=routes;
else globalThis.harmonyNetworkRoutes=routes;

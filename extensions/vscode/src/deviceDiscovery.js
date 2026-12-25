"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify, TextDecoder } = require("node:util");
const { projectHdc } = require("./projectRuntime");

const execute = promisify(execFile);
const failure = /^\s*(?:\[fail\]|\[error\]|error:|hdc:\s*error)/im;

// Match HdcTransport.devices and its strict UTF-8 and zero-exit error checks.
// Unknown responses go back to the CLI for its normal diagnostics.
function parseTargets({stdout, stderr}) {
    const decoder = new TextDecoder("utf-8", {fatal:true});
    const output = decoder.decode(stdout);
    if (failure.test(output) || failure.test(decoder.decode(stderr))) return;
    const ids = new Set();
    for (const line of output.split(/[\r\n]+/)) {
        const value = line.trim();
        if (!value || value === "[Empty]") continue;
        if (value.startsWith("[")) return;
        const id = value.split(/\s+/,1)[0];
        if (id.startsWith("-") || id.includes("\0")) return;
        ids.add(id);
    }
    return {devices:Array.from(ids,id => ({id}))};
}

function contains(root,file) {
    if (process.platform === "darwin") {
        root = root.toLowerCase();
        file = file.toLowerCase();
    }
    const relative = path.relative(root,file);
    return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

async function resolvedHdc(file, workspace) {
    if (!file || !path.isAbsolute(file) || (process.platform === "win32" && !/^[a-z]:[\\/].*\.exe$/i.test(file))) return;
    const folders = (workspace.workspaceFolders || []).filter(folder => folder.uri.scheme === "file");
    if (folders.some(({uri}) => contains(uri.fsPath,file))) return;
    const [target,...roots] = await Promise.all([fs.realpath(file), ...folders.map(({uri}) => fs.realpath(uri.fsPath))]);
    if (roots.some(root => contains(root,target))) return;
    return target;
}

// Only the bundled agent has a known read-only enumeration protocol. Preserve
// project selection, custom CLI behavior and errors from the trust checks.
async function discoverDevices(bench, options = {}, run = execute) {
    const {signal, timeout = 20000} = options;
    signal?.throwIfAborted();
    const manager = bench.projectRuntime;
    const portable = manager?.portable;
    const workspace = manager?.vscode?.workspace;
    if (!portable || !workspace?.isTrusted || manager.configuration !== portable || process.env.HARMONY_AGENT_CLI)
        return bench.agent.call("devices",{},options);
    const file = projectHdc(bench);
    if (!file || file !== manager.tools?.paths?.hdcPath)
        return bench.agent.call("devices",{},options);

    const deadline = performance.now() + timeout;
    const remaining = () => {
        signal?.throwIfAborted();
        const ms = Math.ceil(deadline - performance.now());
        if (ms <= 0) throw Object.assign(new Error("Device discovery timed out."),{code:"DEVICE_DISCOVERY_TIMEOUT"});
        return ms;
    };
    const current = () => manager.portable === portable && manager.configuration === portable && projectHdc(bench) === file;
    try {
        const hdc = await resolvedHdc(file,workspace);
        if (hdc && current()) {
            const output = await run(hdc,["list","targets"],{
                encoding:"buffer", windowsHide:true, shell:false, maxBuffer:1024*1024,
                signal, timeout:Math.min(10000,remaining()),
            });
            remaining();
            const result = parseTargets(output);
            if (result && current()) return result;
        }
    } catch {
        // The original CLI owns failure reporting. Never retry after cancellation
        // or spend a second timeout budget on the fallback.
    }
    const budget = remaining();
    return bench.agent.call("devices",{},{signal,timeout:budget});
}

module.exports = { discoverDevices };

"use strict";

const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");

const runExecutable = promisify(execFile);

async function runCommand(executable, args, options, stopTree) {
    const {signal} = options;
    signal?.throwIfAborted();
    if (!stopTree || !signal || process.platform!=="win32") return runExecutable(executable,args,options);
    // Windows Python entry points can be launchers. Killing just the launcher
    // leaves its child issuing inputs. Target only our still-running invocation.
    const pending = runExecutable(executable,args,{...options,signal:undefined});
    const child = pending.child;
    const stop = () => {
        if (!child.pid || child.exitCode!==null || child.signalCode!==null) return;
        execFile(path.join(process.env.SystemRoot,"System32","taskkill.exe"),
            ["/PID",String(child.pid),"/T","/F"],{windowsHide:true},error=>{
                if (error && child.exitCode===null) child.kill();
            });
    };
    signal.addEventListener("abort",stop,{once:true});
    try { return await pending; }
    finally { signal.removeEventListener("abort",stop); }
}

class AgentError extends Error {
    constructor(error) {
        super(error.message);
        this.code = error.code;
        this.details = error.details;
    }
}

class AgentClient {
    constructor({ executable, prefix = [], env, verify, hdcPath, stateDir }) {
        this.executable = executable;
        this.prefix = prefix;
        this.env = env;
        this.verify = verify;
        this.hdcPath = hdcPath;
        this.stateDir = stateDir;
    }

    async call(command, input = {}, { signal, timeout } = {}) {
        signal?.throwIfAborted();
        await this.verify?.();
        signal?.throwIfAborted();
        const requests = path.join(this.stateDir, "requests");
        await fs.mkdir(requests, { recursive: true });
        const request = path.join(requests, randomUUID() + ".json");
        await fs.writeFile(request, JSON.stringify({ schemaVersion: "1", command, input }), {
            encoding: "utf8",
            flag: "wx",
        });
        const args = [...this.prefix, "--state-dir", this.stateDir, "--request", request, "--json"];
        if (this.hdcPath) args.push("--hdc", this.hdcPath);
        try {
            let stdout;
            try {
                ({ stdout } = await runCommand(this.executable, args, {
                    encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: this.env, signal, timeout,
                }, ["start","run","execute"].includes(command)));
            } catch (error) {
                signal?.throwIfAborted();
                if (command === "devices" && timeout && error.killed)
                    throw new AgentError({ code: "DEVICE_DISCOVERY_TIMEOUT", message: "Device discovery timed out." });
                if (!error.stdout) {
                    if (this.prefix.length) throw new Error(error.stderr?.trim() || error.message);
                    throw error;
                }
                stdout = error.stdout;
            }
            let envelope;
            try {
                envelope = JSON.parse(stdout);
            } catch {
                throw new AgentError({ code: "INVALID_AGENT_RESPONSE", message: "The CLI returned invalid JSON." });
            }
            if (!envelope.success) throw new AgentError(envelope.error);
            return envelope.data;
        } finally {
            await fs.unlink(request).catch(() => {});
        }
    }
}

module.exports = { AgentClient };

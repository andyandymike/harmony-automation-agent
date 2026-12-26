"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

function interrupted() {
    return Object.assign(new Error("Recording connection closed. Check the device before continuing."),
        {code:"RECORDING_CONNECTION_LOST"});
}

// One isolated interpreter per recording. No idle daemon, no workspace imports.
// A failed handshake can use the CLI. Never replay an in-flight command.
class RecordingWorker {
    constructor({python,device,session,stateDir,hdcPath}, launch = spawn) {
        this.device = device;
        this.session = session;
        this.sequence = 0;
        this.queue = Promise.resolve();
        this.ready = new Promise(resolve => { this.started = resolve; });
        const child = this.child = launch(python, ["-I","-S","-B","-u",path.join(__dirname,"recordingWorker.py")],
            {stdio:["pipe","pipe","ignore"],windowsHide:true});
        this.timer = setTimeout(()=>this.close(),5000);
        const fail = ()=>this.close();
        child.on("error",fail).once("close",fail);
        child.stdin.on("error",fail);
        child.stdout.on("error",fail);
        const lines = createInterface({input:child.stdout});
        lines.on("error",fail);
        lines.on("line",line=>{
            if (this.closed) return;
            try { this.receive(JSON.parse(line)); }
            catch { this.close(); }
        });
        this.write({device,session,stateDir,hdcPath});
    }

    write(value) {
        this.child.stdin.write(JSON.stringify(value)+"\n");
    }

    receive(event) {
        if (event.type==="ready" && this.started) {
            clearTimeout(this.timer);
            this.started(true);
            this.started = undefined;
            return;
        }
        const job = this.pending;
        if (!job || job.id!==event.id) return this.close();
        if (event.type==="choose" && job.choose) {
            let selection;
            try { selection = job.choose(event.observation); }
            catch (error) { job.error = error; }
            job.choose = undefined;
            if (!selection) job.onAcknowledged = undefined;
            // A null choice releases the locks before showing a coordinate prompt.
            this.write({type:"choice",id:job.id,selection});
            return;
        }
        if (event.type==="pressAck" && !job.choose && job.onAcknowledged) {
            const notify = job.onAcknowledged;
            job.onAcknowledged = undefined;
            // Screenshot prefetch is optional. Keep the job, its timeout and
            // the final readback independent of any preview failure.
            try { Promise.resolve(notify()).catch(()=>{}); } catch {}
            return;
        }
        if (!["result","error"].includes(event.type)) return this.close();
        clearTimeout(this.timer);
        this.pending = undefined;
        if (job.error) job.reject(job.error);
        else if (event.type==="error") {
            job.reject(Object.assign(new Error(event.error.message),event.error));
            // A failed initial attach must not strand subsequent gestures on an
            // unbound session. The next gesture can start a new CLI observation.
            const invalidLayout = ["INVALID_LAYOUT","LAYOUT_INVALID","LAYOUT_TOO_LARGE"].includes(event.error.code);
            if (event.error.dispatched==="no" && (event.error.code==="NO_SESSION" ||
                (job.command==="start" && !invalidLayout))) this.close();
        }
        else job.resolve(event.result);
    }

    request(command, fields={}, choose, onAcknowledged) {
        const run = async()=>{
            if (!await this.ready || this.closed) throw interrupted();
            return new Promise((resolve,reject)=>{
                const id = ++this.sequence;
                const notifyPress = (command==="press" || command==="preparePress") && typeof onAcknowledged==="function";
                this.pending = {id,command,resolve,reject,choose,onAcknowledged:notifyPress ? onAcknowledged : undefined};
                this.timer = setTimeout(()=>this.close(),command==="recordedLayout" ? 4000 : 60000);
                try { this.write({type:"request",id,command,...fields,...(notifyPress && {notifyPress})}); }
                catch { this.close(); }
            });
        };
        const operation = this.queue.then(run);
        this.queue = operation.catch(()=>{});
        return operation;
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(this.timer);
        this.started?.(false);
        this.pending?.reject(interrupted());
        this.pending = undefined;
        this.child.stdin.end();
        // Normal shutdown is via EOF. Don't leave a hung interpreter behind.
        if (this.child.pid && this.child.exitCode===null && !this.child.signalCode) {
            const kill = setTimeout(()=>this.child.kill(),2500);
            kill.unref();
            this.child.once("close",()=>clearTimeout(kill));
        }
    }
}

module.exports = { RecordingWorker };

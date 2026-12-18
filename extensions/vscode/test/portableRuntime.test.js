"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { promisify } = require("node:util");
const { AgentClient } = require("../src/agent");
const { findPortableRuntime } = require("../src/portableRuntime");
const { stageRuntime } = require("../scripts/stageRuntime");

async function fixture(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "harmony portable ")));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const src = path.join(root, "dist", "runtime");
    async function executable(relative) {
        const file = path.join(root, relative);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, "fixture", { mode: 0o700 });
        return file;
    }
    const calls = [];
    const options = {
        extensionPath: root, home: root, platform: "darwin", env: {},
        brewPrefixes: [path.join(root, "Brew")], frameworkRoots: [path.join(root, "Frameworks")],
        developerRoots: [path.join(root, "CommandLineTools")],
        run: async (python, args, options) => { calls.push({ python, args, options }); return { stdout: "3.12\n" }; },
    };
    return { root, src, calls, executable, options };
}

test("portable discovery requires the packaged CLI and probes Homebrew without a terminal PATH", async t => {
    const { root, src, executable, options, calls } = await fixture(t);
    const python = await executable("Brew/bin/python3");
    assert.equal(await findPortableRuntime(options), undefined);
    assert.equal(calls.length, 0);
    stageRuntime(root);
    assert.deepEqual(await findPortableRuntime(options), { python, src, cli: path.join(src, "start.py") });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args.slice(0, 3), ["-I", "-S", "-c"]);
    assert.equal(calls[0].options.shell, false);
    assert.ok(calls[0].options.timeout > 0 && calls[0].options.timeout <= 5000);
});

test("macOS skips blocked and old interpreters and tries python.org and installed developer tools", async t => {
    const { root, executable, options } = await fixture(t);
    stageRuntime(root);
    const brew = await executable("Brew/opt/python@3.13/bin/python3.13");
    const framework = await executable("Frameworks/Python.framework/Versions/3.11/bin/python3");
    const developer = await executable("CommandLineTools/usr/bin/python3");
    const probes = [];
    const result = await findPortableRuntime({ ...options, run: async command => {
        probes.push(command);
        if (command === brew) throw new Error("denied");
        return { stdout: command === framework ? "3.9\n" : "3.10\n" };
    } });
    assert.equal(result.python, developer);
    assert.deepEqual(probes, [brew, framework, developer]);
});

test("a Mac with only user-level pyenv or uv can use the bundled CLI without running manager shims", async t => {
    const { root, executable, options, calls } = await fixture(t);
    stageRuntime(root);
    const pyenv = await executable(".pyenv/versions/3.12.10/bin/python3");
    const uv = await executable(".local/share/uv/python/cpython-3.13.5-macos-aarch64-none/bin/python3");
    assert.equal((await findPortableRuntime(options)).python, pyenv);
    await fs.unlink(pyenv);
    assert.equal((await findPortableRuntime(options)).python, uv);
    assert.deepEqual(calls.map(call => call.python), [pyenv, uv]);
});

test("exclude relative paths, active workspace, linked workspace tools, shims and project venvs", async t => {
    const { root, executable, options, calls } = await fixture(t);
    stageRuntime(root);
    const project = path.dirname(await executable("App/bin/python3"));
    const alias = path.join(root, "tools");
    await fs.symlink(project, alias, process.platform === "win32" ? "junction" : "dir");
    const shim = path.dirname(await executable("shims/python3"));
    const venv = path.dirname(await executable("other/.venv/bin/python3"));
    const globalPython = await executable("system/bin/python3");
    options.env.PATH = ["relative", project, alias, shim, venv, path.dirname(globalPython)].join(path.delimiter);
    options.workspaceFolders = [{ uri: { fsPath: path.join(root, "App") } }];
    assert.equal((await findPortableRuntime(options)).python, globalPython);
    assert.deepEqual(calls.map(call => call.python), [globalPython]);
    assert.equal(await findPortableRuntime({ ...options, pythonPath: "missing/python3" }), undefined);
    assert.equal(calls.length, 1);
});

test("Windows skips the Store alias and detects a per-user Python installation", async t => {
    const { root, executable, options, calls } = await fixture(t);
    stageRuntime(root);
    options.platform = "win32";
    options.env.PATH = path.dirname(await executable("Microsoft/WindowsApps/python.exe"));
    assert.equal(await findPortableRuntime(options), undefined);
    assert.equal(calls.length, 0);
    const python = await executable("AppData/Local/Programs/Python/Python312/python.exe");
    assert.equal((await findPortableRuntime(options)).python, python);
});

test("staging removes old modules, cannot follow a linked destination and leaves external files untouched", async t => {
    const { root, src } = await fixture(t);
    stageRuntime(root);
    const pkg = path.join(src, "harmony_agent");
    const stale = path.join(pkg, "obsolete.py");
    await fs.writeFile(stale, "obsolete");
    stageRuntime(root);
    await assert.rejects(fs.stat(stale), { code: "ENOENT" });
    const other = path.join(root, "other");
    await fs.rename(pkg, other);
    await fs.symlink(other, pkg, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => stageRuntime(root), /Invalid runtime staging directory/);
    assert.ok((await fs.stat(path.join(other, "cli.py"))).size);
});

test("the staged runtime handles a workbench JSON request and imports offline without site packages", async t => {
    const { root } = await fixture(t);
    stageRuntime(root);
    const runtime = await findPortableRuntime({ extensionPath: root });
    if (!runtime) return t.skip("No compatible system Python");
    const client = new AgentClient({ executable: runtime.python, prefix: ["-I", "-S", "-B", runtime.cli],
        stateDir: path.join(root, "test state") });
    assert.match((await client.call("help", {})).help, /harmony-agent/);
    await promisify(execFile)(runtime.python, ["-I", "-S", "-B", "-c",
        "import sys;sys.path.insert(0,sys.argv[1]);import harmony_agent.core,harmony_agent.mcp,harmony_agent.transport", runtime.src],
    { timeout: 5000, windowsHide: true });
});

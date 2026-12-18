"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { findCli, findWorkspaceCli } = require("../src/cliDiscovery");

async function fixture(t, platform = "darwin") {
    const systemRoot = await fs.mkdtemp(path.join(os.tmpdir(), "harmony cli "));
    t.after(() => fs.rm(systemRoot, { recursive: true, force: true }));
    const home = path.join(systemRoot, "Users", "测试 Account");
    const find = (env = {}) => findCli({ env, platform, home, systemRoot });
    async function put(file) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, "fixture only", { mode: 0o755 });
        return file;
    }
    return { find, home, put, systemRoot };
}

test("explicit CLI path or command wins; a broken override never selects a different install", async t => {
    const { find, home, put } = await fixture(t);
    const cli = await put(path.join(home, ".local", "bin", "harmony-agent"));
    const custom = await put(path.join(home, "company tools", "managed-cli"));
    const PATH = [path.dirname(cli), path.dirname(custom)].join(path.delimiter);
    assert.equal(await find({ PATH, HARMONY_AGENT_CLI: custom }), custom);
    assert.equal(await find({ PATH, HARMONY_AGENT_CLI: '"' + custom + '"' }), custom);
    assert.equal(await find({ PATH, HARMONY_AGENT_CLI: "~/company tools/managed-cli" }), custom);
    assert.equal(await find({ PATH, HARMONY_AGENT_CLI: "managed-cli" }), custom);
    assert.equal(await find({ PATH, HARMONY_AGENT_CLI: "missing" }), undefined);
    assert.equal(await find({ PATH, HARMONY_AGENT_CLI: path.join(home, "missing") }), undefined);
    assert.equal(await find({ PATH, HARMONY_AGENT_CLI: path.dirname(custom) }), undefined);
});

test("PATH is ordered, ignores directories named like the CLI, and takes precedence over active venvs", async t => {
    const { find, home, put } = await fixture(t);
    const bad = path.join(home, "bad");
    await fs.mkdir(path.join(bad, "harmony-agent"), { recursive: true });
    const first = await put(path.join(home, "first", "harmony-agent"));
    const second = await put(path.join(home, "second", "harmony-agent"));
    const env = { PATH: ["", ".", bad, path.dirname(first), path.dirname(second)].join(path.delimiter),
        VIRTUAL_ENV: path.join(home, "active") };
    const active = await put(path.join(env.VIRTUAL_ENV, "bin", "harmony-agent"));
    await put(path.join(home, ".local", "bin", "harmony-agent"));
    assert.equal(await find(env), first);
    assert.equal(await find({ VIRTUAL_ENV: env.VIRTUAL_ENV }), active);
    assert.equal(await find({ CONDA_PREFIX: env.VIRTUAL_ENV }), active);
});

test("Finder launch can resolve isolated pipx, uv, and user bin installations without PATH", async t => {
    const { find, home, put } = await fixture(t);
    for (const prefix of [".local/share/pipx/venvs", ".local/pipx/venvs", "Library/Application Support/pipx/venvs",
        ".local/share/uv/tools"]) {
        const file = await put(path.join(home, prefix, "harmony-automation-agent", "bin", "harmony-agent"));
        assert.equal(await find(), file);
        await fs.unlink(file);
    }
    const cli = await put(path.join(home, ".local", "bin", "harmony-agent"));
    assert.equal(await find({ PATH: path.join(home, "empty") }), cli);
});

test("macOS discovers Python.framework, both Homebrew prefixes and numeric user Python versions", async t => {
    const { find, home, put, systemRoot } = await fixture(t);
    for (const prefix of ["Library/Frameworks/Python.framework/Versions/3.13", "usr/local", "opt/homebrew"]) {
        const file = await put(path.join(systemRoot, prefix, "bin", "harmony-agent"));
        assert.equal(await find(), file);
    }
    const user = path.join(home, "Library", "Python");
    await put(path.join(user, "3.9", "bin", "harmony-agent"));
    const cli = await put(path.join(user, "3.12", "bin", "harmony-agent"));
    await put(path.join(user, "unexpected", "bin", "harmony-agent"));
    assert.equal(await find(), cli);
});

test("global search ignores workspaces and arbitrary pyenv installations", async t => {
    const { find, home, put } = await fixture(t);
    const project = path.join(home, "project");
    const cli = await put(path.join(project, ".venv", "bin", "harmony-agent"));
    const pyenv = await put(path.join(home, ".pyenv", "versions", "3.12.0", "bin", "harmony-agent"));
    await put(path.join(home, ".venv", "bin", "harmony-agent"));
    assert.equal(await find(), undefined);
    assert.equal(await find({ PYENV_VERSION: "3.12.0" }), pyenv);
    assert.equal(await findWorkspaceCli(project, "darwin"), cli);
    assert.equal(await findWorkspaceCli(path.join(project, "child"), "linux"), undefined);
    assert.equal(await findWorkspaceCli(".", "darwin"), undefined);
});

test("Windows discovers per-user pip scripts, .exe commands and workspace virtual environments", async t => {
    const { find, home, put } = await fixture(t, "win32");
    const file = await put(path.join(home, "AppData", "Local", "Programs", "Python", "Python312", "Scripts", "harmony-agent.exe"));
    assert.equal(await find(), file);
    const roaming = await put(path.join(home, "AppData", "Roaming", "Python", "Python313", "Scripts", "harmony-agent.exe"));
    assert.equal(await find(), roaming);
    const cli = await put(path.join(home, ".venv", "Scripts", "harmony-agent.exe"));
    assert.equal(await findWorkspaceCli(home, "win32"), cli);
    assert.equal(await find({ Path: '"' + path.dirname(cli) + '"', HARMONY_AGENT_CLI: "harmony-agent" }), cli);
    assert.equal(await find({ HARMONY_AGENT_CLI: cli.slice(0, -4) }), cli);
});

test("Linux resolves system installs without PATH", async t => {
    const { find, put, systemRoot } = await fixture(t, "linux");
    const cli = await put(path.join(systemRoot, "usr", "local", "bin", "harmony-agent"));
    assert.equal(await find(), cli);
});

test("POSIX skips non-executable files and dangling symlinks", { skip: process.platform === "win32" }, async t => {
    const { find, home, put } = await fixture(t);
    const cli = await put(path.join(home, ".local", "bin", "harmony-agent"));
    await fs.chmod(cli, 0o644);
    assert.equal(await find(), undefined);
    await fs.unlink(cli);
    await fs.symlink(path.join(home, "missing"), cli);
    assert.equal(await find(), undefined);
});

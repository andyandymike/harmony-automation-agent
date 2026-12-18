"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const distribution = "harmony-automation-agent";

async function executable(file, windows) {
    if (!path.isAbsolute(file) || (windows && !/\.exe$/i.test(file))) return;
    try {
        if (!(await fs.stat(file)).isFile()) return;
        await fs.access(file, windows ? constants.F_OK : constants.X_OK);
        return path.normalize(file);
    } catch { /* Skip missing, unreadable and dangling entries. */ }
}

// Only inspect direct children of known Python installation roots.
async function versionBins(root, pattern, bin) {
    if (!path.isAbsolute(root)) return [];
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    return entries.filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && pattern.test(entry.name))
        .map(entry => entry.name).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
        .slice(0, 12).map(name => path.join(root, name, bin));
}

async function findCli({ env = process.env, platform = process.platform, home = os.homedir(),
    systemRoot = path.parse(process.execPath).root } = {}) {
    const windows = platform === "win32";
    const bin = windows ? "Scripts" : "bin";
    const override = env.HARMONY_AGENT_CLI;
    const expand = input => input.replace(/^"(.*)"$/, "$1").replace(/^~(?=[/\\])/, () => home);
    let name = override ? expand(override) : "harmony-agent";
    if (!name) return;
    if (windows && !path.extname(name)) name += ".exe";
    if (path.isAbsolute(name) || /[/\\]/.test(name)) return executable(name, windows);

    const visited = new Set();
    async function search(dirs) {
        for (const dir of dirs) {
            // Never resolve empty/relative PATH entries against a project or the extension host.
            if (!dir || !path.isAbsolute(dir) || visited.has(dir)) continue;
            visited.add(dir);
            const found = await executable(path.join(dir, name), windows);
            if (found) return found;
        }
    }
    const systemPath = env.PATH || (windows && env.Path) || "";
    const onPath = await search(systemPath.split(path.delimiter).map(expand));
    if (onPath || override) return onPath;

    const active = [env.VIRTUAL_ENV, env.CONDA_PREFIX].filter(Boolean).map(dir => path.join(dir, bin));
    if (env.PYENV_VERSION && /^[\w][\w.-]*$/.test(env.PYENV_VERSION))
        active.push(path.join(env.PYENV_ROOT || path.join(home, ".pyenv"), "versions", env.PYENV_VERSION, bin));

    const local = path.join(home, ".local");
    const data = env.XDG_DATA_HOME || path.join(local, "share");
    const pipxHomes = [env.PIPX_HOME, path.join(data, "pipx"), path.join(local, "pipx")];
    if (windows) pipxHomes.push(path.join(home, "pipx"));
    if (platform === "darwin") pipxHomes.push(path.join(home, "Library", "Application Support", "pipx"));
    const userCli = await search([
        ...active, env.PIPX_BIN_DIR, env.UV_TOOL_BIN_DIR, env.PYTHONUSERBASE && path.join(env.PYTHONUSERBASE, bin),
        path.join(local, "bin"),
        ...pipxHomes.filter(Boolean).map(dir => path.join(dir, "venvs", distribution, bin)),
        path.join(env.UV_TOOL_DIR || path.join(data, "uv", "tools"), distribution, bin),
    ]);
    if (userCli) return userCli;

    // VS Code opened from Finder may not see Homebrew or user-level pip installations on PATH.
    if (platform === "darwin") {
        const user = await search(await versionBins(path.join(home, "Library", "Python"), /^3\.\d+$/, bin));
        if (user) return user;
        const framework = path.join(systemRoot, "Library", "Frameworks", "Python.framework", "Versions");
        const system = await search([path.join(systemRoot, "opt", "homebrew", bin),
            path.join(systemRoot, "usr", "local", bin), path.join(framework, "Current", bin)]);
        if (system) return system;
        return search(await versionBins(framework, /^3\.\d+$/, bin));
    }
    if (windows) {
        const roaming = env.APPDATA || path.join(home, "AppData", "Roaming");
        const appData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
        for (const root of [path.join(roaming, "Python"), path.join(appData, "Programs", "Python")]) {
            const found = await search(await versionBins(root, /^Python3\d+$/i, bin));
            if (found) return found;
        }
        return;
    }
    return search([path.join(systemRoot, "usr", "local", bin), path.join(systemRoot, "usr", bin)]);
}

// Workspace-local candidates need their own trust/selection policy in the workbench.
async function findWorkspaceCli(folderPath, platform = process.platform) {
    if (!folderPath || !path.isAbsolute(folderPath)) return;
    const windows = platform === "win32";
    return executable(path.join(folderPath, ".venv", windows ? "Scripts/harmony-agent.exe" : "bin/harmony-agent"), windows);
}

module.exports = { findCli, findWorkspaceCli };

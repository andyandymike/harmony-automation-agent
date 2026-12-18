"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function executable(file) {
    try {
        if (!(await fs.stat(file)).isFile()) return;
        await fs.access(file, fs.constants.X_OK);
        return file;
    } catch {
        // A missing or unreadable installation must not prevent checking other locations.
    }
}

async function children(root, pattern) {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    return entries.filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && pattern.test(entry.name))
        .map(entry => entry.name)
        .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
        .slice(0, 12);
}

// Only inspect known SDK layouts and one level of version names. Never walk an installation tree.
async function fromSdk(root, name) {
    if (!(await fs.stat(root).catch(() => undefined))?.isDirectory()) return;
    const version = /^(?:\d|api[-_ ]?\d|(?:open)?harmony(?:os)?[-_ ])/i;
    const inVersion = async folder =>
        await executable(path.join(folder, "openharmony", "toolchains", name)) ||
        executable(path.join(folder, "toolchains", name));
    const standard = await inVersion(path.join(root, "default")) || await inVersion(root);
    if (standard) return standard;
    for (const entry of await children(root, version)) {
        const file = await inVersion(path.join(root, entry));
        if (file) return file;
    }
    const tools = path.join(root, "toolchains");
    for (const entry of await children(tools, version)) {
        const file = await executable(path.join(tools, entry, name));
        if (file) return file;
    }
}

function installations(platform, home, env, systemRoot) {
    const system = relative => path.join(systemRoot, relative);
    if (platform === "darwin") return {
        applicationDirs: [system("Applications"), path.join(home, "Applications")],
        sdkRoots: [path.join(home, "Library", "Huawei", "Sdk"), path.join(home, "Library", "OpenHarmony", "Sdk"),
            path.join(home, "Library", "HarmonyOS", "Sdk"), path.join(home, "command-line-tools", "sdk"),
            system("opt/command-line-tools/sdk")],
        binDirs: [system("opt/homebrew/bin"), system("usr/local/bin")],
    };
    if (platform === "win32") {
        const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
        const programs = [env.ProgramFiles, env["ProgramFiles(x86)"], path.join(local, "Programs")].filter(Boolean);
        return {
            applicationDirs: programs.flatMap(root => [path.join(root, "Huawei"), root]),
            sdkRoots: [path.join(local, "Huawei", "Sdk"), path.join(home, "command-line-tools", "sdk")],
            binDirs: [],
        };
    }
    return {
        applicationDirs: [system("opt"), system("opt/huawei"), path.join(home, "Applications")],
        sdkRoots: [path.join(home, "Huawei", "Sdk"), path.join(home, "command-line-tools", "sdk")],
        binDirs: [system("usr/local/bin"), system("usr/bin")],
    };
}

async function findHdc({ env = process.env, platform = process.platform, home = os.homedir(),
    systemRoot = path.parse(process.execPath).root, applicationDirs, sdkRoots, binDirs } = {}) {
    const windows = platform === "win32";
    const name = windows ? "hdc.exe" : "hdc";
    const absolute = input => {
        if (!input) return;
        const expanded = input.replace(/^"(.*)"$/, "$1").replace(/^~(?=[/\\])/, () => home);
        // An empty or relative PATH entry could otherwise select a workspace binary.
        if (path.isAbsolute(expanded)) return path.normalize(expanded);
    };
    const searchPath = async command => {
        const dirs = (env.PATH || (windows && env.Path) || "").split(path.delimiter);
        for (const dir of dirs.map(absolute).filter(Boolean)) {
            const file = await executable(path.join(dir, command));
            if (file) return file;
        }
    };

    // Match the Python transport: an explicit choice is binding even when it is broken.
    if (env.HARMONY_HDC) {
        const target = env.HARMONY_HDC.replace(/^"(.*)"$/, "$1");
        const file = windows && !path.extname(target) ? target + ".exe" : target;
        if (windows && !/\.exe$/i.test(file)) return;
        const full = absolute(file);
        if (full) return executable(full);
        if (!/[/\\:]/.test(file)) return searchPath(file);
        return;
    }
    if (env.HDC_HOME) {
        const base = absolute(env.HDC_HOME);
        if (!base) return;
        if (!windows || /\.exe$/i.test(base)) {
            const file = await executable(base);
            if (file) return file;
        }
        return executable(path.join(base, name));
    }
    const onPath = await searchPath(name);
    if (onPath) return onPath;

    const defaults = installations(platform, home, env, systemRoot);
    const roots = new Set();
    const check = async dir => {
        if (!dir || roots.has(dir)) return;
        roots.add(dir);
        return fromSdk(dir, name);
    };
    for (const key of ["HARMONY_COMMAND_LINE_TOOLS", "DEVECO_SDK_HOME", "OHOS_SDK_HOME",
        "HARMONY_SDK_HOME", "HARMONYOS_SDK_HOME", "HOS_SDK_HOME", "DEVECO_HOME"]) {
        const root = absolute(env[key]);
        if (!root) continue;
        const file = await check(path.join(root, "sdk")) || await check(root) ||
            (platform === "darwin" && root.endsWith(".app") && await check(path.join(root, "Contents", "sdk")));
        if (file) return file;
    }

    for (const dir of (applicationDirs ?? defaults.applicationDirs).map(absolute).filter(Boolean)) {
        const mac = platform === "darwin";
        // The standard bundle can be used without listing applications on managed machines.
        const app = entry => check(mac ? path.join(dir, entry, "Contents", "sdk") : path.join(dir, entry, "sdk"));
        const standard = mac ? await app("DevEco-Studio.app") || await app("DevEco Studio.app") : await app("DevEco Studio");
        if (standard) return standard;
        const pattern = mac ? /^DevEco[- ]?Studio(?:[-_. ].*)?\.app$/i : /^DevEco[- ]?Studio(?:[-_. ].*)?$/i;
        for (const entry of await children(dir, pattern)) {
            const file = await app(entry);
            if (file) return file;
        }
        const tools = await check(path.join(dir, "command-line-tools", "sdk"));
        if (tools) return tools;
    }
    for (const root of (sdkRoots ?? defaults.sdkRoots).map(absolute).filter(Boolean)) {
        const file = await check(root);
        if (file) return file;
    }
    for (const dir of (binDirs ?? defaults.binDirs).map(absolute).filter(Boolean)) {
        const file = await executable(path.join(dir, name));
        if (file) return file;
    }
}

module.exports = { findHdc };

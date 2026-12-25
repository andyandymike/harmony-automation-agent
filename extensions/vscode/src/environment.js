"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { findHdc } = require("./hdcDiscovery");
const { findCli, findWorkspaceCli } = require("./cliDiscovery");
const { findPortableRuntime, pythonStamp } = require("./portableRuntime");
const { cliInterpreter } = require("./aiIntegration");

const keys = ["hdcPath", "cliPath", "mcpPythonPath"];
const savedKey = "autoDetectedPaths";
const probeKey = "verifiedBundledPython";
const venvKey = "approvedWorkspaceCli";

function within(folder, file) {
    if (process.platform === "darwin") {
        folder = folder.toLowerCase();
        file = file.toLowerCase();
    }
    const rel = path.relative(folder, file);
    return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

async function inWorkspace(file, folders) {
    if (!file || !path.isAbsolute(file)) return false;
    const target = await fs.realpath(file).catch(() => file);
    return folders.some(root => within(root, file) || within(root, target));
}

async function usable(file) {
    if (!file) return false;
    try {
        await fs.access(file, fs.constants.X_OK);
        return (await fs.stat(file)).isFile();
    } catch { return false; }
}

// The UI extension runs locally. Only populate machine settings on workbench use, never on
// extension activation, background MCP completion, or while a project manifest is selected.
class Environment {
    constructor(vscode, context, language, active, options = {}) {
        this.vscode = vscode;
        this.context = context;
        this.language = language;
        this.active = active;
        this.options = options;
        this.paths = {};
        this.atRead = {};
        this.saved = context.globalState.get(savedKey, {});
        this.probe = context.globalState.get(probeKey);
    }

    get config() { return this.vscode.workspace.getConfiguration("harmonyAgent"); }
    words(en, zh) { return /^zh/i.test(this.language()) ? zh : en; }

    // Machine settings can be read-only on managed machines. Retain results in this window,
    // but always give a subsequent manual edit priority over the cached value.
    value(key) {
        const value = this.config.get(key);
        return value === this.atRead[key] && Object.hasOwn(this.paths, key) ? this.paths[key] : value;
    }

    async ensure(interactive, force = false, {deferSave = false} = {}) {
        if (!this.active()) return;
        if (this.pending) {
            await this.pending;
            return this.ensure(interactive, force, {deferSave});
        }
        // Device lookup can use the verified paths as soon as they're in memory.
        // Keep the entire transaction serialized, including settings and ownership writes.
        let available;
        const ready = deferSave && interactive && !force && new Promise(resolve => { available = resolve; });
        this.pending = this.refresh(interactive, force, available).finally(() => { this.pending = undefined; });
        return ready ? Promise.race([ready, this.pending]) : this.pending;
    }

    async reusable(interactive) {
        if (interactive && this.missing) return false;
        const files = interactive ? new Set([...Object.values(this.paths), ...this.candidates]) : [];
        const checks = [...files].filter(file => file && path.isAbsolute(file)).map(usable);
        if (this.portable) {
            const {python} = this.portable;
            // Follow the configured symlink again. The original target may still
            // exist even after an interpreter upgrade redirects this link.
            const configured = this.paths.mcpPythonPath;
            const source = configured && path.isAbsolute(configured) ? configured : python;
            checks.push(fs.stat(source).then(file => pythonStamp(python, file) === this.probe, () => false));
        }
        return (await Promise.all(checks)).every(Boolean);
    }

    async refresh(interactive, force, available) {
        const roots = (this.vscode.workspace.workspaceFolders || [])
            .filter(folder => folder.uri.scheme === "file").map(folder => folder.uri.fsPath);
        const before = Object.fromEntries(keys.map(k => [k, this.config.get(k)]));
        const env = this.options.env || process.env;
        const signature = paths => JSON.stringify([roots, env.HARMONY_AGENT_CLI, env.HARMONY_HDC, env.HDC_HOME, paths]);
        const same = !force && this.signature === signature(before);
        const reuse = same && await this.reusable(interactive);
        if (reuse && (this.initialized || !interactive)) return;
        if (!this.active()) return;
        if (force) this.offered = undefined;
        this.signature = undefined;
        const completed = await this.detect(roots, before, interactive, {reuse, force, available});
        if (completed && this.active()) {
            this.signature = signature(this.atRead);
            this.initialized = interactive;
        }
    }

    async workspaceCli(roots, interactive) {
        const store = this.context.workspaceState;
        const approved = store.get(venvKey);
        const choices = (await Promise.all(roots.map(root => findWorkspaceCli(root, this.options.platform)))).filter(Boolean);
        if (approved && choices.includes(approved)) return approved;
        if (!interactive || !choices.length || !this.active()) return;
        const cached = JSON.stringify(choices);
        if (this.offered === cached) return;
        this.offered = cached;
        const w = this.words.bind(this);
        const picked = await this.vscode.window.showQuickPick(choices.map(file => ({
            label: path.basename(path.dirname(path.dirname(path.dirname(file)))) || file,
            detail: file, file
        })), {
            title: w("Use a project’s Harmony Agent in this workspace?", "在此工作区使用项目里的 Harmony Agent？"),
            placeHolder: w("Select a trusted executable. Escape skips the project environment.",
                "选择你信任的可执行文件。按 Esc 跳过项目环境。")
        });
        if (!picked || !this.active() || !choices.includes(picked.file) || !await usable(picked.file)) return;
        await store.update(venvKey, picked.file);
        return picked.file;
    }

    async detect(roots, before, interactive, {reuse, force, available}) {
        const options = this.options;
        const env = options.env || process.env;
        const folders = [...roots, ...await Promise.all(roots.map(dir => fs.realpath(dir).catch(() => dir)))];
        const owned = key => Boolean(before[key]) && this.saved[key] === before[key];
        const replace = async key => !before[key] || owned(key) && !await usable(before[key]);
        // A background MCP request may already have located the system tools.
        // Still run the interactive workspace selection and ownership checks.
        const [hdc, cli] = reuse ? this.candidates : await Promise.all([
            replace("hdcPath").then(auto => auto ? findHdc(options) : before.hdcPath),
            replace("cliPath").then(auto => auto ? findCli(options) : before.cliPath),
        ]);
        if (!this.active()) return;
        const picked = this.pickedHdc;
        const paths = { hdcPath: picked && picked.previous === before.hdcPath && await usable(picked.file) ? picked.file : hdc,
            cliPath: cli };
        // Never promote a project executable to other workspaces, including through a symlink.
        const projectCli = (!before.cliPath || owned("cliPath") && cli !== before.cliPath) &&
            !env.HARMONY_AGENT_CLI && await inWorkspace(cli, folders);
        if (projectCli) paths.cliPath = undefined;
        if (!paths.cliPath && !env.HARMONY_AGENT_CLI)
            paths.cliPath = await this.workspaceCli(roots, interactive);
        if (!this.active()) return;
        const local = await inWorkspace(paths.cliPath, folders);
        const infer = await replace("mcpPythonPath") || (owned("mcpPythonPath") && this.saved.cliPath !== paths.cliPath);
        paths.mcpPythonPath = infer ? (paths.cliPath && await cliInterpreter(paths.cliPath).catch(() => undefined)) : before.mcpPythonPath;
        let verified;
        const portable = !paths.cliPath && !env.HARMONY_AGENT_CLI ? await findPortableRuntime({
            ...options, extensionPath: this.context.extensionPath, workspaceFolders: folders,
            pythonPath: paths.mcpPythonPath || (reuse ? this.portable?.python : undefined),
            previousProbe: force ? undefined : this.probe, onVerified: stamp => { verified = stamp; },
        }) : undefined;
        if (portable && !paths.mcpPythonPath) paths.mcpPythonPath = portable.python;
        if (!this.active() || keys.some(key => this.config.get(key) !== before[key])) return;
        this.candidates = [hdc, cli];
        if (verified || force) this.probe = verified;
        this.paths = paths;
        this.atRead = { ...before };
        this.portable = portable;
        this.blockAmbientCli = projectCli && !paths.cliPath && !portable;
        this.missing = !paths.hdcPath || !(paths.cliPath || portable);
        this.unsaved = [];
        if (!interactive) return true;
        available?.();
        const saved = { ...this.saved };
        for (const key of keys) {
            if (!this.active()) break;
            const value = paths[key];
            if (!owned(key)) delete saved[key];
            if ((before[key] && !owned(key)) || value === before[key]) continue;
            if ((local && key !== "hdcPath") || await inWorkspace(value, folders)) continue;
            if (!value && !owned(key)) continue;
            if (!this.active() || this.config.get(key) !== before[key]) continue;
            try {
                await this.config.update(key, value, this.vscode.ConfigurationTarget.Global);
                this.atRead[key] = value;
                if (value) saved[key] = value;
                else delete saved[key];
            } catch { this.unsaved.push(key); }
        }
        if (JSON.stringify(saved) !== JSON.stringify(this.saved)) {
            this.saved = saved;
            await this.context.globalState.update(savedKey, saved).catch(() => {});
        }
        if ((verified || force) && this.context.globalState.get(probeKey) !== verified)
            await this.context.globalState.update(probeKey, verified).catch(() => {});
        return true;
    }

    async pickHdc() {
        const w = this.words.bind(this);
        const previous = this.config.get("hdcPath");
        const [uri] = await this.vscode.window.showOpenDialog({
            title: w("Choose DevEco Studio, the SDK folder or HDC", "选择 DevEco Studio、SDK 目录或 HDC 文件"),
            openLabel: w("Use this installation", "使用所选工具"), canSelectFiles: true, canSelectFolders: true,
            canSelectMany: false, availableFileSystems: ["file"]
        }) || [];
        if (!uri || uri.scheme !== "file" || !this.active()) return;
        const root = uri.fsPath;
        const selected = /^hdc(?:\.exe)?$/i.test(path.basename(root)) ? {HARMONY_HDC:root} : {DEVECO_HOME:root};
        const file = await findHdc({ ...this.options, env: selected, applicationDirs: [root], sdkRoots: [], binDirs: [root] });
        if (!file) throw new Error(w("No executable HDC was found there. Check that the SDK tools are installed.",
            "所选位置没有可执行的 HDC，请检查是否已安装 SDK 工具。"));
        if (!this.active() || previous !== this.config.get("hdcPath")) return;
        try {
            await this.config.update("hdcPath", file, this.vscode.ConfigurationTarget.Global);
        } catch {
            this.pickedHdc = { previous, file };
            void this.vscode.window.showWarningMessage(w("Cannot save settings. Using this HDC in this window.",
                "无法写入设置，已在本窗口使用所选 HDC。"));
        }
        await this.ensure(true, true);
    }

    async show(runtime) {
        const w = this.words.bind(this);
        const hdc = runtime?.hdc || this.value("hdcPath");
        const cli = runtime?.cli || this.value("cliPath");
        const python = runtime?.python || this.value("mcpPythonPath");
        const line = async (name, file, missing) => {
            const invalid = file && path.isAbsolute(file) && !(name === "CLI" && runtime) && !await usable(file);
            return name + "  ·  " + (file || missing) + (invalid ? w(" (unavailable)", "（不可用）") : "");
        };
        const details = [
            await line("HDC", hdc, w("Install the DevEco SDK or Command Line Tools", "请安装 DevEco SDK 或命令行工具")),
            runtime && runtime === this.portable ? w("CLI  ·  Included with the extension", "CLI  ·  使用插件内置运行时")
                : await line("CLI", cli, w("Check the CLI or install Python 3.10+", "请检查 CLI 或安装 Python 3.10+")),
            await line("Python", python, w("No matching interpreter found", "未找到匹配的解释器"))
        ];
        if (this.unsaved?.length && (!runtime || runtime === this.portable))
            details.push(w("Settings are read-only. Using detected paths in this window.", "无法写入设置，本窗口仍使用检测到的路径。"));
        const settings = w("Open settings", "打开设置");
        const choose = w("Choose DevEco or SDK…", "选择 DevEco 或 SDK…");
        const offer = (!runtime || runtime === this.portable) && (!hdc || path.isAbsolute(hdc) && !await usable(hdc));
        const result = await this.vscode.window.showInformationMessage(
            runtime && runtime !== this.portable ? w("Project runtime in use", "当前使用项目运行时") :
                w("Harmony Agent environment", "Harmony Agent 环境检测"), { modal: true, detail: details.join("\n\n") },
            ...(offer ? [choose] : []), settings);
        if (result === choose) await this.pickHdc();
        if (result === settings) await this.vscode.commands.executeCommand("workbench.action.openSettings", "harmonyAgent");
    }
}

module.exports = { Environment };

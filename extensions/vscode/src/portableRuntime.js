"use strict";

const { execFile } = require("node:child_process");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const execute = promisify(execFile);

async function versions(root, pattern) {
    if (!path.isAbsolute(root)) return [];
    const names = await fs.readdir(root).catch(() => []);
    return names.filter(name => pattern.test(name))
        .sort((a, b) => b.localeCompare(a, "en", { numeric: true })).slice(0, 8);
}

// GUI launches on macOS often have only the Apple system paths in PATH.
async function* systemPythons({ platform, env, home,
    brewPrefixes = ["/opt/homebrew", "/usr/local"],
    frameworkRoots = ["/Library/Frameworks", path.join(home, "Library", "Frameworks")],
    developerRoots = ["/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer"],
}) {
    if (platform === "darwin") {
        for (const prefix of brewPrefixes) yield path.join(prefix, "bin", "python3");
        for (const prefix of brewPrefixes) {
            const root = path.join(prefix, "opt");
            for (const name of await versions(root, /^python@3\.\d{2}$/)) {
                yield path.join(root, name, "bin", name.replace("@", ""));
            }
        }
        for (const prefix of frameworkRoots) {
            const root = path.join(prefix, "Python.framework", "Versions");
            for (const name of await versions(root, /^3\.\d{2}$/)) yield path.join(root, name, "bin", "python3");
        }
        for (const root of developerRoots) yield path.join(root, "usr", "bin", "python3");
        // A managed Mac may only allow a Python installed under the user's home.
        // Bypass version-manager shims which may consult project files or install a new interpreter.
        const pyenv = path.join(env.PYENV_ROOT || path.join(home, ".pyenv"), "versions");
        for (const name of await versions(pyenv, /^3\.\d{2}\.\d+$/)) yield path.join(pyenv, name, "bin", "python3");
        const uv = env.UV_PYTHON_INSTALL_DIR || path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "uv", "python");
        for (const name of await versions(uv, /^cpython-3\.\d{2}\.\d+-macos-(aarch64|x86_64)-none$/)) {
            yield path.join(uv, name, "bin", "python3");
        }
    } else if (platform === "win32") {
        for (const root of [path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Programs", "Python"),
            env.ProgramFiles, env["ProgramFiles(x86)"]]) {
            if (!root || !path.isAbsolute(root)) continue;
            for (const version of await versions(root, /^Python3\d{2}(?:-32|-arm64)?$/i)) {
                yield path.join(root, version, "python.exe");
            }
        }
    } else {
        yield "/usr/local/bin/python3";
        yield "/usr/bin/python3";
    }
}

async function* candidates(options) {
    const { pythonPath, env, platform } = options;
    if (pythonPath && path.isAbsolute(pythonPath)) {
        yield pythonPath;
        return;
    }
    if (!pythonPath) yield* systemPythons(options);
    if (pythonPath && /[/\\]/.test(pythonPath)) return;
    const names = pythonPath ? [platform === "win32" && !path.extname(pythonPath) ? pythonPath + ".exe" : pythonPath]
        : platform === "win32" ? ["python.exe", "python3.exe"] : ["python3", "python"];
    for (const dir of (env.PATH || env.Path || "").split(path.delimiter).filter(path.isAbsolute).slice(0, 96)) {
        for (const name of names) yield path.join(dir, name);
    }
}

// Reuse a successful version check only for the same interpreter on disk.
// This never supplies a path or bypasses the workspace / executable checks.
function pythonStamp(python, file) {
    return JSON.stringify(["3.10+", python, file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs]);
}

async function findPortableRuntime({ extensionPath, env = process.env, platform = process.platform,
    home = os.homedir(), workspaceFolders = [], run = execute, previousProbe, onVerified, ...options } = {}) {
    if (!extensionPath || !path.isAbsolute(extensionPath)) return;
    const src = path.join(extensionPath, "dist", "runtime");
    const cli = path.join(src, "start.py");
    for (const file of [cli, path.join(src, "harmony_agent", "cli.py")]) {
        if (!(await fs.lstat(file).catch(() => undefined))?.isFile()) return;
    }
    // An inherited PATH can contain a workspace executable. Exclude both paths and symlink targets.
    const normalize = filename => platform === "linux" ? path.resolve(filename) : path.resolve(filename).toLowerCase();
    const roots = new Set();
    for (const folder of workspaceFolders) {
        const dir = typeof folder === "string" ? folder : folder?.uri?.fsPath;
        if (!dir || !path.isAbsolute(dir)) continue;
        roots.add(normalize(dir));
        roots.add(normalize(await fs.realpath(dir).catch(() => dir)));
    }
    function excluded(file) {
        const name = normalize(file);
        if (platform === "win32" && (/^\\\\/.test(name) || name.split(path.sep).includes("windowsapps"))) return true;
        if (platform === "darwin" && /^\/usr\/bin\/python/.test(name)) return true;
        if (name.split(path.sep).some(part => part === "shims" || (!options.pythonPath && [".venv", "venv"].includes(part)))) return true;
        for (const root of roots) {
            const rel = path.relative(root, name);
            if (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep)) return true;
        }
        return false;
    }
    const tried = new Set();
    for await (const candidate of candidates({ ...options, env, platform, home })) {
        if (tried.size >= 5) break;
        if (!path.isAbsolute(candidate) || excluded(candidate)) continue;
        try {
            const python = await fs.realpath(candidate);
            if (excluded(python) || tried.has(normalize(python))) continue;
            const file = await fs.stat(python);
            if (!file.isFile()) continue;
            await fs.access(python, constants.X_OK);
            tried.add(normalize(python));
            const stamp = pythonStamp(python, file);
            if (stamp !== previousProbe) {
                const { stdout } = await run(python, ["-I", "-S", "-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
                    { cwd: src, timeout: 1500, maxBuffer: 4096, encoding: "utf8", windowsHide: true, shell: false });
                const version = /^(\d+)\.(\d+)$/.exec(stdout.trim());
                if (!version || +version[1] < 3 || (+version[1] === 3 && +version[2] < 10)) continue;
            }
            onVerified?.(stamp);
            return { python, cli, src };
        } catch { /* Missing, blocked or incompatible Python. Try the next installation. */ }
    }
}

module.exports = { findPortableRuntime, pythonStamp };

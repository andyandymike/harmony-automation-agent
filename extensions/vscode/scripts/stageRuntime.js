"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Explicit release inputs. Never include local Python experiments, caches or virtual environments.
const modules = [
    "__init__", "__main__", "bindings", "cli", "core", "errors", "execution", "gestures",
    "mcp", "observation", "persistence", "plans", "schema", "semantic", "state", "transport",
];
const launcher = `"""Start the bundled Harmony Agent, including under python -I -S."""
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from harmony_agent.cli import main

raise SystemExit(main())
`;

function directory(parent, name) {
    const target = path.join(parent, name);
    if (!fs.existsSync(target)) fs.mkdirSync(target);
    if (!fs.lstatSync(target).isDirectory()) throw new Error(`Invalid runtime staging directory: ${target}`);
    return target;
}

function stageRuntime(extensionPath = path.resolve(__dirname, "..")) {
    const source = path.resolve(__dirname, "../../../src/harmony_agent");
    if (!fs.lstatSync(source).isDirectory()) throw new Error(`Expected a local package directory: ${source}`);
    const files = modules.map(name => {
        const file = path.join(source, name + ".py");
        if (!fs.lstatSync(file).isFile()) throw new Error(`Expected a regular Python source: ${file}`);
        return [name + ".py", fs.readFileSync(file)];
    });
    const root = directory(directory(fs.realpathSync(extensionPath), "dist"), "runtime");
    const pkg = directory(root, "harmony_agent");

    // Check the whole staging area before replacing any generated file. No recursive cleanup.
    const previous = [];
    for (const folder of [root, pkg]) {
        for (const file of fs.readdirSync(folder, { withFileTypes: true })) {
            const full = path.join(folder, file.name);
            if (file.isSymbolicLink() || (file.isDirectory() && full !== pkg && file.name !== "__pycache__")) {
                throw new Error(`Unexpected runtime staging entry: ${full}`);
            }
            if (file.isFile() && file.name.endsWith(".py")) previous.push(full);
        }
    }
    for (const file of previous) fs.unlinkSync(file);
    for (const [name, contents] of files) fs.writeFileSync(path.join(pkg, name), contents, { flag: "wx" });
    fs.writeFileSync(path.join(root, "start.py"), launcher, { flag: "wx" });
}

if (require.main === module) stageRuntime();

module.exports = { stageRuntime };

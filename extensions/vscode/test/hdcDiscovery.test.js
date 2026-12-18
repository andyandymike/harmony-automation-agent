"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { findHdc } = require("../src/hdcDiscovery");

async function fixture(t) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "hdc discovery "));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const file = async relative => {
        const target = path.join(home, relative);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, "inert fixture", { mode: 0o700 });
        return target;
    };
    const find = (env = {}, options = {}) => findHdc({ env, platform: "darwin", home, systemRoot: path.join(home, "system"), ...options });
    return { home, file, find };
}

test("Finder without PATH locates a bundled DevEco SDK, preferring default over version folders", async t => {
    const { file, find } = await fixture(t);
    const prefix = "system/Applications/DevEco-Studio.app/Contents/sdk/";
    await file(prefix + "9/openharmony/toolchains/hdc");
    const recent = await file(prefix + "20/openharmony/toolchains/hdc");
    assert.equal(await find(), recent);
    const preferred = await file(prefix + "default/openharmony/toolchains/hdc");
    assert.equal(await find(), preferred);
});

test("macOS discovers a renamed Studio bundle with spaces but skips unrelated apps and nested files", async t => {
    const { file, find } = await fixture(t);
    await file("Applications/Other.app/Contents/sdk/default/openharmony/toolchains/hdc");
    await file("Applications/subfolder/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc");
    assert.equal(await find(), undefined);
    const hdc = await file("Applications/DevEco Studio 6.0.app/Contents/sdk/HarmonyOS-NEXT-DB5/openharmony/toolchains/hdc");
    assert.equal(await find(), hdc);
});

test("HDC_HOME accepts files and directories, explicit invalid selections never fall through", async t => {
    const { home, file, find } = await fixture(t);
    const homeHdc = await file("User SDK/toolchains/hdc");
    const other = await file("alternate/hdc");
    const env = { HDC_HOME: path.dirname(homeHdc), HARMONY_HDC: other };
    assert.equal(await find(env), other);
    assert.equal(await find({ ...env, HARMONY_HDC: path.join(home, "missing") }), undefined);
    assert.equal(await find({ HDC_HOME: "~/User SDK/toolchains" }), homeHdc);
    assert.equal(await find({ HDC_HOME: homeHdc }), homeHdc);
    assert.equal(await find({ HDC_HOME: path.join(home, "missing") }, { binDirs: [path.dirname(other)] }), undefined);
});

test("bare names use PATH and PATH takes priority over command-line tools and SDK roots", async t => {
    const { home, file, find } = await fixture(t);
    const platform = process.platform;
    const suffix = platform === "win32" ? ".exe" : "";
    const hdc = await file("tools/hdc" + suffix);
    const named = await file("tools/custom-hdc" + suffix);
    const bundle = await file("command-line-tools/sdk/default/openharmony/toolchains/hdc" + suffix);
    const sdk = await file("other/openharmony/toolchains/hdc" + suffix);
    const env = { HARMONY_COMMAND_LINE_TOOLS: path.join(home, "command-line-tools"),
        DEVECO_SDK_HOME: path.join(home, "other"), PATH: ["", ".", "subdir", path.dirname(hdc)].join(path.delimiter) };
    assert.equal(await find({ ...env, HARMONY_HDC: "custom-hdc" }, { platform }), named);
    assert.equal(await find({ ...env, HARMONY_HDC: "missing" }, { platform }), undefined);
    assert.equal(await find(env, { platform }), hdc);
    assert.equal(await find({ ...env, PATH: "" }, { platform }), bundle);
    assert.equal(await find({ DEVECO_SDK_HOME: env.DEVECO_SDK_HOME }, { platform }), sdk);
});

test("macOS checks user Library SDK and Homebrew-style bin directories", async t => {
    const { home, file, find } = await fixture(t);
    const bin = await file("system/opt/homebrew/bin/hdc");
    assert.equal(await find(), bin);
    const sdk = await file("Library/Huawei/Sdk/toolchains/6.0.0/hdc");
    assert.equal(await find(), sdk);
    const custom = await file("custom/sdk/default/openharmony/toolchains/hdc");
    assert.equal(await find({ OHOS_SDK_HOME: path.join(home, "custom", "sdk") }), custom);
});

test("other desktop installations support Windows toolchains and Linux command-line tools", async t => {
    const { home, file, find } = await fixture(t);
    const win = await file("Program Files/Huawei/DevEco Studio/sdk/default/openharmony/toolchains/hdc.exe");
    const linux = await file("system/opt/command-line-tools/sdk/default/openharmony/toolchains/hdc");
    assert.equal(await find({ ProgramFiles: path.join(home, "Program Files") }, { platform: "win32" }), win);
    assert.equal(await find({ HARMONY_HDC: '"' + win + '"' }, { platform: "win32" }), win);
    assert.equal(await find({ HDC_HOME: await file("bad.txt") }, { platform: "win32" }), undefined);
    assert.equal(await find({}, { platform: "linux" }), linux);
});

test("directories and non-executable files cannot become the discovered HDC", async t => {
    const { home, file, find } = await fixture(t);
    const hdc = await file("Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc/decoy");
    if (process.platform !== "win32") await fs.chmod(await file("bin/hdc"), 0o600);
    assert.equal(await find({}, { binDirs: [path.dirname(path.dirname(hdc)), path.join(home, "bin")] }), undefined);
});

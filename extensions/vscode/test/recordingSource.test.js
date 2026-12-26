"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { RecordingSource } = require("../src/recordingSource");

function profile() {
    const values = new Map();
    return {
        values,
        get: key => values.get(key),
        async update(key, value) {
            if (value === undefined) values.delete(key);
            else values.set(key, value);
        },
    };
}

async function record(source, location = "preview", overrides = {}) {
    const draft = {location:"auto", steps:[]};
    source.begin(draft);
    Object.assign(draft, {location, steps:[{command:"press", label:"private caption"}]}, overrides);
    await source.complete(draft);
    return draft;
}

test("two successful automatic preview sessions remember preview across restarts, with no draft data", async () => {
    const storage = profile();
    const first = new RecordingSource(storage);
    assert.equal(first.value,"auto");
    const draft = await record(first);
    await first.complete(draft);
    assert.equal(first.value,"auto");
    const second = new RecordingSource(storage);
    assert.equal(second.value,"auto");
    await record(second);
    assert.equal(second.value,"preview");
    assert.equal(new RecordingSource(storage).value,"preview");
    assert.deepEqual([...storage.values.values()],["preview"]);
});

test("a phone recording clears a partial preview preference without forcing phone-only recording", async () => {
    const storage = profile();
    const source = new RecordingSource(storage);
    await record(source);
    await record(source,"phone");
    await record(source);
    assert.equal(new RecordingSource(storage).value,"auto");
    await record(source);
    assert.equal(new RecordingSource(storage).value,"preview");
});

test("manual sources, empty recordings, forced preview fallback and unresolved actions never vote", async () => {
    const storage = profile();
    const source = new RecordingSource(storage);
    for (const location of ["phone","preview"]) {
        const draft = {location,steps:[{command:"press"}]};
        source.begin(draft);
        await source.complete(draft);
    }
    await record(source,"preview",{steps:[]});
    await record(source,"preview",{uncertain:{id:"lost"}});
    await record(source,"preview",{phoneUnavailable:true});
    await record(source,"preview",{phoneWarning:true});
    assert.equal(storage.values.size,0);
    await record(source);
    assert.equal(source.value,"auto");
});

test("explicit preview is immediate, and switching back to automatic overrides learning", async () => {
    const storage = profile();
    const source = new RecordingSource(storage);
    await source.select("preview");
    assert.equal(new RecordingSource(storage).value,"preview");
    await source.select("phone");
    assert.equal(source.value,"preview");
    await source.select("auto");
    const reopened = new RecordingSource(storage);
    await record(reopened);
    await record(reopened);
    assert.equal(reopened.value,"auto");
    assert.deepEqual([...storage.values.values()],["auto"]);
});

test("missing or failing profile writes do not interrupt recording", async () => {
    for (const storage of [undefined, {get:()=>"unknown",async update(){ throw new Error("read only"); }}]) {
        const source = new RecordingSource(storage);
        assert.equal(source.value,"auto");
        await record(source);
        await record(source);
        assert.equal(source.value,"preview");
        await source.select("auto");
        assert.equal(source.value,"auto");
    }
});

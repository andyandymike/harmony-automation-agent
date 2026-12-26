"use strict";

// Profile-local, unsynced. Store only the source or the first preview vote,
// never the recorded steps, device identity or workspace.
const key = "recordingSource";
const firstPreview = "preview-once";

class RecordingSource {
    constructor(storage) {
        this.storage = storage;
        this.preference = storage?.get(key);
        this.automatic = new WeakSet();
    }

    get value() {
        return this.preference === "preview" ? "preview" : "auto";
    }

    async remember(value) {
        if (this.preference === value) return;
        this.preference = value;
        try { await this.storage?.update(key, value); }
        catch { /* Keep the in-memory choice even if profile storage is unavailable. */ }
    }

    select(source) {
        if (source === "auto" || source === "preview") return this.remember(source);
    }

    begin(draft) {
        // The automatic source changes to phone or preview on the first action.
        if (draft.location === "auto") this.automatic.add(draft);
    }

    async complete(draft) {
        if (!this.automatic.delete(draft) || !draft.steps.length || draft.uncertain || draft.phoneUnavailable || draft.phoneWarning) return;
        // Choosing automatic explicitly opts out of learning, even after many
        // subsequent sessions that happened to start in the preview.
        if (this.preference === "auto" || this.preference === "preview") return;
        if (draft.location === "phone") await this.remember(undefined);
        if (draft.location === "preview")
            await this.remember(this.preference === firstPreview ? "preview" : firstPreview);
    }
}

module.exports = { RecordingSource };

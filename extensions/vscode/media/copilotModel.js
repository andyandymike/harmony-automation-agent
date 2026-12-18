import {actionButton, escapeHtml as h} from "./ui/controls.js";

export function copilotModelLocked(model) {
    return Boolean(model.busy || model.activeCopilotModel || model.explorationWorking || model.caseComposition?.working ||
        model.caseReview?.organization?.working || model.organizingCase);
}

// Model names come from the provider and may differ from the ID in settings.
export function copilotModelButton(model, t, inMenu = false) {
    if (model.aiProvider !== "copilot") return "";
    const active = model.activeCopilotModel;
    const name = active || model.copilotModel;
    const label = (active ? t.stationCopilotModel : t.stationSelectCopilotModel) + (name ? " · " + name : "");
    const disabled = copilotModelLocked(model);
    if (inMenu) return actionButton(t.stationSelectCopilotModel, {
        disabled, attrs: {"data-type":"selectCopilotModel", title:label},
    });
    if (model.tool !== "exploration" && !active) return "";
    return `<button type="button" id="station-copilot-model" class="station-link" data-type="selectCopilotModel"
        title="${h(label)}" aria-label="${h(label)}" ${disabled ? "disabled" : ""}>
        <span>Copilot</span><strong>${h(name || t.stationSelectModel)}</strong></button>`;
}

// A completed answer keeps the model used for that request even after a settings change.
export function resultModelLabel(result) {
    return result?.provider === "copilot" && result.modelName ? "Copilot · " + result.modelName : "";
}

export function resultModelMarkup(result) {
    const label = resultModelLabel(result);
    return label ? `<small class="ai-result-model">${h(label)}</small>` : "";
}

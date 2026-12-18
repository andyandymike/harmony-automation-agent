"use strict";

const messages = {
    unsupported: ["Embedded Copilot requires VS Code 1.91 or newer.", "内嵌 Copilot 需要 VS Code 1.91 或更新版本。"],
    unavailable: ["No Copilot model is available. Sign in to GitHub Copilot in VS Code and check your account’s model access.", "未找到可用的 Copilot 模型。请在 VS Code 登录 GitHub Copilot，并检查账号的模型访问权限。"],
    denied: ["Copilot denied model access. Check the extension’s model access and your organization’s Copilot settings.", "Copilot 拒绝了模型访问。请检查扩展的模型使用权限和组织的 Copilot 设置。"],
    empty: ["Copilot returned an empty response.", "Copilot 返回了空回复。"],
    missing: ["The selected Copilot model is unavailable. Choose another model in AI exploration or workbench settings.",
        "已选的 Copilot 模型不可用。请在「AI 探索」或工作台设置中重新选择模型。"],
    cancelled: ["Model selection cancelled. No request was sent to Copilot.", "已取消选择模型，未向 Copilot 发送请求。"],
    title: ["Select Copilot Model", "选择 Copilot 模型"],
    prompt: ["Choose the model for Harmony Agent tasks on this computer", "选择 Harmony Agent 在这台电脑上使用的模型"],
    current: ["Current", "当前"],
    inactive: ["Set the Copilot preference only. Codex remains the active provider.", "仅设置 Copilot 的模型偏好，当前提供方仍为 Codex。"],
};

function message(key,language) {
    return messages[key][/^zh/i.test(language) ? 1 : 0];
}

function modelError(key,language) {
    const error = new Error(message(key,language));
    if (key !== "empty") error.code = "COPILOT_" + key.toUpperCase();
    return error;
}

function explain(cause,language,modelId) {
    if (cause.code === "NoPermissions" || cause.code === "Blocked") return modelError("denied",language);
    if (cause.code === "NotFound") return modelError(modelId ? "missing" : "unavailable",language);
    return cause;
}

async function withCancellation(signal, action, cancel) {
    signal?.throwIfAborted();
    if (!signal) return action();
    let abort;
    const stopped = new Promise((_, reject) => {
        abort = () => { cancel?.(); reject(signal.reason); };
        signal.addEventListener("abort", abort, { once: true });
    });
    try {
        return await Promise.race([action(), stopped]);
    } finally {
        signal.removeEventListener("abort", abort);
    }
}

// Query on an explicit picker action or the first request of a task. The list can
// change on sign-in, organization policy changes, or extension updates.
async function selectCopilotModel(vscode, {signal, language, modelId, interactive, inactive, remember}) {
    if (!vscode.lm?.selectChatModels) throw modelError("unsupported",language);
    const required = !interactive && modelId;
    let models;
    try {
        models = await withCancellation(signal, () => vscode.lm.selectChatModels({
            vendor:"copilot", ...(required && {id:modelId}),
        }));
    } catch (cause) {
        signal?.throwIfAborted();
        throw explain(cause,language,required);
    }
    signal?.throwIfAborted();
    if (required) {
        const selected = models.find(model => model.id === modelId);
        if (!selected) throw modelError("missing",language);
        return selected;
    }
    if (!models.length) throw modelError("unavailable",language);
    if (!interactive && models.length === 1) return models[0];

    const items = models.map(({id,name}) => ({
        label:name || id, id,
        description:[id === modelId && message("current",language),id].filter(Boolean).join(" · "),
    }));
    const source = new vscode.CancellationTokenSource();
    let picked;
    try {
        picked = await withCancellation(signal, () => vscode.window.showQuickPick(items, {
            title:message("title",language), placeHolder:message(inactive ? "inactive" : "prompt",language),
            matchOnDescription:true,
        },source.token), () => source.cancel());
    } finally {
        source.dispose();
    }
    signal?.throwIfAborted();
    if (!picked) {
        if (interactive) return;
        throw modelError("cancelled",language);
    }
    const selected = models.find(model => model.id === picked.id);
    if (!selected?.id) throw modelError("missing",language);
    await remember?.(selected);
    signal?.throwIfAborted();
    return selected;
}

async function createCopilotAsk(vscode, options) {
    const {signal,language} = options;
    const model = await selectCopilotModel(vscode, options);
    const ask = async (prompt, roundSignal) => {
        const source = new vscode.CancellationTokenSource();
        const pendingSignal = roundSignal && signal ? AbortSignal.any([roundSignal, signal]) : roundSignal || signal;
        try {
            return await withCancellation(pendingSignal, async () => {
                const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], {}, source.token);
                let text = "";
                for await (const fragment of response.text) text += fragment;
                if (!text.trim()) throw modelError("empty",language);
                return text;
            }, () => source.cancel());
        } catch (cause) {
            pendingSignal?.throwIfAborted();
            throw explain(cause,language,model.id);
        } finally {
            source.dispose();
        }
    };
    ask.modelName = model.name || model.id;
    ask.modelId = model.id;
    return ask;
}

module.exports = { createCopilotAsk, selectCopilotModel };

/*
 * The Stashr search assistant: answers a typed (or dictated) question with whichever AI provider the server has a key for, and fetches
 * Google results when a Programmable Search key is set. Only the words the person typed are sent out: never passwords, money or any
 * other Stashr data. Every network call takes an injectable `fetchImpl` so the tests run without the internet.
 */
const SYSTEM = "You are Stashr Assistant inside a phone launcher's search bar. Answer in the language the person used (Hinglish is fine), in at most 6 short lines. Be direct. If you are not sure, say so. Never ask for passwords or bank details.";
const TIMEOUT = 20000;

/** Providers in the order they are tried when none is chosen. Each is on only when its key is in the server's environment. */
const PROVIDERS = [
    { id: "claude", label: "Claude", key: "ANTHROPIC_API_KEY", model: () => process.env.ANTHROPIC_MODEL || "claude-haiku-5-5" },
    { id: "chatgpt", label: "ChatGPT", key: "OPENAI_API_KEY", model: () => process.env.OPENAI_MODEL || "gpt-4.1-mini" },
    { id: "groq", label: "Groq", key: "GROQ_API_KEY", model: () => process.env.GROQ_MODEL || "openai/gpt-oss-120b" },
    { id: "gemini", label: "Gemini", key: "GEMINI_API_KEY", model: () => process.env.GEMINI_MODEL || "gemini-2.0-flash" },
    // A model on this server through Ollama (OLLAMA_URL, e.g. http://127.0.0.1:11434): free and private. Tried first by callers that
    // prefer it (the LinkedIn form answers use a Qwen model fine-tuned on them); last for the general assistant.
    { id: "local", label: "Local (Ollama)", key: "OLLAMA_URL", model: () => process.env.OLLAMA_MODEL || "stashr-qwen" }
];
const LOCAL_TIMEOUT = 45000;      // a small model on the server's CPU is slower than the cloud ones

/** One chat turn with the local Ollama model. -> text */
async function ollamaChat(fetchImpl, system, prompt, { model, maxTokens = 300, json = false, timeoutMs = LOCAL_TIMEOUT } = {}) {
    const url = String(process.env.OLLAMA_URL || "").replace(/\/+$/, "") + "/api/chat";
    const r = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({ model, stream: false, ...(json ? { format: "json" } : {}), options: { temperature: 0, num_predict: maxTokens }, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error("The local model did not answer."), { status: 502 });
    return (j.message && j.message.content) || "";
}

/**
 * A provider's keys: NAME, NAME_2 ... NAME_5 and a comma list NAMES (e.g. GROQ_API_KEY, GROQ_API_KEY_2, GROQ_API_KEY_3 or
 * GROQ_API_KEYS=a,b,c). Calls take them in turn (spreading the free limits) and move to the next key when one fails or is limited.
 */
function keysOf(def, consumer = "assistant") {
    // Groq keys come from the pool: the Groq page decides which service may use which key (and how much); any number of keys
    if (def.id === "groq") return require("./groqPool").keysFor(consumer);
    const raw = [process.env[def.key], ...[2, 3, 4, 5].map((n) => process.env[`${def.key}_${n}`]), ...String(process.env[`${def.key}S`] || "").split(",")];
    return [...new Set(raw.map((k) => String(k || "").trim()).filter(Boolean))];
}
const turn = new Map();
function keyOrder(def, consumer = "assistant") {
    const ks = keysOf(def, consumer);
    if (ks.length < 2) return ks;
    const slot = `${def.id}|${consumer}`;
    const i = (turn.get(slot) || 0) % ks.length;
    turn.set(slot, i + 1);
    return [...ks.slice(i), ...ks.slice(0, i)];
}
const available = (consumer = "assistant") => PROVIDERS.filter((p) => keysOf(p, consumer).length).map((p) => ({ id: p.id, label: p.label, model: p.model(), keys: keysOf(p, consumer).length }));
const webReady = () => Boolean(process.env.GOOGLE_CSE_KEY && process.env.GOOGLE_CSE_CX);
const clean = (q, n = 400) => String(q || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

async function postJson(fetchImpl, url, headers, body) {
    const r = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error("The AI provider rejected the request."), { status: 502 });
    return j;
}

const CALLS = {
    local: async (f, key, model, q) => ollamaChat(f, SYSTEM, q, { model, maxTokens: 400 }),
    claude: async (f, key, model, q) => {
        const j = await postJson(f, "https://api.anthropic.com/v1/messages", { "x-api-key": key, "anthropic-version": "2023-06-01" }, { model, max_tokens: 400, system: SYSTEM, messages: [{ role: "user", content: q }] });
        return (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
    },
    chatgpt: async (f, key, model, q) => (await postJson(f, "https://api.openai.com/v1/chat/completions", { Authorization: `Bearer ${key}` }, { model, max_tokens: 400, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: q }] }))?.choices?.[0]?.message?.content,
    groq: async (f, key, model, q, consumer = "assistant") => {
        const pool = require("./groqPool");
        pool.record(consumer, { requests: 1 });
        const j = await postJson(f, "https://api.groq.com/openai/v1/chat/completions", { Authorization: `Bearer ${key}` }, { model, max_tokens: 400, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: q }] });
        pool.record(consumer, { requests: 0, tokens: (j && j.usage && j.usage.total_tokens) || 0 });
        return j?.choices?.[0]?.message?.content;
    },
    gemini: async (f, key, model, q) => (await postJson(f, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { "x-goog-api-key": key }, { systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: "user", parts: [{ text: q }] }] }))?.candidates?.[0]?.content?.parts?.map((p) => p.text).join("\n")
};

/** -> { provider, label, answer }. `want` picks a provider; when it is missing or fails, the next available one answers. */
async function ask(question, { want = "", fetchImpl = fetch, consumer = "assistant" } = {}) {
    const q = clean(question);
    if (!q) throw Object.assign(new Error("Type a question first."), { status: 400 });
    const list = available(consumer);
    if (!list.length) throw Object.assign(new Error("No AI is connected yet. Add ANTHROPIC_API_KEY, OPENAI_API_KEY, GROQ_API_KEY or GEMINI_API_KEY on the server."), { status: 503 });
    const order = [...list.filter((p) => p.id === want), ...list.filter((p) => p.id !== want)];
    let last = null;
    for (const p of order) {
        const def = PROVIDERS.find((x) => x.id === p.id);
        for (const key of keyOrder(def, consumer)) {
            try {
                const text = await CALLS[p.id](fetchImpl, key, p.model, q, consumer);
                if (typeof text === "string" && text.trim()) return { provider: p.id, label: p.label, answer: text.trim().slice(0, 2000) };
            } catch (e) { last = e; }       // a limited or failing key: the next one
        }
    }
    throw Object.assign(new Error((last && last.message) || "The AI did not answer."), { status: 502 });
}

/** Google results through a Programmable Search Engine: [{ title, link, snippet, host }]; [] when it is not set up. */
async function web(query, { fetchImpl = fetch, count = 6 } = {}) {
    const q = clean(query, 200);
    if (!q || !webReady()) return [];
    const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(process.env.GOOGLE_CSE_KEY)}&cx=${encodeURIComponent(process.env.GOOGLE_CSE_CX)}&num=${Math.min(10, count)}&q=${encodeURIComponent(q)}`;
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error("Google search did not answer."), { status: 502 });
    return (j.items || []).map((i) => ({ title: String(i.title || "").slice(0, 160), link: String(i.link || ""), snippet: String(i.snippet || "").replace(/\s+/g, " ").slice(0, 240), host: String(i.displayLink || "") })).filter((i) => /^https:\/\//.test(i.link));
}

/**
 * One completion with a caller's own system prompt (used by the LinkedIn answer model). -> { provider, text }. The same providers and
 * keys as ask(); the first that answers wins. Never throws for a missing key: returns null so the caller can fall back.
 */
async function complete(system, prompt, { maxTokens = 300, fetchImpl = fetch, prefer = null, only = null, exclude = null, consumer = "linkedin" } = {}) {
    const all = available(consumer).filter((p) => (!only || p.id === only) && p.id !== exclude);
    const list = prefer ? [...all.filter((p) => p.id === prefer), ...all.filter((p) => p.id !== prefer)] : all;
    for (const p of list) {
        const def = PROVIDERS.find((x) => x.id === p.id);
        for (const key of keyOrder(def, consumer)) {
        try {
            let text = "";
            if (p.id === "local") {
                text = await ollamaChat(fetchImpl, system, prompt, { model: p.model, maxTokens, json: true });
            } else if (p.id === "claude") {
                const j = await postJson(fetchImpl, "https://api.anthropic.com/v1/messages", { "x-api-key": key, "anthropic-version": "2023-06-01" }, { model: p.model, max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] });
                text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
            } else if (p.id === "gemini") {
                const j = await postJson(fetchImpl, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(p.model)}:generateContent`, { "x-goog-api-key": key }, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }] }] });
                text = j?.candidates?.[0]?.content?.parts?.map((x) => x.text).join("\n") || "";
            } else {
                const url = p.id === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://api.openai.com/v1/chat/completions";
                if (p.id === "groq") require("./groqPool").record(consumer, { requests: 1 });
                const j = await postJson(fetchImpl, url, { Authorization: `Bearer ${key}` }, { model: p.model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] });
                if (p.id === "groq") require("./groqPool").record(consumer, { requests: 0, tokens: (j && j.usage && j.usage.total_tokens) || 0 });
                text = j?.choices?.[0]?.message?.content || "";
            }
            if (text.trim()) return { provider: p.id, text: text.trim() };
        } catch { /* a limited or failing key: the next key, then the next provider */ }
        }
    }
    return null;
}

/**
 * Lists every installed Ollama model so LinkedIn can compare answers instead of relying on a single default tag.
 * If the server does not expose /api/tags, it safely falls back to the configured default model.
 */
async function ollamaModelNames(fetchImpl = fetch) {
    const base = String(process.env.OLLAMA_URL || "").replace(/\/+$/, "");
    if (!base) return [];
    const fallback = String(process.env.OLLAMA_MODEL || "stashr-qwen").trim();
    try {
        const response = await fetchImpl(base + "/api/tags", { signal: AbortSignal.timeout(TIMEOUT) });
        const body = await response.json().catch(() => ({}));
        const names = (Array.isArray(body.models) ? body.models : []).map((item) => String(item && (item.name || item.model) || "").trim()).filter(Boolean);
        return [...new Set([fallback, ...names])].slice(0, 30);
    } catch {
        return fallback ? [fallback] : [];
    }
}

/**
 * Ask every provider/key that the service is allowed to use, including every installed local Ollama model.
 * It returns all usable raw replies so the caller can validate answers and compare model agreement.
 * No API key or credential is included in the returned data.
 */
async function completeAll(system, prompt, { maxTokens = 180, fetchImpl = fetch, consumer = "linkedin", localTimeoutMs = 25000 } = {}) {
    const promptFor = (provider) => typeof prompt === "function"
        ? String(prompt(provider) || "")
        : prompt && typeof prompt === "object"
            ? String(provider.id === "local" ? prompt.local || prompt.cloud || "" : prompt.cloud || "")
            : String(prompt || "");
    const configured = available(consumer);
    const tasks = [];
    for (const provider of configured) {
        const def = PROVIDERS.find((item) => item.id === provider.id);
        if (!def) continue;
        if (provider.id === "local") {
            for (const model of await ollamaModelNames(fetchImpl)) tasks.push({ provider, def, key: "", model });
        } else {
            for (const key of keyOrder(def, consumer)) tasks.push({ provider, def, key, model: provider.model });
        }
    }
    const results = new Array(tasks.length);
    let cursor = 0;
    const worker = async () => {
        while (cursor < tasks.length) {
            const index = cursor++;
            const task = tasks[index];
            const { provider, key, model } = task;
            try {
                let text = "";
                if (provider.id === "local") {
                    text = await ollamaChat(fetchImpl, system, promptFor(provider), { model, maxTokens, json: true, timeoutMs: localTimeoutMs });
                } else if (provider.id === "claude") {
                    const response = await postJson(fetchImpl, "https://api.anthropic.com/v1/messages",
                        { "x-api-key": key, "anthropic-version": "2023-06-01" },
                        { model, max_tokens: maxTokens, system, messages: [{ role: "user", content: promptFor(provider) }] });
                    text = (response.content || []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
                } else if (provider.id === "gemini") {
                    const response = await postJson(fetchImpl, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
                        { "x-goog-api-key": key },
                        { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: promptFor(provider) }] }] });
                    text = response?.candidates?.[0]?.content?.parts?.map((part) => part.text).join("\n") || "";
                } else {
                    const url = provider.id === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://api.openai.com/v1/chat/completions";
                    if (provider.id === "groq") require("./groqPool").record(consumer, { requests: 1 });
                    const response = await postJson(fetchImpl, url, { Authorization: `Bearer ${key}` },
                        { model, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: promptFor(provider) }] });
                    if (provider.id === "groq") require("./groqPool").record(consumer, { requests: 0, tokens: Number(response?.usage?.total_tokens) || 0 });
                    text = response?.choices?.[0]?.message?.content || "";
                }
                if (typeof text === "string" && text.trim()) results[index] = {
                    provider: provider.id, label: provider.label, model, text: text.trim().slice(0, 4000)
                };
            } catch {
                // A key/model can be rate-limited or offline; keep checking the others.
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, () => worker()));
    return results.filter(Boolean);
}

/** One turn with a named model on this server's Ollama (Jarvis). Throws when OLLAMA_URL is not set or the model fails. */
async function localChat(system, prompt, { model, maxTokens = 300, json = false, timeoutMs = LOCAL_TIMEOUT, fetchImpl = fetch } = {}) {
    if (!process.env.OLLAMA_URL) throw Object.assign(new Error("No local model on this server."), { status: 503 });
    return ollamaChat(fetchImpl, system, prompt, { model: model || process.env.OLLAMA_MODEL || "stashr-qwen", maxTokens, json, timeoutMs });
}

/** Vision-capable providers for the Stashr visual form lab. Text-only defaults are intentionally excluded. */
function visionProviders(consumer = "linkedin") {
    const configured = [
        { id: "claude", label: "Claude", env: "FORM_AGENT_ANTHROPIC_MODEL" },
        { id: "chatgpt", label: "OpenAI", env: "FORM_AGENT_OPENAI_MODEL" },
        { id: "gemini", label: "Gemini", env: "FORM_AGENT_GEMINI_MODEL" },
        ...(process.env.FORM_AGENT_GROQ_MODEL ? [{ id: "groq", label: "Groq", env: "FORM_AGENT_GROQ_MODEL" }] : []),
        ...(process.env.FORM_AGENT_OLLAMA_MODEL ? [{ id: "local", label: "Ollama", env: "FORM_AGENT_OLLAMA_MODEL" }] : [])
    ];
    return configured.flatMap((item) => {
        const def = PROVIDERS.find((p) => p.id === item.id);
        if (!def || !keysOf(def, consumer).length) return [];
        // A generic text model setting does not prove image understanding. Require an explicit visual model override.
        const model = String(process.env[item.env] || "").trim();
        return model ? [{ id: item.id, label: item.label, model }] : [];
    });
}
async function visionPost(fetchImpl, url, headers, body, timeoutMs) {
    const r = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Vision provider returned HTTP " + r.status + ".");
    return j;
}
async function completeVision(system, prompt, { imageBase64, mimeType = "image/jpeg", fetchImpl = fetch, consumer = "linkedin", timeoutMs = 60000 } = {}) {
    if (typeof imageBase64 !== "string" || !imageBase64 || imageBase64.length > 700000) return null;
    if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) return null;
    for (const p of visionProviders(consumer)) {
        const def = PROVIDERS.find((x) => x.id === p.id);
        for (const key of keyOrder(def, consumer)) {
            try {
                let text = "";
                if (p.id === "claude") {
                    const j = await visionPost(fetchImpl, "https://api.anthropic.com/v1/messages", { "x-api-key": key, "anthropic-version": "2023-06-01" }, { model: p.model, max_tokens: 500, system, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image", source: { type: "base64", media_type: mimeType, data: imageBase64 } }] }] }, timeoutMs);
                    text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
                } else if (p.id === "gemini") {
                    const j = await visionPost(fetchImpl, "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(p.model) + ":generateContent", { "x-goog-api-key": key }, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: imageBase64 } }] }], generationConfig: { temperature: 0, maxOutputTokens: 500, responseMimeType: "application/json" } }, timeoutMs);
                    text = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts || []).map((x) => x.text || "").join("\n");
                } else if (p.id === "local") {
                    const url = String(process.env.OLLAMA_URL || "").replace(/\/+$/, "") + "/api/chat";
                    const j = await visionPost(fetchImpl, url, {}, { model: p.model, stream: false, format: "json", options: { temperature: 0, num_predict: 500 }, messages: [{ role: "system", content: system }, { role: "user", content: prompt, images: [imageBase64] }] }, timeoutMs);
                    text = j.message && j.message.content || "";
                } else {
                    const url = p.id === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://api.openai.com/v1/chat/completions";
                    const j = await visionPost(fetchImpl, url, { Authorization: "Bearer " + key }, { model: p.model, max_tokens: 500, temperature: 0, response_format: { type: "json_object" }, messages: [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: "data:" + mimeType + ";base64," + imageBase64, detail: "high" } }] }] }, timeoutMs);
                    text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || "";
                }
                if (typeof text === "string" && text.trim()) return { provider: p.id, model: p.model, text: text.trim().slice(0, 12000) };
            } catch (e) { /* try next configured key/provider without exposing credentials */ }
        }
    }
    return null;
}
module.exports = { ask, web, available, webReady, clean, complete, completeAll, ollamaModelNames, completeVision, visionProviders, localChat, keysOf, keyOrder };

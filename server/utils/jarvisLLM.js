/**
 * Jarvis's brain connection (docs/JARVIS_PLAN.md, phase 1). One OpenAI-compatible chat call with native tool calling, for:
 *   - Groq (GROQ_API_KEY, _2, _3 …: taken in turn, the next key when one is limited or fails): fast and strong, used first.
 *   - Ollama on this server (OLLAMA_URL, model JARVIS_MODEL or "stashr-jarvis"): private, and the fallback.
 * `privateOnly` keeps a turn on the local model (mail bodies, SMS) unless the owner allowed the cloud for private data.
 * `mode` (auto / local / cloud) is the owner's brain choice; `log` receives every answer (the in-house model's lessons).
 *
 * chat({ messages, tools, privateOnly, onText }) -> { content, toolCalls: [{ id, name, args }], provider, model }
 * `onText(delta)` receives answer tokens as they arrive from both Groq and Ollama.
 */
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const TIMEOUT = Number(process.env.JARVIS_GROQ_TIMEOUT_MS) || 15000;
const FIRST_BYTE_MS = Number(process.env.JARVIS_FIRST_BYTE_MS) || 2500;      // no first token by then: next key/model
const GROQ_BUDGET_MS = Number(process.env.JARVIS_GROQ_BUDGET_MS) || 6000;    // total time spent trying Groq per turn
const LOCAL_TIMEOUT = 60000;
/**
 * Token budgets per kind of question (the OpenJarvis complexity router idea, learning/routing/complexity.py, sized for speech):
 * small talk needs a sentence or two, a tool turn a short answer, a "plan / explain / compare" more room.
 */
const BUDGET = { chat: 160, tools: 320, complex: 750 };

// The keys Jarvis may use: the Groq page (utils/groqPool.js) decides which keys and how much; [] when Jarvis is off or over its limit,
// and [] whenever the global Groq switch (AI Infrastructure → "Enable Groq API", utils/groqSwitch.js) is off: it is never bypassed.
function groqKeys() { return require("./groqSwitch").enabled() ? require("./groqPool").keysFor("jarvis") : []; }

/** The turn was cancelled (the person talked over Jarvis, or closed the page): nothing more is asked of any model. */
const cancelled = (signal) => Object.assign(new Error("cancelled"), { name: "AbortError", aborted: true, reason: signal && signal.reason });
let turnAt = 0;
function keyOrder() {
    const ks = groqKeys();
    if (ks.length < 2) return ks;
    const i = turnAt++ % ks.length;
    return [...ks.slice(i), ...ks.slice(0, i)];
}

const localModel = () => process.env.JARVIS_MODEL || "stashr-jarvis";
/**
 * Groq models in the order tried. Each model has its own free per-minute limits, so when the best one is limited (HTTP 429) the
 * next one answers at once instead of the slow model on this server. JARVIS_GROQ_MODELS="a,b,c" changes the list.
 * (Groq retired the Llama 3.x models in 2026; these three answered a tool call in 0.1-0.6 s on 2026-12-03.)
 */
const groqModels = () => String(process.env.JARVIS_GROQ_MODELS || "openai/gpt-oss-120b,qwen/qwen3.8-27b,openai/gpt-oss-20b").split(",").map((m) => m.trim()).filter(Boolean);
const groqModel = () => process.env.JARVIS_GROQ_MODEL || groqModels()[0];
const cooling = new Map();          // "key|model" -> time it may be used again (after a 429)

/**
 * Which brains are there, in the order they are tried. `mode` is the owner's choice (utils/jarvisBrain.js): "cloud" and "auto"
 * try Groq first; "local" only the in-house model; "auto" puts the in-house model first once it has `graduated` (learned enough).
 */
function brains({ privateOnly = false, mode = "auto", graduated = false } = {}) {
    const groq = !privateOnly && mode !== "local" && groqKeys().length ? [{ id: "groq", model: groqModel(), keys: groqKeys().length }] : [];
    const local = process.env.OLLAMA_URL ? [{ id: "local", model: localModel() }] : [];
    return mode === "auto" && graduated ? [...local, ...groq] : [...groq, ...local];
}

/** Tool calls from an OpenAI-style message, with their JSON arguments parsed (bad JSON -> {}). Pure. */
function toolCallsOf(message) {
    return ((message && message.tool_calls) || []).map((c, i) => {
        let args = {};
        const raw = c.function && c.function.arguments;
        if (raw && typeof raw === "object") args = raw;
        else { try { args = JSON.parse(raw || "{}"); } catch { args = {}; } }
        return { id: c.id || `call_${i}`, name: c.function && c.function.name, args: args && typeof args === "object" ? args : {} };
    }).filter((c) => c.name);
}

/** Reads an OpenAI-style SSE stream: text deltas go to onText; tool-call pieces are put together. Pure apart from the stream. */
async function readStream(body, onText, onFirstChunk = null) {
    const dec = new TextDecoder();
    let buf = "", content = "";
    const calls = [];
    for await (const chunk of body) {
        buf += dec.decode(chunk, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (data === "[DONE]") continue;
            let j; try { j = JSON.parse(data); } catch { continue; }
            const d = j.choices && j.choices[0] && j.choices[0].delta;
            if (!d) continue;
            if (d.content) { if (onFirstChunk) onFirstChunk(); content += d.content; if (onText) onText(d.content); }
            for (const tc of d.tool_calls || []) {
                if (onFirstChunk) onFirstChunk();
                const k = tc.index ?? 0;
                calls[k] = calls[k] || { id: tc.id, function: { name: "", arguments: "" } };
                if (tc.id) calls[k].id = tc.id;
                if (tc.function && tc.function.name) calls[k].function.name += tc.function.name;
                if (tc.function && tc.function.arguments) calls[k].function.arguments += tc.function.arguments;
            }
        }
    }
    return { content, toolCalls: toolCallsOf({ tool_calls: calls.filter(Boolean) }) };
}

async function callGroq(key, model, { messages, tools, finalRound, onText, maxTokens, fetchImpl, firstByteMs = FIRST_BYTE_MS, signal = null }) {
    // The last round: tools stay listed (a conversation that already has tool calls needs them) but may not be called.
    const toolPart = tools && tools.length ? { tools, tool_choice: finalRound ? "none" : "auto" } : {};
    // gpt-oss models think before answering: "low" keeps a spoken answer quick.
    // Qwen 3 on Groq answers without thinking ("none"): same tool calls, quicker first word.
    const reasoning = /gpt-oss/.test(model) ? { reasoning_effort: process.env.JARVIS_REASONING || "low" } : /qwen3/.test(model) ? { reasoning_effort: "none" } : {};
    const body = { model, messages, temperature: 0.5, max_tokens: maxTokens, stream: Boolean(onText), ...reasoning, ...toolPart };
    // Keep the first-token clock alive through the stream, not merely until HTTP headers arrive.
    const ctl = new AbortController();
    const slow = setTimeout(() => ctl.abort(Object.assign(new Error("no first token"), { slow: true })), firstByteMs);
    const whole = setTimeout(() => ctl.abort(new Error("too slow")), TIMEOUT);
    const stop = () => ctl.abort(cancelled(signal));
    if (signal) signal.addEventListener("abort", stop, { once: true });
    let r;
    try {
        r = await fetchImpl(GROQ_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal: ctl.signal });
    } catch (e) {
        clearTimeout(slow); clearTimeout(whole);
        if (signal) signal.removeEventListener("abort", stop);
        if (signal && signal.aborted) throw cancelled(signal);
        throw Object.assign(new Error(`Groq ${model}: ${e.message}`), { network: true, slow: Boolean(e && e.slow) });
    }
    if (!onText) clearTimeout(slow); // non-stream callers treat response headers as the first-byte signal
    try {
        return await readGroq(r, model, onText, () => clearTimeout(slow));
    } catch (e) {
        if (signal && signal.aborted) throw cancelled(signal);
        throw e;
    } finally {
        clearTimeout(slow);
        clearTimeout(whole);
        if (signal) signal.removeEventListener("abort", stop);
    }
}

async function readGroq(r, model, onText, onFirstChunk = null) {
    if (!r.ok) {
        const wait = Number((r.headers && r.headers.get && r.headers.get("retry-after")) || 0);
        throw Object.assign(new Error(`Groq ${model} answered HTTP ${r.status}`), { status: r.status, retryAfter: wait });
    }
    if (onText) return readStream(r.body, onText, onFirstChunk);
    const j = await r.json();
    const m = j.choices && j.choices[0] && j.choices[0].message;
    const used = j && j.usage ? (j.usage.total_tokens || (j.usage.prompt_tokens || 0) + (j.usage.completion_tokens || 0)) : 0;
    return { content: (m && m.content) || "", toolCalls: toolCallsOf(m), tokens: used };
}

async function readOllamaStream(body, onText) {
    const decoder = new TextDecoder();
    let pending = "", content = "", finalMessage = {};
    const consume = (line) => {
        const raw = line.trim();
        if (!raw) return;
        let item;
        try { item = JSON.parse(raw); } catch { return; }
        const message = item.message || {};
        if (typeof message.content === "string" && message.content) {
            content += message.content;
            if (onText) onText(message.content);
        }
        if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
            finalMessage.tool_calls = message.tool_calls;
        }
        if (item.done && message.role) finalMessage = { ...finalMessage, ...message };
    };
    for await (const chunk of body) {
        pending += decoder.decode(chunk, { stream: true });
        let newline;
        while ((newline = pending.indexOf("\n")) >= 0) {
            consume(pending.slice(0, newline));
            pending = pending.slice(newline + 1);
        }
    }
    pending += decoder.decode();
    if (pending.trim()) consume(pending);
    return { content, toolCalls: toolCallsOf(finalMessage) };
}

async function callLocal({ messages: given, tools: offered, finalRound, onText, maxTokens, fetchImpl, timeoutMs = LOCAL_TIMEOUT, signal = null }) {
    // The in-house model always gets its fixed prompt form (utils/jarvis.js localForm): the same system message and the same
    // full tool list every time, so Ollama keeps them read and only reads the new words (seconds instead of ~40 s on the CPU).
    // Even the last round keeps the tools (a different prompt would be re-read); a tool call there is ignored by the agent.
    void finalRound; void offered;
    const { messages, tools } = require("./jarvis").localForm(given);
    const url = String(process.env.OLLAMA_URL || "").replace(/\/+$/, "") + "/api/chat";
    const threads = Number(process.env.JARVIS_THREADS) || 4;          // the plan is sized for 4 cores (Always Free)
    // Ollama's own API wants tool-call arguments as objects (OpenAI sends JSON strings).
    const msgs = messages.map((m) => (m.tool_calls ? { ...m, tool_calls: m.tool_calls.map((c) => ({ function: { name: c.function.name, arguments: (() => { try { return JSON.parse(c.function.arguments || "{}"); } catch { return {}; } })() } })) } : m));
    const streaming = Boolean(onText);
    const body = {
        model: localModel(), messages: msgs, stream: streaming,
        // Jarvis is latency-sensitive: keep its small local brain resident instead of cold-loading it after 3 idle minutes.
        keep_alive: "-1",
        options: { temperature: 0.3, num_predict: maxTokens, num_thread: threads, num_ctx: Number(process.env.JARVIS_CONTEXT) || 6144 },
        ...(tools && tools.length ? { tools } : {})
    };
    const limit = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    const r = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: limit });
    if (!r.ok) throw Object.assign(new Error(`Local model answered HTTP ${r.status}`), { status: r.status });
    // Ollama streams newline-delimited JSON (not OpenAI SSE). Emit text as each token arrives so voice can start early.
    if (streaming && r.body && typeof r.body[Symbol.asyncIterator] === "function") {
        return readOllamaStream(r.body, onText);
    }
    const j = await r.json();
    const m = j.message || {};
    const content = m.content || "";
    if (content && onText) onText(content);
    return { content, toolCalls: toolCallsOf(m) };
}

/** One model turn, trying the brains in order. Throws only when none answered. `tier` (chat / tools / complex) sets the budget. */
async function chat({ messages, tools = [], finalRound = false, privateOnly = false, onText = null, maxTokens = 0, tier = "", fetchImpl = fetch, mode = "auto", graduated = false, log = null, now = Date.now, signal = null } = {}) {
    maxTokens = maxTokens || BUDGET[tier] || BUDGET.tools;
    if (signal && signal.aborted) throw cancelled(signal);
    await require("./groqSwitch").refresh();
    let last = null;
    const list = brains({ privateOnly, mode, graduated });
    const groqDeadline = Date.now() + GROQ_BUDGET_MS;
    // Every answer is logged (models/jarvisTurn.js): Groq's are the lessons the in-house model learns from at night.
    const done = (out, t0) => { if (log) void Promise.resolve(log({ messages: messages.slice(), withTools: Boolean(tools && tools.length), content: out.content, toolCalls: out.toolCalls, provider: out.provider, model: out.model, ms: Date.now() - t0 })).catch(() => {}); return out; };
    for (const b of list) {
        const t0 = Date.now();
        if (b.id === "groq") {
            // A network error, a stuck key or a 5xx rests that key for this model and tries the next key (or model) once; a second
            // such failure in the same turn counts as "Groq is down" and goes to the (much slower) in-house model.
            let failures = 0, wrote = false;
            const onT = onText ? (d) => { wrote = true; onText(d); } : null;
            for (const model of groqModels()) {
                if (Date.now() >= groqDeadline) break;
                for (const key of keyOrder()) {
                    if (signal && signal.aborted) throw cancelled(signal);
                    if (Date.now() >= groqDeadline) break;
                    const k = key.slice(-6) + "|" + model;
                    if ((cooling.get(k) || 0) > now()) continue;
                    try {
                        const out = await callGroq(key, model, { messages, tools, finalRound, onText: onT, maxTokens, fetchImpl, signal });
                        // streamed answers carry no usage: about 4 characters a token, the question plus the answer
                        require("./groqPool").record("jarvis", { requests: 1, tokens: out.tokens || Math.ceil((JSON.stringify(messages).length + String(out.content || "").length) / 4) });
                        return done({ ...out, provider: "groq", model }, t0);
                    }
                    catch (e) {
                        last = e;
                        require("./groqPool").record("jarvis", { requests: 1 });       // a refused / limited call is still a call
                        if (e.aborted) throw e;                    // cancelled: no other key or model is tried
                        if (wrote) throw e;                       // half an answer was already spoken: never start it again
                        // Limited: rest this key for this model (Groq says how long), and try the next key / model at once.
                        if (e.status === 429) { cooling.set(k, now() + Math.min(Math.max(e.retryAfter || 20, 5), 120) * 1000); continue; }
                        if (e.status === 400 || e.status === 404) break;                // this model refuses the request: next model
                        cooling.set(k, now() + 30000);
                        if (++failures >= 2) break;
                    }
                }
                if (failures >= 2) break;
            }
        } else {
            // In front of Groq (a graduated "auto"), the in-house model gets a short wait; Groq answers if it is slow right now.
            const timeoutMs = list.length > 1 && list[0] === b ? 15000 : LOCAL_TIMEOUT;
            if (signal && signal.aborted) throw cancelled(signal);
            try { return done({ ...(await callLocal({ messages, tools, finalRound, onText, maxTokens, fetchImpl, timeoutMs, signal })), provider: "local", model: b.model }, t0); }
            catch (e) { if (signal && signal.aborted) throw cancelled(signal); last = e; }
        }
    }
    throw Object.assign(new Error((last && last.message) || "No AI brain is set up (GROQ_API_KEY or OLLAMA_URL)."), { status: 503 });
}

/**
 * Reads the in-house model's fixed prompt once (~50 s on the CPU), so the first real question after a restart or an install is as
 * fast as the rest (~2 s). Called when the server starts and after each install. Quietly does nothing without a local model.
 */
async function warm({ fetchImpl = fetch } = {}) {
    if (!process.env.OLLAMA_URL) return false;
    try {
        await callLocal({ messages: [{ role: "system", content: require("./jarvis").persona({}) }, { role: "user", content: "hi" }], tools: [1], maxTokens: 1, fetchImpl, timeoutMs: 180000 });
        return true;
    } catch { return false; }
}

/**
 * Live web research for questions that need fresh or expert facts (travel times, routes, news, prices, plans, comparisons):
 * gpt-oss-120b with Groq's built-in browser search, keys rotated. The answer is streamed to onText with markdown taken out.
 * -> { content, provider: "groq-research" } ; throws when every key failed (the caller falls back to the normal agent).
 */
async function research({ messages, onText = null, fetchImpl = fetch, signal = null }) {
    await require("./groqSwitch").refresh();
    const keys = groqKeys();
    if (!keys.length) throw new Error("no Groq key");
    const start = Math.floor(Math.random() * keys.length);
    const clean = (t) => String(t).replace(/\*\*|__|`/g, "").replace(/^\s*[-*•]\s+/gm, "").replace(/^#+\s*/gm, "");
    let last = null;
    for (let i = 0; i < keys.length; i++) {
        if (signal && signal.aborted) throw cancelled(signal);
        const key = keys[(start + i) % keys.length];
        try {
            const r = await fetchImpl(GROQ_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
                body: JSON.stringify({ model: process.env.JARVIS_RESEARCH_MODEL || "openai/gpt-oss-120b", reasoning_effort: "low", temperature: 0.3, max_tokens: 900, stream: Boolean(onText), tools: [{ type: "browser_search" }], messages }) });
            require("./groqPool").record("jarvis", { requests: 1 });
            if (!r.ok) { last = new Error(`research HTTP ${r.status}`); if (r.status === 429 || r.status >= 500) continue; throw last; }
            if (onText) { const out = await readStream(r.body, (d) => onText(clean(d))); require("./groqPool").record("jarvis", { requests: 0, tokens: Math.ceil((JSON.stringify(messages).length + String(out.content || "").length) / 4) }); return { content: clean(out.content), provider: "groq-research" }; }
            const j = await r.json();
            require("./groqPool").record("jarvis", { requests: 0, tokens: (j.usage && j.usage.total_tokens) || 0 });
            return { content: clean((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || ""), provider: "groq-research" };
        } catch (e) { if (signal && signal.aborted) throw cancelled(signal); last = e; }
    }
    throw last || new Error("research failed");
}

module.exports = { cancelled, research, warm, cooling, groqModels, chat, brains, groqKeys, toolCallsOf, readStream, readOllamaStream, localModel, groqModel, BUDGET };

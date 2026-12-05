/*
 * Stashr Chat: a ChatGPT-style chat that runs on the account's OWN provider API key (OpenAI, Groq, OpenRouter, Gemini,
 * the Stashr AI gateway, or any OpenAI-compatible address). The key is pasted on the website, sealed with the server key
 * (EncDecManager.seal) and never sent back; the browser talks only to these routes and the server calls the provider.
 *
 *   GET    /api/chat/settings        provider, model, voice, { hasKey, keyHint } and the provider list
 *   PUT    /api/chat/settings        { provider?, baseUrl?, apiKey?, defaultModel?, visionModel?, systemPrompt?, voice? }
 *   DELETE /api/chat/settings/key    forget the key
 *   POST   /api/chat/settings/test   check the saved key against the provider (lists its models)
 *   GET    /api/chat/models          the provider's model ids
 *   POST   /api/chat/completions     { model?, messages } -> the provider's SSE stream, passed through as it comes
 *   POST   /api/chat/transcribe      { audio: base64, mime } -> { text }   (speech to text with the provider's Whisper)
 *   POST   /api/chat/speech          { text } -> audio/mpeg                (provider text to speech, where it has one)
 *
 * Conversations stay in the browser (IndexedDB): the server keeps only the settings.
 */
const express = require("express");
const dns = require("node:dns").promises;
const net = require("node:net");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const ChatSettings = require("../models/chatSettings");
const { seal, unseal } = require("../models/EncDecManager");

const router = express.Router();
router.use(express.json({ limit: "20mb" }));   // photos travel as data URLs; the rest of the API keeps its 1 MB limit

const PROVIDERS = {
    openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", vision: "gpt-4o-mini", stt: "whisper-1", tts: "tts-1" },
    groq: { label: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", vision: "meta-llama/llama-4-scout-17b-16e-instruct", stt: "whisper-large-v3-turbo", tts: "" },
    openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", vision: "openai/gpt-4o-mini", stt: "", tts: "" },
    gemini: { label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.0-flash", vision: "gemini-2.0-flash", stt: "", tts: "" },
    stashr: { label: "Stashr AI gateway (sk-stashr_ key)", baseUrl: "", model: "auto", vision: "", stt: "", tts: "" },
    custom: { label: "Other (OpenAI-compatible)", baseUrl: "", model: "", vision: "", stt: "", tts: "" }
};
const VOICES = ["browser", "provider"];
const MAX_MESSAGES = 200;
const MAX_TEXT = 200000;
const MAX_IMAGE_CHARS = 8 * 1024 * 1024;     // one image as a data URL (~6 MB file)
const MAX_AUDIO_CHARS = 14 * 1024 * 1024;

const chatLimiter = rateLimit({ windowMs: 60 * 1000, max: 40, message: "Too many messages. Slow down." });
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, message: "Too many changes. Slow down." });

const httpError = (status, message) => Object.assign(new Error(message), { status });
const fail = (res, e, fallback) => res.status(Number.isInteger(e.status) ? e.status : 500).json({ error: Number.isInteger(e.status) ? e.message : fallback });
const fetchImpl = (...a) => module.exports.fetch(...a);   // tests replace router.fetch

/* ---------- where requests may go: https only, never this machine or a private network ---------- */
const privateIp = (ip) => {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split(".").map(Number);
        return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    }
    const v = ip.toLowerCase();
    if (v.startsWith("::ffff:")) return privateIp(v.slice(7));
    return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
};
async function checkBaseUrl(raw) {
    let u;
    try { u = new URL(String(raw || "").trim()); } catch (e) { throw httpError(400, "The address is not a valid URL."); }
    if (u.protocol !== "https:") throw httpError(400, "The address must start with https://");
    if (u.username || u.password || u.search || u.hash) throw httpError(400, "Give only the API address, like https://api.example.com/v1");
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw httpError(400, "That address is not allowed.");
    const ips = net.isIP(host) ? [host] : await dns.lookup(host, { all: true }).then((l) => l.map((x) => x.address)).catch(() => { throw httpError(400, "That address could not be found."); });
    if (!ips.length || ips.some(privateIp)) throw httpError(400, "That address is not allowed.");
    return u.toString().replace(/\/+$/, "");
}

const stashrGatewayUrl = async () => {
    try {
        const { getSettings } = require("../aiGateway/lib/settings");
        const s = await getSettings();
        return s.publicBaseUrl ? s.publicBaseUrl.replace(/\/+$/, "") + "/v1" : "";
    } catch (e) { return ""; }
};

const publicView = (doc, gatewayUrl) => {
    const s = doc || {};
    const provider = PROVIDERS[s.provider] ? s.provider : "openai";
    const p = PROVIDERS[provider];
    return {
        provider, baseUrl: s.baseUrl || "", hasKey: Boolean(s.keySealed), keyHint: s.keyHint || "",
        defaultModel: s.defaultModel || p.model, visionModel: s.visionModel || p.vision, systemPrompt: s.systemPrompt || "",
        voice: VOICES.includes(s.voice) ? s.voice : "browser",
        canTranscribe: Boolean(p.stt), canSpeak: Boolean(p.tts),
        providers: Object.entries(PROVIDERS).map(([id, v]) => ({ id, label: v.label, model: v.model, vision: v.vision, needsBaseUrl: id === "custom" || (id === "stashr" && !gatewayUrl), stt: Boolean(v.stt), tts: Boolean(v.tts) }))
    };
};

/* The account's provider connection, or a 400 that says what to set. */
async function connection(owner) {
    const s = await ChatSettings.findOne({ owner }).lean();
    if (!s || !s.keySealed) throw httpError(400, "Add your API key first: Chat → Settings.");
    const provider = PROVIDERS[s.provider] ? s.provider : "openai";
    const p = PROVIDERS[provider];
    let base = p.baseUrl;
    if (provider === "stashr") base = (await stashrGatewayUrl()) || s.baseUrl;
    if (provider === "custom") base = s.baseUrl;
    if (!base) throw httpError(400, "Set the provider's API address in Chat → Settings.");
    if (provider === "custom" || provider === "stashr") base = await checkBaseUrl(base);   // DNS may have changed since it was saved
    let key;
    try { key = unseal(s.keySealed); } catch (e) { throw httpError(400, "The saved key could not be read. Paste it again in Chat → Settings."); }
    return { s, p, provider, base, key };
}

const headersFor = (c, json = true) => ({
    Authorization: "Bearer " + c.key,
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(c.provider === "openrouter" ? { "HTTP-Referer": "https://stashr.tanush.qd.je", "X-Title": "Stashr Chat" } : {})
});

/* The provider's own error message, cut short; never echoes the key. */
async function upstreamError(r, c) {
    let msg = "";
    try { const t = await r.text(); try { const j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || j.message || t; } catch (e) { msg = t; } } catch (e) { /* none */ }
    msg = String(msg || "").replace(c.key, "[key]").slice(0, 400);
    if (r.status === 401 || r.status === 403) return httpError(400, "The provider refused the API key" + (msg ? ": " + msg : "."));
    if (r.status === 429) return httpError(429, "The provider says: too many requests or no credit left" + (msg ? " (" + msg + ")" : "."));
    return httpError(502, "The provider answered " + r.status + (msg ? ": " + msg : "."));
}

/* ---------- messages: text, and images as data URLs (or https links) ---------- */
function cleanMessages(list) {
    if (!Array.isArray(list) || !list.length) throw httpError(400, "Send at least one message.");
    if (list.length > MAX_MESSAGES) throw httpError(400, `At most ${MAX_MESSAGES} messages per request.`);
    let chars = 0, images = 0;
    const out = list.map((m) => {
        if (!m || !["user", "assistant", "system"].includes(m.role)) throw httpError(400, "Each message needs a role: user, assistant or system.");
        if (typeof m.content === "string") { chars += m.content.length; return { role: m.role, content: m.content }; }
        if (!Array.isArray(m.content) || m.role !== "user") throw httpError(400, "A message's content must be text.");
        const parts = m.content.map((p) => {
            if (p && p.type === "text" && typeof p.text === "string") { chars += p.text.length; return { type: "text", text: p.text }; }
            const url = p && p.type === "image_url" && p.image_url && String(p.image_url.url || "");
            if (url && (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(url) || /^https:\/\//.test(url))) {
                if (url.length > MAX_IMAGE_CHARS) throw httpError(413, "An image is too big (6 MB at most).");
                images++;
                return { type: "image_url", image_url: { url } };
            }
            throw httpError(400, "Only text and images (png, jpeg, webp, gif) can be sent.");
        });
        return { role: m.role, content: parts };
    });
    if (chars > MAX_TEXT) throw httpError(413, "The conversation is too long. Start a new chat.");
    if (images > 10) throw httpError(400, "At most 10 images per request.");
    return { messages: out, images };
}

const modelId = (v) => { const m = String(v || "").trim(); if (m && !/^[\w.:/@+-]{1,120}$/.test(m)) throw httpError(400, "That model name is not valid."); return m; };

/* ---------- settings ---------- */
router.get("/settings", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const s = await ChatSettings.findOne({ owner: req.rootUser._id }).lean();
        return res.json(publicView(s, await stashrGatewayUrl()));
    } catch (e) { return fail(res, e, "Could not load the chat settings."); }
});

router.put("/settings", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        const set = { updatedAt: new Date() };
        const current = await ChatSettings.findOne({ owner: req.rootUser._id }).lean();
        const provider = b.provider !== undefined ? String(b.provider) : (current && current.provider) || "openai";
        if (!PROVIDERS[provider]) throw httpError(400, "Unknown provider.");
        if (b.provider !== undefined) set.provider = provider;
        if (b.baseUrl !== undefined) set.baseUrl = b.baseUrl ? await checkBaseUrl(b.baseUrl) : "";
        if (provider === "custom" && !(set.baseUrl !== undefined ? set.baseUrl : current && current.baseUrl)) throw httpError(400, "Give the API address, like https://api.example.com/v1");
        if (b.apiKey !== undefined && String(b.apiKey).trim()) {
            const key = String(b.apiKey).trim();
            if (key.length < 8 || key.length > 400 || /\s/.test(key)) throw httpError(400, "That does not look like an API key.");
            set.keySealed = seal(key);
            set.keyHint = key.slice(-4);
        }
        if (b.defaultModel !== undefined) set.defaultModel = modelId(b.defaultModel);
        if (b.visionModel !== undefined) set.visionModel = modelId(b.visionModel);
        if (b.systemPrompt !== undefined) { const t = String(b.systemPrompt); if (t.length > 4000) throw httpError(400, "The instructions are too long (4000 characters at most)."); set.systemPrompt = t; }
        if (b.voice !== undefined) { if (!VOICES.includes(b.voice)) throw httpError(400, "Voice must be 'browser' or 'provider'."); set.voice = b.voice; }
        // a new provider starts from its own default models unless they were given too
        if (b.provider !== undefined && current && current.provider !== provider) {
            if (b.defaultModel === undefined) set.defaultModel = "";
            if (b.visionModel === undefined) set.visionModel = "";
        }
        const doc = await ChatSettings.findOneAndUpdate({ owner: req.rootUser._id }, { $set: set }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }).lean();
        return res.json(publicView(doc, await stashrGatewayUrl()));
    } catch (e) { return fail(res, e, "Could not save the chat settings."); }
});

router.delete("/settings/key", authenticate, writeLimiter, async (req, res) => {
    try {
        const doc = await ChatSettings.findOneAndUpdate({ owner: req.rootUser._id }, { $set: { keySealed: "", keyHint: "", updatedAt: new Date() } }, { returnDocument: "after" }).lean();
        return res.json(publicView(doc, await stashrGatewayUrl()));
    } catch (e) { return fail(res, e, "Could not remove the key."); }
});

async function listModels(c) {
    const r = await fetchImpl(c.base + "/models", { headers: headersFor(c, false), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw await upstreamError(r, c);
    const j = await r.json().catch(() => ({}));
    const ids = (Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : []).map((m) => String((m && (m.id || m.name)) || "").replace(/^models\//, "")).filter(Boolean);
    // speech, embedding and image-making models cannot chat
    return [...new Set(ids)].filter((id) => !/whisper|tts|embed|dall-e|moderation|transcribe|davinci|babbage|guard|orpheus|playai|imagen|veo/i.test(id)).sort();
}

router.post("/settings/test", authenticate, writeLimiter, async (req, res) => {
    try { const c = await connection(req.rootUser._id); const models = await listModels(c); return res.json({ ok: true, models: models.length }); }
    catch (e) { return fail(res, e, "Could not reach the provider."); }
});

router.get("/models", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const c = await connection(req.rootUser._id);
        let models = [];
        try { models = await listModels(c); } catch (e) { if (e.status !== 502) throw e; }
        const view = publicView(c.s);
        for (const m of [view.defaultModel, view.visionModel]) if (m && !models.includes(m)) models.unshift(m);
        return res.json({ models, defaultModel: view.defaultModel, visionModel: view.visionModel });
    } catch (e) { return fail(res, e, "Could not load the models."); }
});

/* ---------- chat ---------- */
router.post("/completions", authenticate, chatLimiter, async (req, res) => {
    let c;
    try {
        c = await connection(req.rootUser._id);
        const view = publicView(c.s);
        const { messages, images } = cleanMessages((req.body || {}).messages);
        let model = modelId((req.body || {}).model) || view.defaultModel;
        if (!model) throw httpError(400, "Choose a model first.");
        // a photo in the chat and a text-only default model: the vision model answers this turn
        if (images && model === view.defaultModel && view.visionModel) model = view.visionModel;
        const sys = view.systemPrompt.trim() || "You are a helpful assistant inside Stashr. Answer clearly; use Markdown for lists, tables and code. Reply in the user's language (Hindi, Hinglish or English).";
        const body = { model, stream: true, messages: messages[0].role === "system" ? messages : [{ role: "system", content: sys }, ...messages] };
        const t = Number((req.body || {}).temperature);
        if (Number.isFinite(t) && t >= 0 && t <= 2) body.temperature = t;

        const ctrl = new AbortController();
        res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });   // Stop in the browser stops the provider too
        const r = await fetchImpl(c.base + "/chat/completions", { method: "POST", headers: headersFor(c), body: JSON.stringify(body), signal: ctrl.signal });
        if (!r.ok) throw await upstreamError(r, c);
        res.status(200);
        res.set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", "X-Chat-Model": model, "Access-Control-Expose-Headers": "X-Chat-Model" });
        res.flushHeaders();
        if (!r.body) { res.write("data: [DONE]\n\n"); return res.end(); }
        for await (const chunk of r.body) { res.write(chunk); if (res.flush) res.flush(); }
        return res.end();
    } catch (e) {
        if (e.name === "AbortError") return res.end();
        if (res.headersSent) { try { res.write(`data: ${JSON.stringify({ error: { message: e.message || "The answer stopped." } })}\n\n`); } catch (x) { /* gone */ } return res.end(); }
        return fail(res, e, "Could not reach the provider.");
    }
});

router.post("/transcribe", authenticate, chatLimiter, async (req, res) => {
    try {
        const c = await connection(req.rootUser._id);
        if (!c.p.stt) throw httpError(400, `${c.p.label} has no speech-to-text here; the browser's own voice typing is used instead.`);
        const b = req.body || {};
        const audio = String(b.audio || "");
        const mime = String(b.mime || "audio/webm").split(";")[0];
        if (!/^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|m4a|aac)$/.test(mime)) throw httpError(400, "That audio type is not supported.");
        if (!audio || audio.length > MAX_AUDIO_CHARS || !/^[A-Za-z0-9+/=]+$/.test(audio)) throw httpError(400, "Send the recording as base64 (10 MB at most).");
        const ext = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-m4a": "m4a", "audio/m4a": "m4a", "audio/aac": "aac" }[mime];
        const form = new FormData();
        form.append("file", new Blob([Buffer.from(audio, "base64")], { type: mime }), "speech." + ext);
        form.append("model", c.p.stt);
        if (b.language && /^[a-z]{2}$/.test(b.language)) form.append("language", b.language);
        const r = await fetchImpl(c.base + "/audio/transcriptions", { method: "POST", headers: headersFor(c, false), body: form, signal: AbortSignal.timeout(60000) });
        if (!r.ok) throw await upstreamError(r, c);
        const j = await r.json().catch(() => ({}));
        return res.json({ text: String(j.text || "").trim() });
    } catch (e) { return fail(res, e, "Could not turn the speech into text."); }
});

router.post("/speech", authenticate, chatLimiter, async (req, res) => {
    try {
        const c = await connection(req.rootUser._id);
        if (!c.p.tts) throw httpError(400, `${c.p.label} has no text-to-speech here; the browser's voice is used instead.`);
        const text = String((req.body || {}).text || "").trim();
        if (!text) throw httpError(400, "Nothing to read.");
        if (text.length > 4000) throw httpError(400, "Too long to read in one go (4000 characters at most).");
        const voice = /^[a-z]{2,12}$/.test((req.body || {}).voice || "") ? req.body.voice : "alloy";
        const r = await fetchImpl(c.base + "/audio/speech", { method: "POST", headers: headersFor(c), body: JSON.stringify({ model: c.p.tts, voice, input: text, response_format: "mp3" }), signal: AbortSignal.timeout(60000) });
        if (!r.ok) throw await upstreamError(r, c);
        res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
        return res.send(Buffer.from(await r.arrayBuffer()));
    } catch (e) { return fail(res, e, "Could not read it aloud."); }
});

module.exports = router;
module.exports.fetch = (...a) => fetch(...a);
module.exports.PROVIDERS = PROVIDERS;
module.exports.checkBaseUrl = checkBaseUrl;
module.exports.cleanMessages = cleanMessages;

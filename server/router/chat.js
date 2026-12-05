/*
 * Stashr Chat: a ChatGPT-style chat that runs on the account's own Stashr AI gateway key (sk-stashr_…, made on the AI API page).
 * The key is pasted on the website, sealed with the server key (EncDecManager.seal) and never sent back; the browser talks only to
 * these routes and the server calls the gateway (server/aiGateway, OpenAI-compatible /v1).
 *
 *   GET    /api/chat/settings        model, instructions, { hasKey, keyHint }
 *   PUT    /api/chat/settings        { apiKey?, defaultModel?, systemPrompt? }
 *   DELETE /api/chat/settings/key    forget the key
 *   POST   /api/chat/settings/test   check the saved key against the gateway (lists its models)
 *   GET    /api/chat/models          the models this key may use
 *   POST   /api/chat/completions     { model?, messages } -> the gateway's SSE stream, passed through as it comes. Questions about
 *                                     today are searched on the web first (utils/liveSearch) and answered from the results; when
 *                                     the local model does not know, Groq answers and teaches it (utils/chatTeacher). Stashr's own
 *                                     notes ride along as { stashr: { status, replace, label, note } }.
 *
 * When the local model does not know (or fails), Groq answers and the local model is taught (utils/chatTeacher.js).
 * Open chat (no sign-in): /settings, /models and /completions also answer a visitor without a session. A visitor chats on the
 * Stashr admin's key (CHAT_GUEST_KEY, else the key an admin saved in Chat), without the admin's custom instructions, limited per
 * address (CHAT_GUEST_PER_HOUR, default 30 messages an hour). CHAT_GUEST=off turns it off. Settings stay for signed-in accounts.
 *
 * The gateway's model reads text only. A photo in the chat is first described by Stashr's vision helper (utils/aiAssistant
 * completeVision) and the description goes to the gateway with the question. Voice runs in the browser (speech recognition
 * and speech synthesis). Conversations stay in the browser (IndexedDB): the server keeps only the settings.
 */
const express = require("express");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const ChatSettings = require("../models/chatSettings");
const { seal, unseal } = require("../models/EncDecManager");
const { FORMAT } = require("../aiGateway/lib/keys");
const routing = require("../aiGateway/lib/routing");

const router = express.Router();
router.use(express.json({ limit: "20mb" }));   // photos travel as data URLs; the rest of the API keeps its 1 MB limit

const DEFAULT_GATEWAY = "https://ai.130-210-11-74.sslip.io";
const LOCAL_WAIT_MS = 2500;                  // how long the chat waits for the local model's first words before Groq answers
const LEARNED_SCORE = 0.6;                   // a lesson this close to the question: the local model answers it from what it was taught
const MAX_MESSAGES = 200;
const MAX_TEXT = 200000;
const MAX_IMAGE_CHARS = 8 * 1024 * 1024;     // one image as a data URL (~6 MB file)

const chatLimiter = rateLimit({ windowMs: 60 * 1000, max: 40, message: "Too many messages. Slow down." });
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, message: "Too many changes. Slow down." });
/* Visitors: their own limit per address, not lifted by RATE_LIMIT_MAX (which the general limiter honours). */
const guestHits = new Map();   // ip -> { count, reset }
function guestLimiter(req, res, next) {
    const now = Date.now(), max = Math.max(1, Number(process.env.CHAT_GUEST_PER_HOUR) || 30);
    const ip = req.ip || (req.connection && req.connection.remoteAddress) || "unknown";
    let e = guestHits.get(ip);
    if (!e || e.reset <= now) { e = { count: 0, reset: now + 60 * 60 * 1000 }; guestHits.set(ip, e); }
    if (guestHits.size > 5000) for (const [k, v] of guestHits) if (v.reset <= now) guestHits.delete(k);
    if (++e.count > max) {
        res.set("Retry-After", String(Math.ceil((e.reset - now) / 1000)));
        return res.status(429).json({ error: "The open chat allows " + max + " messages an hour. Sign in to Stashr to keep chatting." });
    }
    return next();
}

const httpError = (status, message) => Object.assign(new Error(message), { status });
const fail = (res, e, fallback) => res.status(Number.isInteger(e.status) ? e.status : 500).json({ error: Number.isInteger(e.status) ? e.message : fallback });
const fetchImpl = (...a) => module.exports.fetch(...a);           // tests replace router.fetch
const describe = (...a) => module.exports.describePhoto(...a);   // tests replace router.describePhoto

/* The gateway's address: AI_GATEWAY_URL, else the address set on the AI Infrastructure page, else the Oracle server's. */
async function gatewayUrl() {
    let base = process.env.AI_GATEWAY_URL || "";
    if (!base) {
        try { base = (await require("../aiGateway/lib/settings").getSettings()).publicBaseUrl || ""; } catch (e) { /* not set */ }
    }
    return (base || DEFAULT_GATEWAY).replace(/\/+$/, "").replace(/\/v1$/, "") + "/v1";
}

const publicView = (doc) => {
    const s = doc || {};
    return { provider: "stashr", hasKey: Boolean(s.keySealed), keyHint: s.keyHint || "", defaultModel: s.defaultModel || "auto", systemPrompt: s.systemPrompt || "", voice: "browser", canTranscribe: false, canSpeak: false };
};

/* The account's gateway connection, or a 400 that says what to set. */
async function connection(owner) {
    const s = await ChatSettings.findOne({ owner }).lean();
    if (!s || !s.keySealed) throw httpError(400, "Add your Stashr AI key first: Chat → API key & settings.");
    let key;
    try { key = unseal(s.keySealed); } catch (e) { throw httpError(400, "The saved key could not be read. Paste it again in Chat → API key & settings."); }
    if (!FORMAT.test(key)) throw httpError(400, "The saved key is not a Stashr AI key (sk-stashr_…). Paste your Stashr key again.");
    return { s, key, base: await gatewayUrl() };
}

/* ---------- the open chat (no sign-in) ---------- */
const guestOff = () => /^(off|0|false|no)$/i.test(String(process.env.CHAT_GUEST || "").trim());

/** A session if the request has a working one; otherwise the request goes on as a visitor (req.guest). */
function maybeAuth(req, res, next) {
    if (!authenticate.readTokens(req).length) { req.guest = true; return next(); }
    // a stale or signed-out token is not an error here: the visitor just chats as a guest
    const shim = Object.create(res);
    shim.status = (code) => (code === 401 ? { json: () => { req.guest = true; next(); } } : res.status(code));
    return authenticate(req, shim, next);
}
const limitGuests = (req, res, next) => (req.guest ? guestLimiter(req, res, next) : next());

/** The visitor's connection: the admin's key. owner is the admin account (lessons and teaching go there), or null. */
async function guestConnection() {
    if (guestOff()) throw httpError(401, "Sign in to Stashr to use the chat.");
    const User = require("../models/schema");
    const { ADMINS } = require("../utils/registryDefaults");
    const admins = ADMINS.length ? await User.find({ email: { $in: ADMINS } }).select("_id email").lean() : [];
    const base = await gatewayUrl();
    const envKey = String(process.env.CHAT_GUEST_KEY || "").trim();
    if (FORMAT.test(envKey)) return { s: { defaultModel: "auto" }, key: envKey, base, owner: admins[0] || null, guest: true };
    for (const a of admins) {
        const s = await ChatSettings.findOne({ owner: a._id, keySealed: { $nin: ["", null] } }).lean();
        if (!s) continue;
        let key = "";
        try { key = unseal(s.keySealed); } catch (e) { continue; }
        if (FORMAT.test(key)) return { s: { defaultModel: s.defaultModel || "auto" }, key, base, owner: a, guest: true };
    }
    throw httpError(503, "The open chat is not set up yet. Sign in to Stashr and use your own key.");
}
const connectionFor = (req) => (req.guest ? guestConnection() : connection(req.rootUser._id));

const headersFor = (c, json = true) => ({ Authorization: "Bearer " + c.key, ...(json ? { "Content-Type": "application/json" } : {}) });

/* The gateway's own error message, cut short; never echoes the key. */
async function upstreamError(r, c) {
    let msg = "";
    try { const t = await r.text(); try { const j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || j.message || t; } catch (e) { msg = t; } } catch (e) { /* none */ }
    msg = String(msg || "").split(c.key).join("[key]").slice(0, 400);
    if (r.status === 401) return httpError(400, "The Stashr AI gateway refused the key" + (msg ? ": " + msg : "."));
    if (r.status === 403) return httpError(400, msg || "This key may not do that. Check it on the AI API page.");
    if (r.status === 429) return httpError(429, msg || "Too many requests, or the key's quota is used up.");
    return httpError(502, "The Stashr AI gateway answered " + r.status + (msg ? ": " + msg : "."));
}

/* ---------- messages: text, and images as data URLs ---------- */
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
            if (url && /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(url)) {
                if (url.length > MAX_IMAGE_CHARS) throw httpError(413, "An image is too big (6 MB at most).");
                images++;
                return { type: "image_url", image_url: { url } };
            }
            throw httpError(400, "Only text and photos (png, jpeg, webp) can be sent.");
        });
        return { role: m.role, content: parts };
    });
    if (chars > MAX_TEXT) throw httpError(413, "The conversation is too long. Start a new chat.");
    if (images > 10) throw httpError(400, "At most 10 images per request.");
    return { messages: out, images };
}

/* What the photo shows, from Stashr's vision helper; null when it is not set up or could not read it. */
async function describePhoto(dataUrl, question) {
    const m = /^data:(image\/[a-z]+);base64,(.*)$/.exec(dataUrl);
    if (!m) return null;
    const mime = m[1] === "image/jpg" ? "image/jpeg" : m[1];
    const system = "You describe photos for a text-only assistant. Reply as JSON: {\"description\": \"...\"}. Describe everything useful: objects, people (no names), text in the image word for word, numbers, colours, layout, problems or errors shown.";
    const r = await require("../utils/aiAssistant").completeVision(system, "The user asks: " + String(question || "What is in this photo?").slice(0, 500), { imageBase64: m[2], mimeType: mime, consumer: "chat" }).catch(() => null);
    if (!r || !r.text) return null;
    try { const j = JSON.parse(r.text); if (j && typeof j.description === "string") return j.description.trim(); } catch (e) { /* plain text */ }
    return r.text.trim();
}

/* The gateway reads text only: each photo becomes "[Photo 1: …]" in the message. Only the newest message's photos are read (older ones were answered already). */
async function textOnly(messages) {
    const lastUser = messages.map((m) => m.role).lastIndexOf("user");
    const out = [];
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        if (typeof m.content === "string") { out.push(m); continue; }
        const text = m.content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
        const imgs = m.content.filter((p) => p.type === "image_url");
        const notes = [];
        for (let n = 0; n < imgs.length; n++) {
            const d = i === lastUser ? await describe(imgs[n].image_url.url, text) : null;
            notes.push(d ? `[Photo ${n + 1}: ${d}]` : i === lastUser ? `[Photo ${n + 1}: attached, but it could not be read]` : `[Photo ${n + 1} attached earlier]`);
        }
        out.push({ role: m.role, content: [notes.join("\n"), text].filter(Boolean).join("\n\n") });
    }
    return out;
}

const modelId = (v) => { const m = String(v || "").trim(); if (m && !/^[\w.:/@+-]{1,100}$/.test(m)) throw httpError(400, "That model name is not valid."); return m; };

/* ---------- settings ---------- */
router.get("/settings", maybeAuth, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        if (req.guest) {
            const ok = await guestConnection().then(() => true, (e) => (e.status === 401 ? null : false));
            if (ok === null) return res.status(401).json({ error: "Sign in to Stashr to use the chat." });
            return res.json({ ...publicView({ defaultModel: "auto" }), guest: true, hasKey: ok });
        }
        return res.json(publicView(await ChatSettings.findOne({ owner: req.rootUser._id }).lean()));
    } catch (e) { return fail(res, e, "Could not load the chat settings."); }
});

router.put("/settings", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        const set = { updatedAt: new Date(), provider: "stashr", baseUrl: "" };
        if (b.apiKey !== undefined && String(b.apiKey).trim()) {
            const key = String(b.apiKey).trim();
            if (!FORMAT.test(key)) throw httpError(400, "That is not a Stashr AI key. It starts with sk-stashr_ (make one on the AI API page).");
            set.keySealed = seal(key);
            set.keyHint = key.slice(-4);
        }
        if (b.defaultModel !== undefined) set.defaultModel = modelId(b.defaultModel);
        if (b.systemPrompt !== undefined) { const t = String(b.systemPrompt); if (t.length > 4000) throw httpError(400, "The instructions are too long (4000 characters at most)."); set.systemPrompt = t; }
        const doc = await ChatSettings.findOneAndUpdate({ owner: req.rootUser._id }, { $set: set }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }).lean();
        return res.json(publicView(doc));
    } catch (e) { return fail(res, e, "Could not save the chat settings."); }
});

router.delete("/settings/key", authenticate, writeLimiter, async (req, res) => {
    try {
        const doc = await ChatSettings.findOneAndUpdate({ owner: req.rootUser._id }, { $set: { keySealed: "", keyHint: "", updatedAt: new Date() } }, { returnDocument: "after" }).lean();
        return res.json(publicView(doc));
    } catch (e) { return fail(res, e, "Could not remove the key."); }
});

async function listModels(c) {
    const r = await fetchImpl(c.base + "/models", { headers: headersFor(c, false), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw await upstreamError(r, c);
    const j = await r.json().catch(() => ({}));
    return [...new Set((Array.isArray(j.data) ? j.data : []).map((m) => String((m && m.id) || "")).filter(Boolean))];
}

router.post("/settings/test", authenticate, writeLimiter, async (req, res) => {
    try { const c = await connection(req.rootUser._id); const models = await listModels(c); return res.json({ ok: true, models: models.length }); }
    catch (e) { return fail(res, e, "Could not reach the Stashr AI gateway."); }
});

router.get("/models", maybeAuth, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const c = await connectionFor(req);
        let models = [];
        try { models = await listModels(c); } catch (e) { if (e.status !== 502 && e.status !== 400) throw e; }   // a key without the "models" permission still chats
        const view = publicView(c.s);
        if (module.exports.teacher.groqReady() && !models.includes("groq")) models.unshift("groq");   // Groq first, by hand
        if (!models.includes("auto")) models.unshift("auto");
        if (view.defaultModel && !models.includes(view.defaultModel)) models.unshift(view.defaultModel);
        return res.json({ models, defaultModel: view.defaultModel });
    } catch (e) { return fail(res, e, "Could not load the models."); }
});

/* ---------- chat ---------- */
// short on purpose: the small local models answer best to a few plain sentences, and a shorter prompt is read faster on the CPU
const SYSTEM = "You are Stashr Chat, a helpful assistant. Answer clearly and correctly; use Markdown for lists, tables and code. "
    + "Small talk gets a short, friendly reply. "
    + "A message with [Photo …: description] means the user's photo shows that: answer as if you saw it. "
    + "If you do not know something (for example recent news or release dates), say plainly that you do not know.";

const sse = (res, obj) => res.write(`data: ${typeof obj === "string" ? obj : JSON.stringify(obj)}\n\n`);
const openSse = (res, model) => {
    if (res.headersSent) return;
    res.status(200);
    res.set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", "X-Chat-Model": model, "Access-Control-Expose-Headers": "X-Chat-Model" });
    res.flushHeaders();
};

/*
 * The local model answers first and streams. If it said it does not know, or the gateway failed, the browser is told to clear
 * that answer ({ stashr: { replace: true } }) and Groq's answer follows; the question and Groq's answer are kept so the local
 * model is taught (utils/chatTeacher.js). A message with a secret or personal data never leaves the server.
 */
router.post("/completions", maybeAuth, chatLimiter, limitGuests, async (req, res) => {
    let c;
    const teacher = module.exports.teacher;
    try {
        c = await connectionFor(req);
        // whose lessons the model is given and who its new lessons are kept for: the visitor's are the admin's
        const learner = req.guest ? (c.owner ? { _id: c.owner._id, email: c.owner.email } : null) : req.rootUser;
        const view = publicView(c.s);
        const { messages, images } = cleanMessages((req.body || {}).messages);
        const model = modelId((req.body || {}).model) || view.defaultModel || "auto";
        const text = images ? await textOnly(messages) : messages;
        const question = teacher.lastUserText(text);
        const mayAsk = !teacher.sensitive(text.filter((m) => m.role !== "system"));
        const fresh = mayAsk && teacher.needsFresh(question);       // about today: news, a release, a score, a price
        // the kind of work, from the last question only (the gateway would read these instructions and the whole chat too,
        // and send even "hi" to its biggest, slowest model)
        const task = routing.classify(question || "hi");
        // lessons about today go stale: for those, only ones taught in the last two days
        const lessons = (learner ? await teacher.lessonsFor(learner._id, question, fresh ? { maxAgeDays: 2 } : {}).catch(() => []) : []);
        // who answers first: the local models (small talk, code, extraction, anything taught before) or Groq (the rest)
        const route = teacher.plan({ model, question, mayAsk, task, groqUp: teacher.groqReady() });
        const gatewayModel = model === "groq" ? "auto" : model;
        const sys = (view.systemPrompt.trim() ? view.systemPrompt.trim() + "\n\n" + SYSTEM : SYSTEM) + ` Today is ${teacher.today()}. ` + teacher.langRule(question) + teacher.lessonText(lessons);
        let convo = text[0].role === "system" ? text : [{ role: "system", content: sys }, ...text];

        const ctrl = new AbortController();
        res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });   // Stop in the browser stops everything behind it too
        openSse(res, model);
        const flush = () => { if (res.flush) res.flush(); };

        // Groq streams its answer straight to the browser; replace clears what the local model said first
        let hits = [];
        const fromGroq = async ({ label, note = "", replace = false }) => {
            if (replace) { sse(res, { stashr: { replace: true, by: "groq", status: "Asking Groq…", note } }); flush(); }
            let first = true;
            const g = await teacher.streamGroq(text, { hits, custom: view.systemPrompt, task, signal: ctrl.signal, onText: (piece) => {
                sse(res, { choices: [{ delta: { content: piece } }], ...(first ? { stashr: { model: "groq", label, note, status: "" } } : {}) });
                first = false; flush();
            } });
            if (g && hits.length) sse(res, { choices: [{ delta: { content: teacher.sourceList(hits) } }] });
            if (g && learner) await teacher.teach(learner, question, g.text, g.model).catch(() => false);   // the local model learns it
            return g;
        };

        // 0. asked before, word for word: the answer Groq gave then, at once, with no model at all
        const remembered = teacher.memoryFor({ lessons, messages: text, question, fresh, model });
        if (remembered) {
            sse(res, { choices: [{ delta: { content: remembered.target } }], stashr: { status: "", label: "Stashr memory", note: "Answered from what Groq taught before." } });
            sse(res, "[DONE]");
            return res.end();
        }

        // 1. about today: search the web first
        if (fresh) {
            sse(res, { stashr: { status: "Searching the web…" } }); flush();
            hits = await teacher.liveSearch(text).catch(() => []);
            if (ctrl.signal.aborted) return res.end();
        }

        // 2. Groq first, for what the local models answer slowly or poorly on this server's CPU
        if (route === "groq") {
            sse(res, { stashr: { status: hits.length ? "Reading " + hits.length + " results…" : "Thinking…" } }); flush();
            const g = await fromGroq({ label: hits.length ? "Groq · web" : "Groq", note: hits.length ? "Answered from today's web results." : "" });
            if (g) { sse(res, "[DONE]"); return res.end(); }
            // no Groq key answered (limit reached, all busy): the local model takes it
        }

        // 3. the local models (the Stashr AI gateway)
        if (hits.length) {
            convo = [{ ...convo[0], content: convo[0].content + "\n\n" + teacher.notes(hits, teacher.today())
                + "\nThese results are from today: use them over what you remember for anything recent, and give the answer first." }, ...convo.slice(1)];
        }
        const learned = lessons.some((l) => l.score >= LEARNED_SCORE);   // the local model was given a lesson close to this question
        let local = "", failed = "", slow = false, named = false;
        // no word from the local model within the wait (a cold or busy model on the CPU): Groq answers instead
        const gw = new AbortController();
        ctrl.signal.addEventListener("abort", () => gw.abort());
        const canSkip = mayAsk && teacher.groqReady() && route !== "groq";
        const waitMs = Math.max(1000, Number(process.env.CHAT_LOCAL_WAIT_MS) || LOCAL_WAIT_MS);
        const timer = canSkip ? setTimeout(() => { if (!local) { slow = true; gw.abort(); } }, waitMs) : null;
        sse(res, { stashr: { status: "Thinking…" } }); flush();
        let r = null;
        try {
            const body = { model: gatewayModel, stream: true, messages: convo, ...(gatewayModel === "auto" ? { task } : {}) };
            try { r = await fetchImpl(c.base + "/chat/completions", { method: "POST", headers: headersFor(c), body: JSON.stringify(body), signal: gw.signal }); }
            catch (e) { if (e.name !== "AbortError") failed = "The Stashr AI gateway could not be reached."; else if (!slow) throw e; }
            if (r && !r.ok) {
                const err = await upstreamError(r, c);
                if (err.status !== 502 || !mayAsk) throw err;   // a refused key or a quota is the user's to fix, not Groq's
                failed = err.message;
            }
            if (r && r.ok && r.body) {
                // pass the stream through, keep its text, and hold back its [DONE] until we know whether Groq must answer
                const dec = new TextDecoder();
                let buf = "";
                for await (const chunk of r.body) {
                    buf += dec.decode(chunk, { stream: true });
                    let i;
                    while ((i = buf.indexOf("\n")) >= 0) {
                        const line = buf.slice(0, i).trim();
                        buf = buf.slice(i + 1);
                        if (!line.startsWith("data:")) continue;
                        const data = line.slice(5).trim();
                        if (data === "[DONE]") continue;
                        let j; try { j = JSON.parse(data); } catch (e) { continue; }
                        if (j.error) { failed = (j.error && j.error.message) || "The local model stopped."; continue; }
                        const piece = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
                        if (piece) local += piece;
                        if (!named && j.model) {   // say which local model answers, and when it answers from what it was taught
                            named = true;
                            sse(res, { stashr: { status: "", label: String(j.model).slice(0, 60) + (learned ? " · learned" : hits.length ? " · web" : "") } });
                        }
                        sse(res, data);
                        flush();
                    }
                }
            }
        } catch (e) {
            if (!(e.name === "AbortError" && slow)) throw e;
        } finally { clearTimeout(timer); }
        if (slow && !local) failed = "The local model was slow, so Groq answered.";

        if ((failed || teacher.dontKnow(local)) && mayAsk && teacher.groqReady() && route !== "groq") {
            if (!fresh && !failed) hits = await teacher.liveSearch(text).catch(() => []);   // it did not know: today's web may
            const g = await fromGroq({ replace: true,
                label: slow ? "Groq · local was slow" : failed ? "Groq" : "Groq · taught the local model",
                note: slow ? "The local model was slow, so Groq answered." : failed ? "The local model failed, so Groq answered." : "The local model did not know, so Groq answered and taught it." });
            if (!g) sse(res, { error: { message: failed || "The local model did not know, and Groq could not answer right now." } });
        } else if (failed) sse(res, { error: { message: failed } });
        sse(res, "[DONE]");
        return res.end();
    } catch (e) {
        if (e.name === "AbortError") return res.end();
        if (res.headersSent) { try { sse(res, { error: { message: e.message || "The answer stopped." } }); sse(res, "[DONE]"); } catch (x) { /* gone */ } return res.end(); }
        return fail(res, e, "Could not reach the Stashr AI gateway.");
    }
});

module.exports = router;
module.exports.fetch = (...a) => fetch(...a);
module.exports.describePhoto = describePhoto;
module.exports.gatewayUrl = gatewayUrl;
module.exports.cleanMessages = cleanMessages;
module.exports.teacher = require("../utils/chatTeacher");
module.exports._guestHits = guestHits;   // tests replace parts of it

/*
 * Groq as the teacher: reads Telegram deal posts and writes the right answer (is it one product deal? its name, price,
 * MRP). Those answers are the training labels of the deal-post model (model.js), and the reference the page scores
 * the model and the rule parser against. Keys and models follow the rest of Stashr (GROQ_API_KEY, _2.._5, GROQ_API_KEYS;
 * DEAL_ML_GROQ_MODELS="a,b" to change the list; a limited model/key cools down and the next one answers).
 *
 *   labelBatch(posts, { fetchImpl })  posts: [{ id, text }]  ->  { labels: Map(id -> label), model, usage, errors }
 *   sanitize(item, text)              one answer -> a label, or null when it cannot be trusted (not in the post)
 */
const T = require("./text");
const pool = require("../groqPool");

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
// The chat models this Groq account lists as usable for answering (limits seen: 30 requests/min, 1K requests/day, 8K tokens/min,
// 200K tokens/day each). The prompt-guard / safeguard models are classifiers, never used for labelling; allam-2-7b (Arabic-focused)
// can be added through DEAL_ML_GROQ_MODELS but is not a default.
const DEFAULT_MODELS = "openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b";
const NOT_FOR_LABELLING = /prompt-guard|safeguard|\bguard\b/i;
/**
 * What Groq itself reports, parsed. Every response carries the limits of the key's organisation for that model:
 *   x-ratelimit-limit-requests / remaining-requests  requests per DAY   (reset-requests: time to the daily reset)
 *   x-ratelimit-limit-tokens   / remaining-tokens    tokens per MINUTE  (reset-tokens: time until the minute window refills)
 * A 429 also carries retry-after and an error text with the exact numbers ("Limit 100000, Used 99800, Requested 500") for
 * whichever limit was hit, including tokens per day, which no header reports.
 */
function parseDuration(text) {
    const s = String(text || "").trim();
    if (!s) return null;
    let sec = 0, any = false;
    for (const m of s.matchAll(/(\d+(?:\.\d+)?)(ms|d|h|m|s)/g)) {
        any = true;
        sec += Number(m[1]) * ({ ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 })[m[2]];
    }
    if (!any && /^\d+(\.\d+)?$/.test(s)) return Number(s);
    return any ? Math.round(sec * 1000) / 1000 : null;
}
const hdr = (headers, name) => (headers && typeof headers.get === "function" ? headers.get(name) : undefined);
const toNum = (v) => { const n = Number(v); return v !== undefined && v !== null && v !== "" && Number.isFinite(n) ? n : null; };
function parseHeaders(headers) {
    const out = {
        limitRequests: toNum(hdr(headers, "x-ratelimit-limit-requests")), limitTokens: toNum(hdr(headers, "x-ratelimit-limit-tokens")),
        remainingRequests: toNum(hdr(headers, "x-ratelimit-remaining-requests")), remainingTokens: toNum(hdr(headers, "x-ratelimit-remaining-tokens")),
        resetRequestsSec: parseDuration(hdr(headers, "x-ratelimit-reset-requests")), resetTokensSec: parseDuration(hdr(headers, "x-ratelimit-reset-tokens")),
        retryAfterSec: parseDuration(hdr(headers, "retry-after"))
    };
    return Object.values(out).some((v) => v !== null) ? out : null;
}
/** "…on tokens per day (TPD): Limit 100000, Used 99800, Requested 500. Please try again in 5m30s." -> the numbers. */
function parseLimitError(message) {
    const t = String(message || "");
    const m = /on (tokens|requests) per (minute|day|hour|second) \((\w+)\): Limit (\d+), Used (\d+), Requested (\d+)/i.exec(t);
    if (!m) return /rate limit/i.test(t) ? { kind: "", limit: null, used: null, requested: null, retrySec: parseDuration((/try again in ([\w.]+)/i.exec(t) || [])[1]), org: (/organization `([^`]+)`/.exec(t) || [])[1] || "" } : null;
    return {
        kind: m[3].toUpperCase(), limit: Number(m[4]), used: Number(m[5]), requested: Number(m[6]),
        retrySec: parseDuration((/try again in ([\w.]+)/i.exec(t) || [])[1]), org: (/organization `([^`]+)`/.exec(t) || [])[1] || ""
    };
}
// somebody (utils/dealml/groqStore.js) wants every response: the page's Groq limits and usage
let sink = null;
const setSink = (fn) => { sink = fn; };
const emit = (evt) => {
    try { if (sink) Promise.resolve(sink({ at: Date.now(), ...evt })).catch(() => {}); } catch { /* the page's numbers never break labelling */ }
    // every real call counts against Deal Radar's share of Groq (the probe that reads limits does not)
    if (!evt.probe && !evt.network) { const u = evt.usage || {}; pool.record("dealradar", { requests: 1, tokens: (u.prompt || 0) + (u.completion || 0) }); }
};

const cooling = new Map();            // "key|model" -> time it may be tried again (after a 429)
const memLimits = new Map();         // "key|model" -> what Groq last said is left: { remTok, remReq, tokAt, reqAt }

/** How long to leave a key/model alone after a 429: the per-minute limits refill within seconds, the DAILY ones only at the reset. */
function coolSeconds(hit, retryAfter) {
    const base = Number(retryAfter) || (hit && hit.retrySec) || 60;
    return hit && (hit.kind === "TPD" || hit.kind === "RPD") ? Math.min(86400, Math.max(60, base)) : Math.min(300, base);
}
/** The answer's JSON, also when a model wraps it in <think>…</think> or text. */
function parseContent(content) {
    const text = String(content || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    try { return JSON.parse(text); } catch { /* look for the object inside */ }
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) throw new Error("no json");
    return JSON.parse(m[0]);
}
const estimateTokens = (posts) => 600 + Math.ceil(posts.reduce((n, p) => n + String(p.text || "").slice(0, 900).length, 0) / 3) + 700;
/** Groq said this key/model has too little left right now (and when it refills): skip it instead of earning a 429. */
function exhausted(slot, need) {
    const m = memLimits.get(slot);
    if (!m) return false;
    const now = Date.now();
    if (m.remReq === 0 && now < m.reqAt) return true;
    return m.remTok != null && m.remTok < need && now < m.tokAt;
}
function remember(slot, limits) {
    if (!limits) return;
    const now = Date.now();
    memLimits.set(slot, {
        remTok: limits.remainingTokens, remReq: limits.remainingRequests,
        tokAt: now + (limits.resetTokensSec || 0) * 1000, reqAt: now + (limits.resetRequestsSec || 0) * 1000
    });
}
let turn = 0;
const perKey = new Map();           // "…ab12" -> { calls, ok, limited, failed, lastError, until: { model: ms } }
const keyId = (key) => `…${String(key).slice(-4)}`;
const keyStat = (key) => { const id = keyId(key); if (!perKey.has(id)) perKey.set(id, { id, calls: 0, ok: 0, limited: 0, failed: 0, lastError: "", until: {} }); return perKey.get(id); };
/** One row per configured key for the page: how it is doing, and until when each model is cooling down on it. */
function keyStatus(env = process.env) {
    const now = Date.now();
    return allKeys(env).map((k) => {
        const s = keyStat(k);
        const cooling = Object.entries(s.until).filter(([, t]) => t > now).map(([m, t]) => ({ model: m, seconds: Math.ceil((t - now) / 1000) }));
        return { id: s.id, calls: s.calls, ok: s.ok, limited: s.limited, failed: s.failed, lastError: s.lastError, cooling };
    });
}
const stats = { calls: 0, ok: 0, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0, lastError: "", lastModel: "", byModel: {} };

/** The keys Deal Radar may use right now (the Groq page decides which keys, and its limits); [] when it is off or over its limit. */
function keys(env = process.env) { return pool.keysFor("dealradar", env); }
/** Every Groq key in the environment, whoever may use it (the Groq page lists them all). */
const allKeys = (env = process.env) => pool.envKeys(env);
const models = (env = process.env) => String(env.DEAL_ML_GROQ_MODELS || DEFAULT_MODELS).split(",").map((m) => m.trim()).filter((m) => m && !NOT_FOR_LABELLING.test(m));
const configured = (env = process.env) => keys(env).length > 0;

const SYSTEM = `You label posts from Indian shopping-deal Telegram channels so a parser can be trained. For EACH post return:
- is_deal: true ONLY when the post is about ONE specific product with ONE selling price. false for round-ups (several products, "Upto 70% off on brand", "Under 499", category sales), cashback / coupon / bank-offer posts, ads (loans, credit cards, apps), and posts that name no product.
- title: the product name only, copied from the post. Remove the price phrase ("at ₹199", "@499", "- ₹60/item", "Only ₹99"), promo prefixes ("Loot:", "Grab :", "60% Off :", "Amazon |"), store tags and coupon text. Keep brand, model, variant, size and pack ("Pack Of 2").
- price: the selling price in rupees as a number (the price a buyer pays). Not a bank-offer amount, coupon amount, cashback, EMI, voucher face value or the MRP. "1,02,990" = 102990, "47.990" = 47990, "24.9k" = 24900.
- mrp: the original / MRP / struck-through price in rupees ONLY when the post states it (the text marks struck-through amounts as ~price~), otherwise null.
Use null for price/mrp and "" for title when is_deal is false. Never invent a number or a word that is not in the post.
Answer with JSON only: {"items":[{"i":0,"is_deal":true,"title":"...","price":1299,"mrp":2990}, ...]} with one item per post, in order.`;

function userPrompt(posts) {
    return posts.map((p, i) => `[#${i}]\n${String(p.text).slice(0, 900)}\n[/#${i}]`).join("\n\n");
}

const num = (v) => { if (v === null || v === undefined || v === "") return null; const n = Number(String(v).replace(/,/g, "")); return Number.isFinite(n) && n > 0 && n <= 5000000 ? n : null; };

/** The numbers a post actually contains (a label's price/MRP must be one of them, or the answer was made up). */
function postNumbers(text) { return new Set(T.numberMentions(text).map((n) => n.value)); }

/** One model answer -> { isDeal, title, price, mrp } or null. Rejects titles/prices that are not in the post. */
function sanitize(item, text) {
    if (!item || typeof item !== "object") return null;
    const isDeal = item.is_deal === true || item.is_deal === "true";
    if (!isDeal) return { isDeal: false, title: "", price: null, mrp: null };
    const title = String(item.title || "").replace(/\s+/g, " ").trim();
    const price = num(item.price);
    let mrp = num(item.mrp);
    if (!title || price === null) return null;
    const lines = T.splitLines(text).filter((l) => l.clean);
    const best = lines.reduce((m, l) => Math.max(m, T.titleF1(l.clean, title)), 0);
    if (best < 0.5) return null;                                    // the name is not in the post
    const nums = postNumbers(text);
    if (!nums.has(price)) return null;                              // invented price
    if (mrp !== null && (!nums.has(mrp) || mrp <= price)) mrp = null;
    return { isDeal: true, title, price, mrp };
}

async function callGroq({ key, model, posts, fetchImpl, timeoutMs }) {
    const body = {
        model, temperature: 0, max_tokens: 1400,
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: userPrompt(posts) }]
    };
    if (/gpt-oss/.test(model)) body.reasoning_effort = "low";
    const res = await fetchImpl(GROQ_URL, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)
    });
    return res;
}

/** Label up to ~8 posts in one request. Never throws: failures come back as `errors`. */
async function labelBatch(posts, { fetchImpl = fetch, timeoutMs = 45000, env = process.env } = {}) {
    const ks = keys(env), ms = models(env);
    const out = { labels: new Map(), model: "", usage: { prompt: 0, completion: 0 }, errors: [] };
    if (!ks.length || !posts.length) {
        if (!ks.length) { out.errors.push(allKeys(env).length ? "groq_blocked" : "no_groq_key"); if (allKeys(env).length) pool.noteBlocked("dealradar"); }
        return out;
    }
    const start = turn++ % ks.length;
    const order = [...ks.slice(start), ...ks.slice(0, start)];
    for (const model of ms) {
        for (const key of order) {
            const slot = `${key.slice(-6)}|${model}`;
            if ((cooling.get(slot) || 0) > Date.now()) continue;
            if (exhausted(slot, estimateTokens(posts))) continue;
            stats.calls++;
            const ks = keyStat(key); ks.calls++;
            let res;
            try { res = await callGroq({ key, model, posts, fetchImpl, timeoutMs }); }
            catch (e) { stats.failed++; ks.failed++; stats.lastError = ks.lastError = `${model}: ${e.name || "network"}`; out.errors.push(stats.lastError); emit({ key, model, status: 0, network: true }); continue; }
            if (res.status === 429) {
                let hit = null;
                try { const body = typeof res.json === "function" ? await res.json() : null; hit = parseLimitError(body && body.error && body.error.message); } catch { /* the headers still say enough */ }
                emit({ key, model, status: 429, limits: parseHeaders(res.headers), hit });
                remember(slot, parseHeaders(res.headers));
                const wait = coolSeconds(hit, res.headers && res.headers.get && res.headers.get("retry-after"));
                cooling.set(slot, Date.now() + wait * 1000);
                ks.until[model] = Date.now() + wait * 1000; ks.limited++;
                stats.rateLimited++; stats.lastError = `${model}: rate limited`; out.errors.push("rate_limited");
                continue;
            }
            if (!res.ok) { emit({ key, model, status: res.status, limits: parseHeaders(res.headers) }); stats.failed++; ks.failed++; stats.lastError = ks.lastError = `${model}: HTTP ${res.status}`; out.errors.push(`http_${res.status}`); if ([400, 401, 403, 404, 422].includes(res.status)) cooling.set(slot, Date.now() + 3600e3); continue; }      // not there / not allowed / not accepted: an hour, not every batch

            let json;
            try { json = await res.json(); } catch { stats.failed++; continue; }
            let items;
            try { items = parseContent(json.choices[0].message.content).items; } catch { stats.failed++; stats.lastError = `${model}: bad JSON`; out.errors.push("bad_json"); continue; }
            if (!Array.isArray(items)) { stats.failed++; continue; }
            const u = json.usage || {};
            remember(slot, parseHeaders(res.headers));
            emit({ key, model, status: 200, limits: parseHeaders(res.headers), usage: { prompt: u.prompt_tokens || 0, completion: u.completion_tokens || 0 } });
            stats.ok++; ks.ok++; stats.lastModel = model; stats.promptTokens += u.prompt_tokens || 0; stats.completionTokens += u.completion_tokens || 0;
            stats.byModel[model] = (stats.byModel[model] || 0) + 1;
            out.model = model; out.usage = { prompt: u.prompt_tokens || 0, completion: u.completion_tokens || 0 };
            for (const it of items) {
                const idx = Number(it && it.i);
                if (!Number.isInteger(idx) || !posts[idx]) continue;
                const label = sanitize(it, posts[idx].text);
                out.labels.set(posts[idx].id, label);          // null = answered but untrustworthy: the post is marked, not retried forever
            }
            return out;
        }
    }
    return out;
}

/**
 * Ask every key for every model with a 1-token question, only to read the limits Groq reports (the page's "Refresh limits"):
 * Groq has no limits endpoint, the numbers come with every answer. Costs one request per key and model.
 */
async function probe({ fetchImpl = fetch, env = process.env, timeoutMs = 20000, pauseMs = 250 } = {}) {
    const rows = [];
    for (const key of allKeys(env)) {
        for (const model of models(env)) {
            const body = { model, max_tokens: 16, temperature: 0, messages: [{ role: "user", content: "Reply with: ok" }] };
            if (/gpt-oss/.test(model)) body.reasoning_effort = "low";
            let status = 0;
            try {
                const res = await fetchImpl(GROQ_URL, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
                status = res.status;
                let usage = null, hit = null;
                if (res.ok) { try { const j = await res.json(); usage = { prompt: (j.usage || {}).prompt_tokens || 0, completion: (j.usage || {}).completion_tokens || 0 }; } catch { /* headers are what matter */ } }
                else if (res.status === 429) { try { const j = await res.json(); hit = parseLimitError(j && j.error && j.error.message); } catch { /* ignore */ } }
                emit({ key, model, status, limits: parseHeaders(res.headers), usage, hit, probe: true });
                if (status === 429) {                       // a limited key/model is limited for labelling too
                    const wait = coolSeconds(hit, hdr(res.headers, "retry-after"));
                    cooling.set(`${key.slice(-6)}|${model}`, Date.now() + wait * 1000);
                    const ks = keyStat(key); ks.limited++; ks.calls++; ks.until[model] = Date.now() + wait * 1000;
                }
            } catch { emit({ key, model, status: 0, network: true, probe: true }); }
            rows.push({ key: keyId(key), model, status });
            if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
        }
    }
    return rows;
}

/** Forget every cooling-down and remembered limit (tests). */
const reset = () => { cooling.clear(); memLimits.clear(); };

module.exports = { allKeys, reset, coolSeconds, parseContent, estimateTokens, probe, parseDuration, parseHeaders, parseLimitError, setSink, keyId, labelBatch, sanitize, keys, models, configured, stats, keyStatus, SYSTEM, userPrompt };

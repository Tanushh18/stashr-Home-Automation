/*
 * Groq in the live path: the answer Deal Radar publishes. A post comes in through POST /deal-ml/parse with mode "groq",
 * its ORIGINAL text goes to Groq (labeler.js: validated, so a title/number that is not in the post is dropped), and the
 * corrected title / price / MRP go back to Deal Radar. The same answer is stored as a training label, so the in-house model
 * learns from every live post without a second Groq call.
 *
 *   - batches of BATCH posts per request, one request per key at the same time (more keys = faster)
 *   - the same post text again (reposts are common) is answered from a cache, no Groq call
 *   - it never holds a deal up: after LIVE_TIMEOUT_MS the post is answered by the in-house model instead (source "model"),
 *     and a busy / limited / switched-off Groq does the same; Deal Radar's own rules remain the last fallback
 *   - the page's "Groq labelling" switch (paused.label) turns this path off too
 *
 * answers(items) -> [{ label: { isDeal, title, price, mrp } | null, source: "groq" | "cache" | "", ms }]  (same order)
 */
const crypto = require("crypto");
const labeler = require("./labeler");
const store = require("./store");
const T = require("./text");

const BATCH = Number(process.env.DEAL_ML_BATCH) || 8;
const LIVE_TIMEOUT_MS = Number(process.env.DEAL_ML_LIVE_TIMEOUT_MS) || 6000;
const MAX_INFLIGHT = Number(process.env.DEAL_ML_LIVE_MAX_INFLIGHT) || 8;       // Groq requests at once for live posts
const CACHE_MAX = 3000, CACHE_TTL_MS = 24 * 3600e3;

const cache = new Map();            // text key -> { label, at }
let inflight = 0;
const stats = { groq: 0, cache: 0, fallback: 0, timeouts: 0, busy: 0 };

/** Reposts differ in their links only: the key is the text without urls, case and spacing. */
const textKey = (text) => crypto.createHash("sha1").update(String(text || "").replace(T.URL_RE, " ").toLowerCase().replace(/\s+/g, " ").trim()).digest("hex");

function remember(key, label) {
    cache.set(key, { label, at: Date.now() });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);       // the oldest goes first
}
function recall(key) {
    const hit = cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > CACHE_TTL_MS) { cache.delete(key); return null; }
    return hit.label;
}

const withTimeout = (promise, ms) => new Promise((resolve) => {
    const t = setTimeout(() => resolve({ timedOut: true }), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve({ failed: true }); });
});

/** Is the live path on: a Groq key exists and the page's Groq switch is not off. */
async function enabled(env = process.env) {
    if (!labeler.configured(env)) return false;
    const st = await store.getState();
    return !(st.paused && st.paused.label);
}

async function answers(items, { fetchImpl, timeoutMs = LIVE_TIMEOUT_MS, env = process.env } = {}) {
    const out = items.map(() => ({ label: null, source: "", ms: 0 }));
    if (!items.length || !(await enabled(env))) { stats.fallback += items.length; return out; }
    const started = Date.now();
    const keys = items.map((it) => textKey(it.text));
    const todo = [];
    items.forEach((it, i) => {
        const hit = recall(keys[i]);
        if (hit) { out[i] = { label: hit, source: "cache", ms: 0 }; stats.cache++; }
        else todo.push(i);
    });
    // identical texts inside this call share one Groq question
    const firstOf = new Map();
    const unique = [];
    for (const i of todo) { if (!firstOf.has(keys[i])) { firstOf.set(keys[i], i); unique.push(i); } }

    const chunks = [];
    for (let k = 0; k < unique.length; k += BATCH) chunks.push(unique.slice(k, k + BATCH));
    await Promise.all(chunks.map(async (chunk) => {
        if (inflight >= MAX_INFLIGHT) { stats.busy += chunk.length; return; }       // too many at once: the model answers these
        inflight++;
        const request = labeler.labelBatch(chunk.map((i) => ({ id: i, text: items[i].text })), { fetchImpl, env });
        // a slow answer still arrives and is remembered (so the repost / the background labeller does not ask again)
        request.then((res) => { for (const i of chunk) { const l = res.labels && res.labels.get(i); if (l) remember(keys[i], l); } }).catch(() => {}).finally(() => { inflight--; });
        const res = await withTimeout(request, timeoutMs);
        if (res.timedOut) { stats.timeouts += chunk.length; return; }
        if (res.failed || !res.labels) return;
        for (const i of chunk) {
            const label = res.labels.get(i);
            if (label) { out[i] = { label, source: "groq", ms: Date.now() - started }; stats.groq++; }
        }
    }));
    // the duplicates take their twin's answer
    for (const i of todo) {
        const twin = firstOf.get(keys[i]);
        if (twin !== i && out[twin].label) out[i] = { ...out[twin], source: out[twin].source === "groq" ? "cache" : out[twin].source };
    }
    out.forEach((o) => { if (!o.label) stats.fallback++; });
    return out;
}

const reset = () => { cache.clear(); inflight = 0; Object.keys(stats).forEach((k) => { stats[k] = 0; }); };
module.exports = { answers, enabled, textKey, stats, reset, LIVE_TIMEOUT_MS };

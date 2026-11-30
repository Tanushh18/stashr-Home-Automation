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

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODELS = "openai/gpt-oss-120b,llama-3.3-70b-versatile,openai/gpt-oss-20b,llama-3.1-8b-instant";
const cooling = new Map();            // "key|model" -> time it may be tried again (after a 429)
let turn = 0;
const stats = { calls: 0, ok: 0, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0, lastError: "", lastModel: "", byModel: {} };

function keys(env = process.env) {
    const raw = [env.GROQ_API_KEY, ...[2, 3, 4, 5].map((n) => env[`GROQ_API_KEY_${n}`]), ...String(env.GROQ_API_KEYS || "").split(",")];
    return [...new Set(raw.map((k) => String(k || "").trim()).filter(Boolean))];
}
const models = (env = process.env) => String(env.DEAL_ML_GROQ_MODELS || DEFAULT_MODELS).split(",").map((m) => m.trim()).filter(Boolean);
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
        model, temperature: 0, max_tokens: 1800,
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
    if (!ks.length || !posts.length) { if (!ks.length) out.errors.push("no_groq_key"); return out; }
    const start = turn++ % ks.length;
    const order = [...ks.slice(start), ...ks.slice(0, start)];
    for (const model of ms) {
        for (const key of order) {
            const slot = `${key.slice(-6)}|${model}`;
            if ((cooling.get(slot) || 0) > Date.now()) continue;
            stats.calls++;
            let res;
            try { res = await callGroq({ key, model, posts, fetchImpl, timeoutMs }); }
            catch (e) { stats.failed++; stats.lastError = `${model}: ${e.name || "network"}`; out.errors.push(stats.lastError); continue; }
            if (res.status === 429) {
                const wait = Math.min(300, Number(res.headers && res.headers.get && res.headers.get("retry-after")) || 60);
                cooling.set(slot, Date.now() + wait * 1000);
                stats.rateLimited++; stats.lastError = `${model}: rate limited`; out.errors.push("rate_limited");
                continue;
            }
            if (!res.ok) { stats.failed++; stats.lastError = `${model}: HTTP ${res.status}`; out.errors.push(`http_${res.status}`); if (res.status === 401 || res.status === 403) cooling.set(slot, Date.now() + 3600e3); continue; }
            let json;
            try { json = await res.json(); } catch { stats.failed++; continue; }
            let items;
            try { items = JSON.parse(json.choices[0].message.content).items; } catch { stats.failed++; stats.lastError = `${model}: bad JSON`; out.errors.push("bad_json"); continue; }
            if (!Array.isArray(items)) { stats.failed++; continue; }
            const u = json.usage || {};
            stats.ok++; stats.lastModel = model; stats.promptTokens += u.prompt_tokens || 0; stats.completionTokens += u.completion_tokens || 0;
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

module.exports = { labelBatch, sanitize, keys, models, configured, stats, SYSTEM, userPrompt };

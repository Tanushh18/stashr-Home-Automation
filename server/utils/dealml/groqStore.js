/*
 * Groq limits and usage for the Stashr page, kept in MongoDB so they survive restarts.
 *
 *   limits  exactly what Groq reported in its response headers / 429 text (labeler.parseHeaders / parseLimitError), with the
 *           time it said so. Nothing here is assumed or copied from a pricing page: a number appears once Groq has sent it.
 *   usage   this server's own count per day, key and model: requests, answers, rate-limit hits, tokens (from Groq's `usage`).
 *
 * record(evt) is the labeler's sink; overview() is what GET /deal-ml/groq returns.
 */
const labeler = require("./labeler");
const { DealMlGroqLimit, DealMlGroqUsage } = require("../../models/dealMl");

const day = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const KEEP_DAYS = 40;

async function record(evt) {
    const id = labeler.keyId(evt.key);
    const date = day(evt.at);
    const inc = { requests: 1, ok: 0, limited: 0, failed: 0, promptTokens: 0, completionTokens: 0 };
    if (evt.status === 200) inc.ok = 1; else if (evt.status === 429) inc.limited = 1; else inc.failed = 1;
    if (evt.usage) { inc.promptTokens = evt.usage.prompt || 0; inc.completionTokens = evt.usage.completion || 0; }
    await DealMlGroqUsage.updateOne({ _id: `${date}|${id}|${evt.model}` }, { $inc: inc, $setOnInsert: { date, key: id, model: evt.model, expiresAt: new Date(evt.at + KEEP_DAYS * 86400e3) } }, { upsert: true });
    const set = {};
    if (evt.limits) { set.limits = evt.limits; set.at = new Date(evt.at); }
    if (evt.hit) { set.hit = { ...evt.hit, at: new Date(evt.at) }; if (evt.hit.org) set.org = evt.hit.org; }
    if (Object.keys(set).length) await DealMlGroqLimit.updateOne({ _id: `${id}|${evt.model}` }, { $set: { key: id, model: evt.model, ...set } }, { upsert: true });
}

const install = () => labeler.setSink(record);

/** Everything the Groq page shows, per configured key and model. `now` lets tests fix the clock. */
async function overview({ now = Date.now(), env = process.env } = {}) {
    const keyList = labeler.keyStatus(env), models = labeler.models(env);
    const from = day(now - 13 * 86400e3);
    const [limits, usage] = await Promise.all([DealMlGroqLimit.find().lean(), DealMlGroqUsage.find({ date: { $gte: from } }).lean()]);
    const L = new Map(limits.map((l) => [`${l.key}|${l.model}`, l]));
    const dates = Array.from({ length: 14 }, (_, i) => day(now - (13 - i) * 86400e3));
    const today = day(now);
    const totals = { requests: 0, ok: 0, limited: 0, failed: 0, promptTokens: 0, completionTokens: 0 };
    const out = keyList.map((k) => {
        const orgs = new Set();
        const rows = models.map((model) => {
            const l = L.get(`${k.id}|${model}`) || null;
            if (l && l.org) orgs.add(l.org);
            const mine = usage.filter((u) => u.key === k.id && u.model === model);
            const byDate = new Map(mine.map((u) => [u.date, u]));
            const t = byDate.get(today) || { requests: 0, ok: 0, limited: 0, failed: 0, promptTokens: 0, completionTokens: 0 };
            for (const f of Object.keys(totals)) totals[f] += t[f] || 0;
            const ago = l && l.at ? Math.max(0, (now - new Date(l.at).getTime()) / 1000) : null;
            const left = (reset) => (reset == null || ago == null ? null : Math.max(0, Math.round(reset - ago)));
            return {
                model,
                limits: l && l.limits ? { ...l.limits, reportedAt: l.at, secondsAgo: ago == null ? null : Math.round(ago), requestsResetIn: left(l.limits.resetRequestsSec), tokensResetIn: left(l.limits.resetTokensSec) } : null,
                lastHit: l && l.hit ? { ...l.hit, ago: Math.round((now - new Date(l.hit.at).getTime()) / 1000) } : null,
                today: { requests: t.requests || 0, ok: t.ok || 0, limited: t.limited || 0, failed: t.failed || 0, promptTokens: t.promptTokens || 0, completionTokens: t.completionTokens || 0 },
                days: dates.map((d) => { const u = byDate.get(d); return { date: d, requests: u ? u.requests : 0, tokens: u ? (u.promptTokens || 0) + (u.completionTokens || 0) : 0, limited: u ? u.limited : 0 }; })
            };
        });
        return { ...k, org: [...orgs][0] || "", models: rows };
    });
    // keys of the same Groq organisation share its limits: group the ones whose organisation we have seen in a 429
    const byOrg = {};
    for (const k of out) if (k.org) (byOrg[k.org] = byOrg[k.org] || []).push(k.id);
    return { now: new Date(now).toISOString(), keys: out, models, totals, orgs: Object.entries(byOrg).map(([org, ids]) => ({ org, keys: ids })) };
}

module.exports = { record, install, overview, day };

/**
 * Deal-post model API (utils/dealml/*): reads Telegram deal posts and returns the product title, price and MRP.
 *
 * For Deal Radar (no Stashr sign-in; it can only parse text, nothing else is reachable from here). The connection is open until an
 * admin saves Deal Radar's ADMIN_TOKEN on the page; from then on every call must send it as X-Admin-Token (Deal Radar does by itself):
 *   POST /deal-ml/parse   { text, rules?, channel?, postId?, mode? } or { items: [ ... up to 25 ] }
 *                         -> { modelVersion, results: [{ isDeal, title, price, mrp, confidence: { title, price, mrp, deal } }] }
 *                         `rules` is what Deal Radar's own parser found: it is stored with the model's answer so the page can
 *                         show, once Groq has checked the post, who was right.
 *   GET  /deal-ml/ping    model version
 *
 * For the Stashr page (signed-in owner):
 *   GET  /deal-ml/overview   everything the live page shows (crawl, labels, training runs, live comparison, examples)
 *   POST /deal-ml/control    { action: "pause"|"resume", what: "crawl"|"label"|"train" } | { action: "train" } | { action: "tick" }
 *                            | { action: "settings", labelPerDay?, channels?, since? }
 */
const crypto = require("crypto");
const express = require("express");
const authenticate = require("../middlewares/authenticate");
const { isAdminEmail } = require("../utils/registryDefaults");
const rateLimit = require("../middlewares/rateLimit");
const baseline = require("../utils/dealml/baseline");
const T = require("../utils/dealml/text");
const store = require("../utils/dealml/store");
const runner = require("../utils/dealml/runner");
const labeler = require("../utils/dealml/labeler");
const { evaluate } = require("../utils/dealml/evaluate");
const groqStore = require("../utils/dealml/groqStore");
const liveGroq = require("../utils/dealml/liveGroq");
const { DealMlPost, DealMlRun, DealMlLive, DealMlEvent } = require("../models/dealMl");

const router = express.Router();
const parseLimiter = rateLimit({ windowMs: 60 * 1000, max: 1200, message: "Too many parse requests." });
const MAX_ITEMS = 25;

/*
 * The optional gate. Saving Deal Radar's admin token on the page turns it on; only a keyed hash of it is kept (never the token),
 * and it is compared in constant time. No token saved = the connection is open.
 */
const gateHash = (token) => crypto.createHmac("sha256", String(process.env.SECRET_KEY || "stashr-deal-ml")).update(String(token)).digest("hex");
let gateCache = { at: 0, hash: "" };
async function currentGate() {
    if (Date.now() - gateCache.at < 5000) return gateCache.hash;
    const st = await store.getState();
    gateCache = { at: Date.now(), hash: (st.gate && st.gate.hash) || "" };
    return gateCache.hash;
}
async function dealRadarGate(req, res, next) {
    try {
        const want = await currentGate();
        if (!want) return next();
        const a = Buffer.from(gateHash(req.headers["x-admin-token"] || "")), b = Buffer.from(want);
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) return next();
        return res.status(401).json({ error: "Deal Radar's admin token is required." });
    } catch (e) {
        return res.status(500).json({ error: "Could not check the token." });
    }
}

// The page, its controls (they spend Groq quota) and the Groq numbers are for the owner/admin only, like Server URLs and ShineOne.
const adminOnly = [authenticate, (req, res, next) => (isAdminEmail(req.rootUser && req.rootUser.email) ? next() : res.status(403).json({ error: "Not allowed." }))];

const round = (n, d = 3) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const numOrNull = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

router.get("/deal-ml/ping", dealRadarGate, async (req, res) => {
    const model = await store.getModel();
    res.set("Cache-Control", "no-store");
    return res.json({ ok: true, modelVersion: model.meta.version || 0, source: model.meta.source || "" });
});

router.post("/deal-ml/parse", parseLimiter, dealRadarGate, async (req, res) => {
    try {
        const body = req.body || {};
        const items = Array.isArray(body.items) ? body.items : [body];
        if (!items.length || items.length > MAX_ITEMS) return res.status(400).json({ error: `Send 1 to ${MAX_ITEMS} posts.` });
        const model = await store.getModel();
        const texts = items.map((it) => String((it && it.text) || "").slice(0, 4000));
        const modes = items.map((it) => String((it && it.mode) || body.mode || "").slice(0, 20));

        // 1) the in-house model answers every post at once
        const answers = texts.map((text) => {
            if (text.trim().length < 10) return null;
            const p = model.predict(text);
            return { isDeal: p.isDeal, title: p.title, price: p.price, mrp: p.mrp, confidence: { title: round(p.confidence.title), price: round(p.confidence.price), mrp: round(p.confidence.mrp), deal: round(p.confidence.deal) } };
        });

        // 2) mode "groq": Groq answers the same posts (its answer is the one Deal Radar publishes); the model's answer stays the fallback
        const askGroq = texts.map((t, i) => (answers[i] && modes[i] === "groq" ? i : -1)).filter((i) => i >= 0);
        const groq = new Map();
        if (askGroq.length) {
            const got = await liveGroq.answers(askGroq.map((i) => ({ text: texts[i] })));
            askGroq.forEach((i, k) => groq.set(i, got[k]));
        }

        const results = [], logs = [];
        items.forEach((it, i) => {
            const m = answers[i];
            if (!m) { results.push({ isDeal: false, title: "", price: null, mrp: null, confidence: { title: 0, price: 0, mrp: 0, deal: 0 }, source: "model" }); return; }
            const g = groq.get(i);
            const label = g && g.label;
            const out = label
                ? { isDeal: label.isDeal, title: label.title, price: label.price, mrp: label.mrp, confidence: { title: 1, price: 1, mrp: 1, deal: 1 }, source: g.source }
                : { ...m, source: "model" };
            results.push(out);
            if (it.rules && typeof it.rules === "object" && it.log !== false) {
                const applied = Array.isArray(it.applied) ? it.applied.filter((x) => ["title", "price", "mrp"].includes(x)) : [];
                logs.push({
                    channel: String(it.channel || "").slice(0, 80), postId: numOrNull(it.postId) || undefined, text: texts[i].slice(0, 1500), mode: modes[i], applied,
                    rules: { title: String(it.rules.title || "").slice(0, 300), price: numOrNull(it.rules.price), mrp: numOrNull(it.rules.mrp) },
                    model: { isDeal: m.isDeal, title: m.title, price: m.price, mrp: m.mrp, conf: m.confidence },
                    source: out.source, ms: g ? g.ms : 0,
                    // Groq's answer doubles as the training label: nothing more to ask for this post
                    ...(label ? { verified: true, groq: { ...label, model: "live", at: new Date() } } : {})
                });
            }
        });
        if (logs.length) void DealMlLive.insertMany(logs, { ordered: false }).catch(() => {});
        res.set("Cache-Control", "no-store");
        return res.json({ modelVersion: model.meta.version || 0, results });
    } catch (e) {
        return res.status(500).json({ error: "Could not parse." });
    }
});

// ------------------------------------------------------------------ the page

const iso = (s) => (s ? new Date(s * 1000).toISOString() : null);
let cache = { at: 0, body: null };

async function overview() {
    const [st, model] = await Promise.all([store.getState(), store.getModel()]);
    const since = store.sinceSeconds(st.settings);
    const day = st.labelDay && st.labelDay.date === new Date().toISOString().slice(0, 10) ? st.labelDay.count : 0;

    const hourAgo = new Date(Date.now() - 3600e3), dayAgoSec = Date.now() / 1000 - 86400;
    const [labeled, deals, untrusted, pending, kept, runs, liveTotal, liveVerified, liveRows, events, labelsHour, newPosts24h] = await Promise.all([
        DealMlPost.countDocuments({ state: "labeled" }),
        DealMlPost.countDocuments({ state: "labeled", "label.isDeal": true }),
        DealMlPost.countDocuments({ state: "untrusted" }),
        DealMlPost.countDocuments({ state: "new" }),
        DealMlPost.estimatedDocumentCount(),
        DealMlRun.find().sort({ at: -1 }).limit(60).lean(),
        DealMlLive.estimatedDocumentCount(),
        DealMlLive.countDocuments({ verified: true, groq: { $exists: true } }),
        DealMlLive.find().sort({ at: -1 }).limit(40).lean(),
        DealMlEvent.find().sort({ at: -1 }).limit(40).lean(),
        DealMlPost.countDocuments({ state: "labeled", "label.at": { $gte: hourAgo } }),
        DealMlPost.countDocuments({ ts: { $gt: dayAgoSec } })
    ]);

    // live comparison: on the posts Groq has checked, who got title / price right
    const checked = await DealMlLive.find({ verified: true, "groq.isDeal": true }).sort({ at: -1 }).limit(1500).select("rules model groq source").lean();
    const cmp = { n: checked.length, titleRules: 0, titleModel: 0, priceRules: 0, priceModel: 0, mrpRules: 0, mrpModel: 0 };
    for (const r of checked) {
        const g = r.groq;
        if (T.titleKey(r.rules.title) === T.titleKey(g.title)) cmp.titleRules++;
        if (T.titleKey(r.model.title) === T.titleKey(g.title)) cmp.titleModel++;
        if ((r.rules.price ?? null) === (g.price ?? null)) cmp.priceRules++;
        if ((r.model.price ?? null) === (g.price ?? null)) cmp.priceModel++;
        if ((r.rules.mrp ?? null) === (g.mrp ?? null)) cmp.mrpRules++;
        if ((r.model.mrp ?? null) === (g.mrp ?? null)) cmp.mrpModel++;
    }

    // what Groq changed on the deals it answered live (source groq/cache): Deal Radar's rules vs Groq's corrected answer
    const corrected = { n: 0, any: 0, title: 0, price: 0, mrp: 0 };
    for (const r of checked) {
        if (r.source !== "groq" && r.source !== "cache") continue;
        corrected.n++;
        const t = T.titleKey(r.rules.title) !== T.titleKey(r.groq.title), pr = (r.rules.price ?? null) !== (r.groq.price ?? null), mr = (r.rules.mrp ?? null) !== (r.groq.mrp ?? null);
        if (t) corrected.title++; if (pr) corrected.price++; if (mr) corrected.mrp++; if (t || pr || mr) corrected.any++;
    }
    const sinceDay = new Date(Date.now() - 86400e3);
    const bySource = Object.fromEntries((await DealMlLive.aggregate([{ $match: { at: { $gte: sinceDay }, source: { $in: ["groq", "cache", "model"] } } }, { $group: { _id: "$source", n: { $sum: 1 }, ms: { $avg: "$ms" } } }])).map((x) => [x._id, { n: x.n, avgMs: Math.round(x.ms || 0) }]));

    // before / after examples from the hold-out: the naive reader, the model and Groq's answer for the same post
    const sample = await DealMlPost.find({ state: "labeled", test: true, "label.isDeal": true }).sort({ "label.at": -1 }).limit(60).select("text label channel postId ts").lean();
    const examples = sample.slice(0, 40).map((p) => {
        const b = baseline.predict(p.text), m = model.predict(p.text);
        return { channel: p.channel, postId: p.postId, ts: p.ts, text: p.text.slice(0, 400), groq: { title: p.label.title, price: p.label.price, mrp: p.label.mrp }, baseline: { title: b.title, price: b.price, mrp: b.mrp }, model: { title: m.title, price: m.price, mrp: m.mrp, conf: round(m.confidence.title) } };
    });
    const gain = examples.filter((e) => T.titleKey(e.model.title) === T.titleKey(e.groq.title) && T.titleKey(e.baseline.title) !== T.titleKey(e.groq.title)).length;

    const channels = Object.entries(st.channels || {}).map(([name, c]) => {
        const span = Math.max(1, (c.newestTs || Date.now() / 1000) - since);
        const covered = c.newestTs && c.oldestTs ? Math.min(1, (c.newestTs - c.oldestTs) / span) : 0;
        return { name, preview: c.preview || "", crawled: c.crawled || 0, kept: c.kept || 0, oldest: iso(c.oldestTs), newest: iso(c.newestTs), done: Boolean(c.backfillDone), progress: c.backfillDone ? 1 : round(covered), lastAt: c.lastAt || null };
    });

    return {
        now: new Date().toISOString(),
        runtime: runner.runtime(),
        settings: st.settings, paused: st.paused || {}, since: iso(since),
        model: { version: model.meta.version || 0, trainedAt: model.meta.trainedAt || null, examples: model.meta.examples || 0, source: model.meta.source || "", lastTrainAt: st.lastTrainAt || null },
        crawl: { channels, kept, templates: store.counts().templates, cap: { perTemplate: store.MAX_PER_TEMPLATE, total: store.MAX_POSTS } },
        labels: { labeled, deals, notDeals: labeled - deals, untrusted, pending, today: day, budget: Number(st.settings.labelPerDay) || 2000, groq: labeler.stats },
        runs: runs.reverse().map((r) => ({ at: r.at, trigger: r.trigger, version: r.modelVersion, accepted: r.accepted !== false, durationMs: r.durationMs, labels: r.labels, metrics: r.metrics, note: r.note })),
        live: { total: liveTotal, verified: liveVerified, compare: cmp, corrected, bySource, groqPath: { ...liveGroq.stats, timeoutMs: liveGroq.LIVE_TIMEOUT_MS }, rows: liveRows.map((r) => ({ at: r.at, channel: r.channel, text: r.text.slice(0, 220), rules: r.rules, model: r.model, applied: r.applied, mode: r.mode, source: r.source || "", ms: r.ms || 0, groq: r.groq || null })) },
        examples: { items: examples, modelBeatsBaseline: gain },
        gate: { on: Boolean(st.gate && st.gate.hash), setAt: (st.gate && st.gate.setAt) || null },
        events: events.map((e) => ({ at: e.at, type: e.type, text: e.text })),
        train: { labelsSince: Math.max(0, labeled + liveVerified - (st.labelsAtTrain || 0)), threshold: runner.MIN_NEW_LABELS, minGapMs: runner.TRAIN_GAP_MS },
        rate: { labelsLastHour: labelsHour, newPosts24h }
    };
}

router.get("/deal-ml/overview", adminOnly, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        if (Date.now() - cache.at < 2500 && cache.body) return res.json(cache.body);
        cache = { at: Date.now(), body: await overview() };
        return res.json(cache.body);
    } catch (e) {
        return res.status(500).json({ error: "Could not read the deal model status." });
    }
});

// Groq limits and usage: the numbers Groq itself reported, plus this server's own per-day count (utils/dealml/groqStore.js)
router.get("/deal-ml/groq", adminOnly, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        return res.json({ ...(await groqStore.overview()), configured: labeler.configured(), refreshing });
    } catch (e) {
        return res.status(500).json({ error: "Could not read the Groq limits." });
    }
});

let refreshing = false;
// Groq has no limits endpoint: the numbers arrive with answers. This asks every key/model one 1-token question to read them now.
router.post("/deal-ml/groq/refresh", adminOnly, rateLimit({ windowMs: 60 * 1000, max: 3, message: "Refresh at most 3 times a minute." }), async (req, res) => {
    if (!labeler.configured()) return res.status(400).json({ error: "No Groq key is configured." });
    if (refreshing) return res.json({ ok: true, running: true });
    refreshing = true;
    labeler.probe().catch(() => {}).finally(() => { refreshing = false; });
    return res.json({ ok: true, running: true });
});

router.post("/deal-ml/control", adminOnly, rateLimit({ windowMs: 60 * 1000, max: 30, message: "Too many requests." }), async (req, res) => {
    try {
        const b = req.body || {};
        const st = await store.getState();
        if (b.action === "pause" || b.action === "resume") {
            if (!["crawl", "label", "train"].includes(b.what)) return res.status(400).json({ error: "Unknown part." });
            await store.patchState({ [`paused.${b.what}`]: b.action === "pause" });
            const names = { crawl: "Crawling Telegram", label: "Groq labelling", train: "Training" };
            void runner.logEvent("info", `${names[b.what]} turned ${b.action === "pause" ? "OFF" : "ON"}`, { what: b.what });
        } else if (b.action === "settings") {
            const next = { ...st.settings };
            if (b.labelPerDay !== undefined) next.labelPerDay = Math.max(0, Math.min(20000, Math.floor(Number(b.labelPerDay) || 0)));
            if (Array.isArray(b.channels)) next.channels = b.channels.map((c) => String(c).trim().replace(/^@|^https?:\/\/t\.me\/(s\/)?/i, "")).filter((c) => /^[A-Za-z0-9_]{4,64}$/.test(c)).slice(0, 10);
            if (b.since !== undefined) { if (Number.isNaN(Date.parse(b.since))) return res.status(400).json({ error: "Bad date." }); next.since = String(b.since).slice(0, 10); }
            await store.patchState({ settings: next });
        } else if (b.action === "gate") {
            const token = typeof b.token === "string" ? b.token.trim() : "";
            if (token.length < 4 || token.length > 200) return res.status(400).json({ error: "Enter Deal Radar's admin token." });
            await store.patchState({ gate: { hash: gateHash(token), setAt: new Date() } });
            gateCache = { at: 0, hash: "" };
            void runner.logEvent("info", "Deal Radar connection: admin token saved, the connection now needs it", {});
        } else if (b.action === "gate-clear") {
            await store.patchState({ gate: null });
            gateCache = { at: 0, hash: "" };
            void runner.logEvent("info", "Deal Radar connection: admin token removed, the connection is open", {});
        } else if (b.action === "train") {
            void runner.trainOnce({ trigger: "manual" }).catch(() => {});
        } else if (b.action === "tick") {
            void runner.tick().catch(() => {});
        } else {
            return res.status(400).json({ error: "Unknown action." });
        }
        cache = { at: 0, body: null };
        return res.json({ ok: true });
    } catch (e) {
        return res.status(500).json({ error: "Could not apply that." });
    }
});

module.exports = router;

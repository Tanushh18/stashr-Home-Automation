/*
 * The deal-post model's daily routine, running inside the Stashr server (one instance at a time, guarded by a lease):
 *
 *   crawl   read this year's posts of each public channel from its Telegram web preview (newest first, resumable)
 *   label   ask Groq for the right answer on a batch of posts (live Deal Radar posts first, then the most informative
 *           crawled ones: layouts the model has seen least, answers it is least sure of), within a daily budget
 *   train   when enough new labels arrived (or a day passed), continue training on all labels, score the model and the
 *           naive baseline on the fixed hold-out and write a run to the log the Stashr page shows
 *
 * Everything is paused/resumed from the page (state.paused.crawl|label|train). DEAL_ML=off disables the whole thing.
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const { DealMlPost, DealMlRun, DealMlLive } = require("../../models/dealMl");
const SchedulerLease = require("../../models/SchedulerLease");
const T = require("./text");
const crawl = require("./telegramCrawl");
const labeler = require("./labeler");
const store = require("./store");
const { trainAsync, isTest } = require("./trainer");
const { DealModel } = require("./model");

const LEASE_ID = "deal-ml";
const LEASE_MS = 5 * 60 * 1000;
const INSTANCE = crypto.randomUUID();
const PAGES_PER_TICK = Number(process.env.DEAL_ML_PAGES_PER_TICK) || 20;
const BATCH = Number(process.env.DEAL_ML_BATCH) || 8;
const LABEL_GAP_MS = Number(process.env.DEAL_ML_LABEL_GAP_MS) || 6000;
const MIN_NEW_LABELS = Number(process.env.DEAL_ML_MIN_NEW_LABELS) || 150;
const DAY = 86400e3;

const live = { running: false, step: "", startedAt: 0, lastTickAt: 0, lastError: "", nextLabelAt: 0, crawlPage: null, training: null };
let timer = null;

const today = () => new Date().toISOString().slice(0, 10);

// ------------------------------------------------------------------ crawl

/**
 * Crawl one channel for up to `pages` pages: first anything newer than we have, then further back until the start of the year.
 * Returns { crawled, kept, status }.
 */
async function crawlChannel(channel, { pages = PAGES_PER_TICK, fetchImpl, pauseMs = 900, now = () => Date.now() / 1000 } = {}) {
    const st = await store.getState();
    const since = store.sinceSeconds(st.settings);
    const ch = { oldestId: 0, newestId: 0, backfillDone: false, preview: "", crawled: 0, kept: 0, oldestTs: 0, newestTs: 0, ...(st.channels || {})[channel] };
    const result = { crawled: 0, kept: 0, status: "ok" };
    const take = async (posts) => {
        for (const p of posts) {
            if (!p.ts || p.ts < since) continue;
            result.crawled++; ch.crawled++;
            if (await store.keepPost(channel, p, now())) { result.kept++; ch.kept++; }
            if (!ch.newestId || p.id > ch.newestId) { ch.newestId = p.id; ch.newestTs = p.ts; }
            if (!ch.oldestId || p.id < ch.oldestId) { ch.oldestId = p.id; ch.oldestTs = p.ts; }
        }
    };
    const pause = () => new Promise((r) => setTimeout(r, pauseMs));
    let budget = pages;

    // 1) newest page(s): everything above the newest post we already have (the first look just reads one page)
    const prevNewest = ch.newestId;
    let before = 0;
    for (let i = 0; i < 6 && budget > 0; i++) {
        const page = await crawl.fetchPage(channel, before, { fetchImpl });
        budget--; live.crawlPage = { channel, before, status: page.status };
        if (page.status === "no_preview") { ch.preview = "no_preview"; result.status = "no_preview"; break; }
        if (page.status !== "ok") { result.status = page.status; break; }
        ch.preview = "ok";
        await take(page.posts);
        if (!prevNewest || page.oldestId <= prevNewest) break;      // caught up
        before = page.oldestId;
        await pause();
    }

    // 2) backwards from the oldest post we have, until the start of the year
    let cursor = ch.oldestId;
    while (result.status === "ok" && !ch.backfillDone && budget > 0 && cursor > 1) {
        await pause();
        const page = await crawl.fetchPage(channel, cursor, { fetchImpl });
        budget--; live.crawlPage = { channel, before: cursor, status: page.status };
        if (page.status !== "ok") { result.status = page.status === "empty" ? "ok" : page.status; if (page.status === "empty") ch.backfillDone = true; break; }
        await take(page.posts);
        const reachedYear = page.posts.length > 0 && page.posts.every((p) => p.ts && p.ts < since);
        if (reachedYear || page.oldestId >= cursor || page.oldestId <= 1) { ch.backfillDone = true; break; }
        cursor = page.oldestId;
        if (ch.oldestId === 0 || cursor < ch.oldestId) ch.oldestId = cursor;
    }
    ch.lastAt = new Date();
    await store.patchState({ [`channels.${channel}`]: ch });
    return result;
}

// ------------------------------------------------------------------ label

/** Candidates for the next Groq batch: unlabeled crawled posts, the more informative first. */
async function pickCandidates(limit, model) {
    const pool = await DealMlPost.find({ state: "new", tries: { $lt: 3 } }).sort({ rnd: 1 }).limit(Math.max(60, limit * 12)).lean();
    if (!pool.length) return [];
    const labeledByTpl = new Map();
    const tpls = [...new Set(pool.map((p) => p.tpl))];
    for (const r of await DealMlPost.aggregate([{ $match: { tpl: { $in: tpls }, state: "labeled" } }, { $group: { _id: "$tpl", n: { $sum: 1 } } }])) labeledByTpl.set(r._id, r.n);
    const scored = pool.map((p) => {
        const pred = model.predict(p.text);
        const sure = Math.min(pred.confidence.title || 0, pred.isDeal ? pred.confidence.price || 0 : 1);
        const rarity = 1 / (1 + (labeledByTpl.get(p.tpl) || 0));
        return { p, score: 0.55 * (1 - sure) + 0.45 * rarity + Math.random() * 0.05 };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((x) => x.p);
}

/**
 * One Groq request: label up to BATCH posts. Live posts sent by Deal Radar come first (they measure how the model does in
 * real use), then crawled posts. Returns { labeled, untrusted, errors }.
 */
async function labelOnce({ fetchImpl } = {}) {
    const out = { labeled: 0, untrusted: 0, errors: [], live: 0 };
    if (!labeler.configured()) { out.errors.push("no_groq_key"); return out; }
    const st = await store.getState();
    const perDay = Number(st.settings.labelPerDay) || 2000;
    const day = st.labelDay && st.labelDay.date === today() ? st.labelDay.count : 0;
    if (day >= perDay) { out.errors.push("daily_budget_used"); return out; }
    const room = Math.min(BATCH, perDay - day);

    const liveRows = await DealMlLive.find({ verified: false }).sort({ at: -1 }).limit(room).lean();
    const batch = liveRows.map((r) => ({ id: `live:${r._id}`, text: r.text, kind: "live", ref: r }));
    if (batch.length < room) {
        const model = await store.getModel();
        for (const p of await pickCandidates(room - batch.length, model)) batch.push({ id: `post:${p._id}`, text: p.text, kind: "post", ref: p });
    }
    if (!batch.length) { out.errors.push("nothing_to_label"); return out; }

    const res = await labeler.labelBatch(batch.map((b) => ({ id: b.id, text: b.text })), { fetchImpl });
    out.errors.push(...res.errors);
    if (!res.labels.size) { for (const b of batch) if (b.kind === "post") await DealMlPost.updateOne({ _id: b.ref._id }, { $inc: { tries: 1 } }); return out; }
    const now = new Date();
    for (const b of batch) {
        if (!res.labels.has(b.id)) { if (b.kind === "post") await DealMlPost.updateOne({ _id: b.ref._id }, { $inc: { tries: 1 } }); continue; }
        const label = res.labels.get(b.id);
        if (b.kind === "live") {
            await DealMlLive.updateOne({ _id: b.ref._id }, { $set: { verified: true, ...(label ? { groq: { ...label, model: res.model, at: now } } : {}) } });
            out.live++;
        } else if (label) {
            await DealMlPost.updateOne({ _id: b.ref._id }, { $set: { state: "labeled", label: { ...label, model: res.model, at: now } } });
        } else {
            await DealMlPost.updateOne({ _id: b.ref._id }, { $set: { state: "untrusted" } });
        }
        if (label) out.labeled++; else out.untrusted++;
    }
    await store.patchState({ labelDay: { date: today(), count: day + batch.length } });
    return out;
}

// ------------------------------------------------------------------ train

async function labeledItems() {
    const items = [];
    for await (const p of DealMlPost.find({ state: "labeled", "label.isDeal": { $in: [true, false] } }).select("channel postId text label").lean().cursor()) {
        items.push({ key: `${p.channel}:${p.postId}`, text: p.text, label: { isDeal: p.label.isDeal, title: p.label.title || "", price: p.label.price ?? null, mrp: p.label.mrp ?? null }, weight: 1, src: "crawl" });
    }
    for await (const r of DealMlLive.find({ verified: true, groq: { $exists: true } }).select("text groq").lean().cursor()) {
        items.push({ key: `live:${r._id}`, text: r.text, label: { isDeal: r.groq.isDeal, title: r.groq.title || "", price: r.groq.price ?? null, mrp: r.groq.mrp ?? null }, weight: 1, src: "live" });
    }
    return items;
}

const MAX_DROP = 0.02;                // a new model that scores this much worse on the hold-out is not deployed
const MIN_TEST = 40;                   // ... judged only when the hold-out is big enough to mean something

/** Deploy the trained model unless it scores clearly worse than the one it came from on the same hold-out posts. */
function shouldKeep(previous, metrics, testSize) {
    if (!previous || testSize < MIN_TEST) return true;
    return metrics.all >= previous.all - MAX_DROP;
}

/** Continue training on every label. Returns the run (also saved), or null when there is nothing to learn from yet. */
async function trainOnce({ trigger = "manual", epochs = 4 } = {}) {
    const items = await labeledItems();
    if (items.length < 20) return null;
    const started = Date.now();
    live.training = { epoch: 0, epochs, labels: items.length };
    const current = await store.getModel();
    // train a COPY: the live model keeps answering Deal Radar unchanged until the new one has proved itself
    const work = DealModel.fromJSON(JSON.parse(JSON.stringify(current.toJSON({ state: true }))));
    const r = await trainAsync(items, { model: work, epochs, onProgress: (p) => { live.training = { ...live.training, epoch: p.epoch }; } });
    const keep = shouldKeep(r.previous, r.metrics, r.test);
    if (keep) await store.saveModel(r.model);
    const mix = `${items.filter((i) => i.src === "live").length} live posts, ${items.filter((i) => i.src === "crawl").length} crawled posts`;
    const run = await DealMlRun.create({
        durationMs: Date.now() - started, trigger, modelVersion: keep ? r.model.meta.version : (current.meta.version || 0), accepted: keep,
        labels: { total: items.length, train: r.train, test: r.test },
        metrics: { model: r.metrics, baseline: r.baseline, previous: r.previous },
        note: keep ? mix : `Not deployed: it scored ${(r.metrics.all * 100).toFixed(1)}% on the hold-out, the current model ${(r.previous.all * 100).toFixed(1)}%. ${mix}`
    });
    await store.patchState({ lastTrainAt: new Date(), labelsAtTrain: items.length });
    live.training = null;
    return run;
}

/** Train when enough new labels arrived since the last run, or a day has passed with at least a few. */
async function maybeTrain() {
    const st = await store.getState();
    if (st.paused && st.paused.train) return null;
    const labeled = await DealMlPost.countDocuments({ state: "labeled" }) + await DealMlLive.countDocuments({ verified: true, groq: { $exists: true } });
    const fresh = labeled - (st.labelsAtTrain || 0);
    const age = st.lastTrainAt ? Date.now() - new Date(st.lastTrainAt).getTime() : Infinity;
    if (labeled < 20) return null;
    if (fresh >= MIN_NEW_LABELS || (fresh >= 10 && age > DAY) || (!st.lastTrainAt && labeled >= 20)) return trainOnce({ trigger: !st.lastTrainAt ? "first" : fresh >= MIN_NEW_LABELS ? "new labels" : "daily" });
    return null;
}

// ------------------------------------------------------------------ the tick

async function acquireLease() {
    if (mongoose.connection.readyState !== 1) return false;
    const now = new Date();
    try {
        const lease = await SchedulerLease.findOneAndUpdate(
            { _id: LEASE_ID, $or: [{ leaseUntil: { $lte: now } }, { owner: INSTANCE }] },
            { $set: { owner: INSTANCE, leaseUntil: new Date(now.getTime() + LEASE_MS), updatedAt: now } },
            { returnDocument: "after", upsert: true }
        );
        return lease && lease.owner === INSTANCE;
    } catch { return false; }
}

async function tick({ fetchImpl } = {}) {
    if (live.running) return { skipped: "running" };
    if (String(process.env.DEAL_ML).toLowerCase() === "off") return { skipped: "off" };
    if (!(await require("../mainServer").shouldRunScheduler())) return { skipped: "not the main server" };
    if (!(await acquireLease())) return { skipped: "lease" };
    live.running = true; live.startedAt = Date.now(); live.lastError = "";
    const summary = {};
    try {
        const st = await store.getState();
        const paused = st.paused || {};
        if (!paused.crawl) {
            live.step = "crawl";
            for (const channel of st.settings.channels || []) {
                const c = (st.channels || {})[channel];
                if (c && c.preview === "no_preview") continue;
                summary[`crawl:${channel}`] = await crawlChannel(channel, { fetchImpl });
            }
        }
        if (!paused.label && Date.now() >= live.nextLabelAt) {
            live.step = "label";
            const r = await labelOnce({ fetchImpl });
            summary.label = r;
            live.nextLabelAt = Date.now() + (r.errors.some((e) => /rate_limited|daily_budget|no_groq/.test(e)) ? 60000 : LABEL_GAP_MS);
        }
        live.step = "train";
        summary.train = await maybeTrain().then((r) => (r ? { version: r.modelVersion } : null));
    } catch (e) {
        live.lastError = String(e && e.message || e).slice(0, 200);
    } finally {
        live.running = false; live.step = ""; live.lastTickAt = Date.now();
    }
    return summary;
}

function start() {
    if (timer || String(process.env.DEAL_ML).toLowerCase() === "off") return null;
    const seconds = Math.max(5, Number(process.env.DEAL_ML_TICK_SECONDS) || 20);
    setTimeout(() => { tick().catch(() => {}); }, 120 * 1000).unref?.();
    timer = setInterval(() => { tick().catch(() => {}); }, seconds * 1000);
    timer.unref?.();
    console.log(`deal-ml          : every ${seconds}s (crawl, Groq labels, training)`);
    return timer;
}

const runtime = () => ({ ...live, groq: { configured: labeler.configured(), models: labeler.models(), keys: labeler.keys().length, ...labeler.stats } });

module.exports = { start, tick, crawlChannel, labelOnce, trainOnce, maybeTrain, pickCandidates, runtime, isTest, shouldKeep };

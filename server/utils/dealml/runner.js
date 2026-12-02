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
const { DealMlPost, DealMlRun, DealMlLive, DealMlEvent } = require("../../models/dealMl");
const SchedulerLease = require("../../models/SchedulerLease");
const T = require("./text");
const crawl = require("./telegramCrawl");
const labeler = require("./labeler");
const store = require("./store");
const { trainAsync, isTest, shuffle } = require("./trainer");
const { DealModel } = require("./model");
require("./groqStore").install();          // every Groq answer feeds the page's limits and usage

const LEASE_ID = "deal-ml";
const LEASE_MS = 5 * 60 * 1000;
const INSTANCE = crypto.randomUUID();
const PAGES_PER_TICK = Number(process.env.DEAL_ML_PAGES_PER_TICK) || 20;
const BATCH = Number(process.env.DEAL_ML_BATCH) || 8;
const LABEL_GAP_MS = Number(process.env.DEAL_ML_LABEL_GAP_MS) || 6000;
const MIN_NEW_LABELS = Number(process.env.DEAL_ML_MIN_NEW_LABELS) || 40;        // retrain after this many new labels ...
const TRAIN_GAP_MS = Number(process.env.DEAL_ML_TRAIN_GAP_MS) || 5 * 60 * 1000;  // ... but not more often than this
const MAX_TRAIN_ITEMS = Number(process.env.DEAL_ML_MAX_TRAIN) || 30000;
const MAX_PARALLEL = 4;                // one Groq request per key at a time, up to this many
const LABEL_ROUNDS_PER_TICK = 6;
const FRESH_SECONDS = 3 * 86400;       // posts this young are labelled first: they are what Deal Radar is parsing now
const DAY = 86400e3;

const live = { running: false, step: "", startedAt: 0, lastTickAt: 0, lastError: "", nextLabelAt: 0, crawlPage: null, training: null };
let timer = null;

const today = () => new Date().toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One line in the page's activity feed. Never throws. */
function logEvent(type, text, data) {
    return DealMlEvent.create({ type, text, data }).catch(() => {});
}
let lastLimitEvent = 0;

// ------------------------------------------------------------------ crawl

/**
 * Crawl one channel for up to `pages` pages: first anything newer than we have, then further back until the start of the year.
 * Returns { crawled, kept, status }.
 */
async function crawlChannel(channel, { pages = PAGES_PER_TICK, fetchImpl, pauseMs = 900, now = () => Date.now() / 1000 } = {}) {
    const st = await store.getState();
    const since = store.sinceSeconds(st.settings);
    const ch = { oldestId: 0, newestId: 0, backfillDone: false, preview: "", crawled: 0, kept: 0, oldestTs: 0, newestTs: 0, ...(st.channels || {})[channel] };
    const result = { crawled: 0, kept: 0, fresh: 0, status: "ok" };
    const prevNewest = ch.newestId;
    const take = async (posts) => {
        for (const p of posts) {
            if (!p.ts || p.ts < since) continue;
            result.crawled++; ch.crawled++;
            if (prevNewest && p.id > prevNewest) result.fresh++;
            if (await store.keepPost(channel, p, now())) { result.kept++; ch.kept++; }
            if (!ch.newestId || p.id > ch.newestId) { ch.newestId = p.id; ch.newestTs = p.ts; }
            if (!ch.oldestId || p.id < ch.oldestId) { ch.oldestId = p.id; ch.oldestTs = p.ts; }
        }
    };
    const pause = () => new Promise((r) => setTimeout(r, pauseMs));
    let budget = pages;

    // 1) newest page(s): everything above the newest post we already have (the first look just reads one page)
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
    if (result.fresh) await logEvent("crawl", `${result.fresh} new post${result.fresh > 1 ? "s" : ""} from @${channel}`, { channel, fresh: result.fresh, kept: result.kept });
    if (result.status === "no_preview") await logEvent("info", `@${channel} has no web preview: it cannot be read this way`, { channel });
    return result;
}

// ------------------------------------------------------------------ label

/** Candidates for the next Groq batch: unlabeled crawled posts, the more informative first. */
async function pickCandidates(limit, model) {
    const nowSec = Date.now() / 1000;
    const fresh = await DealMlPost.find({ state: "new", tries: { $lt: 3 }, ts: { $gt: nowSec - FRESH_SECONDS } }).sort({ ts: -1 }).limit(Math.max(40, limit * 6)).lean();
    const random = await DealMlPost.find({ state: "new", tries: { $lt: 3 } }).sort({ rnd: 1 }).limit(Math.max(60, limit * 8)).lean();
    const seen = new Set();
    const pool = [...fresh, ...random].filter((p) => { const k = String(p._id); if (seen.has(k)) return false; seen.add(k); return true; });
    if (!pool.length) return [];
    const labeledByTpl = new Map();
    const tpls = [...new Set(pool.map((p) => p.tpl))];
    for (const r of await DealMlPost.aggregate([{ $match: { tpl: { $in: tpls }, state: "labeled" } }, { $group: { _id: "$tpl", n: { $sum: 1 } } }])) labeledByTpl.set(r._id, r.n);
    const scored = pool.map((p) => {
        const pred = model.predict(p.text);
        const sure = Math.min(pred.confidence.title || 0, pred.isDeal ? pred.confidence.price || 0 : 1);
        const rarity = 1 / (1 + (labeledByTpl.get(p.tpl) || 0));
        const young = nowSec - (p.ts || 0) < FRESH_SECONDS ? 0.35 : 0;      // new deals first
        return { p, score: 0.55 * (1 - sure) + 0.45 * rarity + young + Math.random() * 0.05 };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((x) => x.p);
}

const concurrency = () => Math.min(MAX_PARALLEL, Math.max(1, labeler.keys().length));

/**
 * One round of labelling: one Groq request per key at the same time (up to MAX_PARALLEL), BATCH posts each, so more keys
 * means proportionally faster. Live posts sent by Deal Radar come first (they measure how the model does in real use), then
 * crawled posts, the newest first. Returns { labeled, untrusted, errors, live, requests }.
 */
async function labelOnce({ fetchImpl, parallel = concurrency() } = {}) {
    const out = { labeled: 0, untrusted: 0, errors: [], live: 0, requests: 0, model: "" };
    if (!labeler.configured()) { out.errors.push("no_groq_key"); return out; }
    const st = await store.getState();
    if (st.paused && st.paused.label) { out.errors.push("paused"); return out; }     // the page's Groq labelling switch is off: no Groq call at all
    const perDay = Number(st.settings.labelPerDay) || 2000;
    const day = st.labelDay && st.labelDay.date === today() ? st.labelDay.count : 0;
    if (day >= perDay) { out.errors.push("daily_budget_used"); return out; }
    const room = Math.min(BATCH * parallel, perDay - day);

    const liveRows = await DealMlLive.find({ verified: false }).sort({ at: -1 }).limit(room).lean();
    const items = liveRows.map((r) => ({ id: `live:${r._id}`, text: r.text, kind: "live", ref: r }));
    if (items.length < room) {
        const model = await store.getModel();
        for (const p of await pickCandidates(room - items.length, model)) items.push({ id: `post:${p._id}`, text: p.text, kind: "post", ref: p });
    }
    if (!items.length) { out.errors.push("nothing_to_label"); return out; }
    const batches = [];
    for (let i = 0; i < items.length; i += BATCH) batches.push(items.slice(i, i + BATCH));

    const results = await Promise.all(batches.map((batch) => labeler.labelBatch(batch.map((b) => ({ id: b.id, text: b.text })), { fetchImpl })));
    const now = new Date();
    let asked = 0;
    for (let k = 0; k < batches.length; k++) {
        const batch = batches[k], res = results[k];
        out.errors.push(...res.errors);
        if (!res.labels.size) { for (const b of batch) if (b.kind === "post") await DealMlPost.updateOne({ _id: b.ref._id }, { $inc: { tries: 1 } }); continue; }
        out.requests++; out.model = res.model || out.model; asked += batch.length;
        for (const b of batch) {
            if (!res.labels.has(b.id)) { if (b.kind === "post") await DealMlPost.updateOne({ _id: b.ref._id }, { $inc: { tries: 1 } }); continue; }
            const label = res.labels.get(b.id);
            if (b.kind === "live") {
                await DealMlLive.updateOne({ _id: b.ref._id }, { $set: { verified: true, ...(label ? { groq: { ...label, model: res.model, at: now } } : {}) } });
                out.live++;
            } else if (label) {
                await DealMlPost.updateOne({ _id: b.ref._id }, { $set: { state: "labeled", label: { ...label, model: res.model, at: now } }, $unset: { expiresAt: 1 } });
            } else {
                await DealMlPost.updateOne({ _id: b.ref._id }, { $set: { state: "untrusted" } });
            }
            if (label) out.labeled++; else out.untrusted++;
        }
    }
    if (asked) await store.patchState({ labelDay: { date: today(), count: day + asked } });
    if (out.labeled || out.untrusted) await logEvent("label", `Groq checked ${out.labeled + out.untrusted} post${out.labeled + out.untrusted > 1 ? "s" : ""}${out.live ? ` (${out.live} from Deal Radar)` : ""}${out.untrusted ? `, ${out.untrusted} answer${out.untrusted > 1 ? "s" : ""} rejected` : ""}`, { model: out.model, requests: out.requests });
    if (out.errors.includes("rate_limited") && Date.now() - lastLimitEvent > 5 * 60 * 1000) { lastLimitEvent = Date.now(); await logEvent("limit", "Groq is rate-limiting: waiting, other keys/models carry on. More keys make this faster.", { keys: labeler.keys().length }); }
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
    if (items.length <= MAX_TRAIN_ITEMS) return items;
    // a very large label set: keep the whole hold-out (so scores stay comparable) and a fixed-size random part of the rest
    const test = items.filter((i) => isTest(i.key));
    return [...test, ...shuffle(items.filter((i) => !isTest(i.key)), 5).slice(0, MAX_TRAIN_ITEMS)];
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
    const was = r.previous ? r.previous.all : null, now = r.metrics.all;
    const delta = was == null ? "" : ` (${now >= was ? "+" : ""}${((now - was) * 100).toFixed(1)} pts)`;
    await logEvent("train", keep ? `Trained v${r.model.meta.version} on ${items.length.toLocaleString()} labels: ${(now * 100).toFixed(1)}% of fields right${delta}` : `Training scored ${(now * 100).toFixed(1)}%, worse than the current model (${(was * 100).toFixed(1)}%): not deployed`, { trigger, accepted: keep, labels: items.length });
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
    if ((fresh >= MIN_NEW_LABELS && age >= TRAIN_GAP_MS) || (fresh >= 10 && age > DAY) || (!st.lastTrainAt && labeled >= 20)) return trainOnce({ trigger: !st.lastTrainAt ? "first" : fresh >= MIN_NEW_LABELS ? "new labels" : "daily" });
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
            const gap = Math.max(1500, Math.round(LABEL_GAP_MS / concurrency()));
            const rounds = [];
            for (let i = 0; i < LABEL_ROUNDS_PER_TICK; i++) {           // keep going while Groq answers: more keys, more rounds per minute
                const r = await labelOnce({ fetchImpl });
                rounds.push(r);
                const stop = r.errors.some((e) => /paused|daily_budget|no_groq|nothing_to_label/.test(e)) || (r.requests === 0);
                if (stop) { live.nextLabelAt = Date.now() + (r.errors.some((e) => /nothing_to_label/.test(e)) ? 60000 : r.errors.some((e) => /rate_limited/.test(e)) ? 60000 : 300000); break; }
                live.nextLabelAt = Date.now() + gap;
                await sleep(gap);
            }
            summary.label = { rounds: rounds.length, labeled: rounds.reduce((n, r) => n + r.labeled, 0) };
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

const runtime = () => ({ ...live, groq: { configured: labeler.configured(), models: labeler.models(), keys: labeler.keys().length, keyList: labeler.keyStatus(), parallel: concurrency(), ...labeler.stats } });

module.exports = { MIN_NEW_LABELS, TRAIN_GAP_MS, start, tick, logEvent, crawlChannel, labelOnce, trainOnce, maybeTrain, pickCandidates, runtime, isTest, shouldKeep };

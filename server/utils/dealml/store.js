/*
 * Database side of the deal-post model: the live model (kept in memory, saved after each training), the singleton state
 * (crawl cursors, pauses, settings) and the crawled-post pool. The seed model in ml/dealparse/ is the starting point when
 * nothing has been trained yet, so the API answers from day one.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { DealModel } = require("./model");
const T = require("./text");
const { isTest } = require("./trainer");
const { DealMlPost, DealMlModel, DealMlState } = require("../../models/dealMl");

const SEED_FILE = path.join(__dirname, "..", "..", "ml", "dealparse", "seed-model.json.gz");
const MAX_PER_TEMPLATE = Number(process.env.DEAL_ML_PER_TEMPLATE) || 25;
const MAX_POSTS = Number(process.env.DEAL_ML_MAX_POSTS) || 60000;
const FRESH_SECONDS = 3 * 86400;                      // the last days are always kept (they are what Deal Radar is parsing now)

let model = null;                                     // the live DealModel
let tpl = null;                                       // template -> posts kept
let kept = 0;

function readSeed() {
    try { return DealModel.fromJSON(JSON.parse(zlib.gunzipSync(fs.readFileSync(SEED_FILE)).toString("utf8"))); }
    catch { return new DealModel(); }
}

/** The live model: from the database when one was trained, else the seed. Cached. */
async function getModel() {
    if (model) return model;
    try {
        const doc = await DealMlModel.findById("main").lean();
        if (doc && doc.data) { model = DealModel.fromJSON(JSON.parse(zlib.gunzipSync(Buffer.from(doc.data.buffer || doc.data)).toString("utf8"))); return model; }
    } catch { /* fall back to the seed */ }
    model = readSeed();
    return model;
}

async function saveModel(m) {
    model = m;
    const data = zlib.gzipSync(Buffer.from(JSON.stringify(m.toJSON({ state: true }))), { level: 6 });
    await DealMlModel.updateOne({ _id: "main" }, { $set: { version: m.meta.version, data, updatedAt: new Date() } }, { upsert: true });
}
const setModel = (m) => { model = m; };

const DEFAULTS = { paused: {}, settings: { channels: ["diyadeals"], labelPerDay: 2000 } };

async function getState() {
    let s = await DealMlState.findById("main").lean();
    if (!s) { await DealMlState.updateOne({ _id: "main" }, { $setOnInsert: { channels: {}, ...DEFAULTS } }, { upsert: true }); s = await DealMlState.findById("main").lean(); }
    s.settings = { ...DEFAULTS.settings, ...(s.settings || {}) };
    return s;
}
async function patchState(set) { await DealMlState.updateOne({ _id: "main" }, { $set: { ...set, updatedAt: new Date() } }, { upsert: true }); }

/** Start of the year the model learns from (DEAL_ML_SINCE=2026-01-01 by default: "this year's posts"). */
function sinceSeconds(settings = {}) {
    const raw = process.env.DEAL_ML_SINCE || settings.since || `${new Date().getUTCFullYear()}-01-01`;
    const t = Date.parse(raw);
    return Number.isFinite(t) ? t / 1000 : Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000;
}

async function loadCounters() {
    if (tpl) return;
    tpl = new Map();
    try {
        for (const r of await DealMlPost.aggregate([{ $group: { _id: "$tpl", n: { $sum: 1 } } }])) { tpl.set(r._id, r.n); kept += r.n; }
    } catch { /* counters start empty */ }
}

/**
 * Keep a crawled post in the pool unless its layout already has plenty (variety matters more than volume) or the pool is full.
 * Returns true when it was stored.
 */
/** When an unlabelled post goes: DEAL_POST_TTL_DAYS (default 7) after it was posted, never sooner than a day from now. */
function postExpiry(ts, now = Date.now() / 1000) {
    const days = Math.max(1, Number(process.env.DEAL_POST_TTL_DAYS) || 7);
    return new Date(Math.max(((Number(ts) || now) + days * 86400) * 1000, (now + 86400) * 1000));
}

async function keepPost(channel, post, now = Date.now() / 1000) {
    await loadCounters();
    const t = T.templateOf(post.text);
    const fresh = now - (post.ts || 0) < FRESH_SECONDS;
    if (!fresh && ((tpl.get(t) || 0) >= MAX_PER_TEMPLATE || kept >= MAX_POSTS)) return false;
    try {
        await DealMlPost.updateOne({ channel, postId: post.id }, {
            $setOnInsert: { channel, postId: post.id, ts: post.ts, text: post.text.slice(0, 4000), photo: post.photo, tpl: t, rnd: Math.random(), state: "new", test: isTest(`${channel}:${post.id}`), expiresAt: postExpiry(post.ts, now) }
        }, { upsert: true }).then((r) => { if (r.upsertedCount) { tpl.set(t, (tpl.get(t) || 0) + 1); kept++; } return r; });
        return true;
    } catch { return false; }
}

const counts = () => ({ templates: tpl ? tpl.size : 0, kept });
const reset = () => { model = null; tpl = null; kept = 0; };

module.exports = { postExpiry, getModel, saveModel, setModel, getState, patchState, sinceSeconds, keepPost, counts, reset, MAX_PER_TEMPLATE, MAX_POSTS };

/*
 * The training data: everything the system keeps about movement and the devices at home, as newline-separated JSON, so a detailed model can be trained after a week
 * or a month. See docs/PLACE_LEARNING_RESEARCH.md.
 *
 *   samples  every position and the Wi-Fi networks heard (hashed), 120 days            (models/placeSample.js)
 *   lan      which devices were up on the home Wi-Fi over time (hashed), 120 days       (models/lanSnapshot.js)
 *   train    every fix with what Stashr decided, the decisions with their evidence, the
 *            ETA trips, the feedback and the labels people gave, 365 days               (models/homeTrainLog.js)
 *   events   the Home timeline (arrivals, leaves, devices joining), 60 days             (models/homeEvent.js)
 *   places   the learned places and how well they score                                (models/learnedPlace.js)
 *   devices  which id is which phone / tablet / TV (so every row can be tied to a person)  (models/homeDevice.js)
 *
 * Two ways out:
 *   - the owner gets all of their own account, as it is (their own data);
 *   - the pooled export, for an administrator, holds ONLY accounts that switched on "Help improve Stashr" (off by default), and is DE-IDENTIFIED: the account id is a salted
 *     hash, coordinates become metres east and north of the account's home (never latitude and longitude), place names are reduced to a generic kind, device and person
 *     names, free text, addresses and Wi-Fi hardware ids are dropped. Time stays, because a model needs it.
 * Rows are streamed, so a month of data does not have to fit in memory.
 */
const crypto = require("node:crypto");
const PlaceSample = require("../models/placeSample");
const LanSnapshot = require("../models/lanSnapshot");
const HomeTrainLog = require("../models/homeTrainLog");
const HomeEvent = require("../models/homeEvent");
const LearnedPlace = require("../models/learnedPlace");
const HomeSettings = require("../models/homeSettings");
const HomeDevice = require("../models/homeDevice");

const TYPES = ["samples", "lan", "train", "events", "places", "devices"];
const MAX_ROWS = 250000;                                   // per type and account
const GENERIC = new Set(["home", "office", "school", "gym", "market", "relative", "friend"]);
const R = 6371000;

const rad = (x) => (x * Math.PI) / 180;
const round = (v, n = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : null);
const ms = (d) => (d instanceof Date ? d.getTime() : Number(d));

/** Metres east and north of a reference point (a small-area approximation, fine for a city). */
const offsetOf = (ref, p) => ({ x: round(rad(p.lon - ref.lon) * R * Math.cos(rad(ref.lat)), 0), y: round(rad(p.lat - ref.lat) * R, 0) });

const saltOf = () => process.env.TRAINING_SALT || process.env.SECRET_KEY || "stashr";
const anonId = (owner) => crypto.createHmac("sha256", saltOf()).update("training|" + String(owner)).digest("hex").slice(0, 12);

/** The point a de-identified account's coordinates are measured from: its home spot, else its Home place, else its busiest place, else its first sample. */
async function referenceOf(owner) {
    const s = await HomeSettings.findOne({ owner }).select("homeSpot").lean();
    if (s && s.homeSpot && Number.isFinite(s.homeSpot.lat) && Number.isFinite(s.homeSpot.lon)) return { lat: s.homeSpot.lat, lon: s.homeSpot.lon };
    const doc = await LearnedPlace.findOne({ owner }).select("places").lean();
    const places = (doc && doc.places) || [];
    const home = places.find((p) => p.name && p.name.toLowerCase() === "home") || [...places].sort((a, b) => b.visits - a.visits)[0];
    if (home) return { lat: home.lat, lon: home.lon };
    const first = await PlaceSample.findOne({ owner }).sort({ at: 1 }).select("lat lon").lean();
    return first ? { lat: first.lat, lon: first.lon } : null;
}

const range = (since, until, field = "at") => {
    const q = {};
    if (Number.isFinite(since)) q.$gte = new Date(since);
    if (Number.isFinite(until)) q.$lt = new Date(until);
    return Object.keys(q).length ? { [field]: q } : {};
};

/** What is kept for one account, and over what time. */
async function stats(owner) {
    const span = async (Model, extra = {}) => {
        const [n, a, b] = await Promise.all([Model.countDocuments({ owner, ...extra }), Model.findOne({ owner, ...extra }).sort({ at: 1 }).select("at").lean(), Model.findOne({ owner, ...extra }).sort({ at: -1 }).select("at").lean()]);
        return { rows: n, from: a ? ms(a.at) : null, to: b ? ms(b.at) : null };
    };
    const [samples, lan, train, events, doc, settings] = await Promise.all([span(PlaceSample), span(LanSnapshot), span(HomeTrainLog), span(HomeEvent), LearnedPlace.findOne({ owner }).select("places trainedAt").lean(), HomeSettings.findOne({ owner }).select("placeLearning").lean()]);
    return { samples, lan, train, events, places: { rows: doc ? (doc.places || []).length : 0, trainedAt: doc && doc.trainedAt ? ms(doc.trainedAt) : null }, sharing: Boolean(settings && settings.placeLearning && settings.placeLearning.shareForTraining), keptDays: { samples: 120, lan: 120, train: 365, events: 60 } };
}

/* ───────── rows ───────── */

// De-identified train rows keep only numbers, booleans and a few short words about the state; coordinates become offsets.
const KEEP_WORDS = new Set(["kind", "state", "act", "src", "label", "about", "mode", "verdict", "bucket"]);
function anonData(data, ref) {
    const out = {};
    for (const [k, v] of Object.entries(data || {})) {
        if (k === "lat" || k === "lon" || k.endsWith("Lat") || k.endsWith("Lon")) continue;              // replaced below
        if (typeof v === "number" || typeof v === "boolean") out[k] = v;
        else if (typeof v === "string" && KEEP_WORDS.has(k) && v.length <= 24) out[k] = v;
        else if (Array.isArray(v) && v.every((x) => typeof x === "number")) out[k] = v;
    }
    if (ref && Number.isFinite(data && data.lat) && Number.isFinite(data.lon)) Object.assign(out, offsetOf(ref, { lat: data.lat, lon: data.lon }));
    if (ref && Number.isFinite(data && data.prevLat) && Number.isFinite(data.prevLon)) { const o = offsetOf(ref, { lat: data.prevLat, lon: data.prevLon }); out.prevX = o.x; out.prevY = o.y; }
    return out;
}

async function* rowsOf(owner, { since, until, types, anon, ref }) {
    const who = anon ? { account: anonId(owner) } : {};
    const want = (t) => !types || types.includes(t);
    const cap = (cursor) => cursor.limit(MAX_ROWS).lean().cursor();

    if (want("samples")) {
        for await (const r of cap(PlaceSample.find({ owner, ...range(since, until) }).sort({ at: 1 }))) {
            const pos = anon ? (ref ? offsetOf(ref, r) : {}) : { lat: round(r.lat, 6), lon: round(r.lon, 6) };
            yield { t: "sample", ...who, at: ms(r.at), phone: anon ? anonId(String(r.phone)) : String(r.phone), ...pos, acc: r.acc, speed: r.speed, act: r.act, same: r.same, conn: r.conn, wifi: (r.wifi || []).map((w) => [w.b, w.r]) };
        }
    }
    if (want("lan")) {
        for await (const r of cap(LanSnapshot.find({ owner, ...range(since, until) }).sort({ at: 1 }))) yield { t: "lan", ...who, at: ms(r.at), hub: anon ? anonId(String(r.hub)) : String(r.hub), up: r.up, n: r.n };
    }
    if (want("train")) {
        for await (const r of cap(HomeTrainLog.find({ owner, ...range(since, until) }).sort({ at: 1 }))) {
            yield { t: "train", ...who, at: ms(r.at), phone: r.phone ? (anon ? anonId(String(r.phone)) : String(r.phone)) : null, kind: r.kind, ...(anon ? anonData(r.data, ref) : (r.data || {})) };
        }
    }
    if (want("events")) {
        for await (const r of cap(HomeEvent.find({ owner, ...range(since, until) }).sort({ at: 1 }))) {
            yield anon ? { t: "event", ...who, at: ms(r.at), kind: r.kind } : { t: "event", at: ms(r.at), kind: r.kind, text: r.text, person: r.person || "", device: r.deviceName || "" };
        }
    }
    if (want("devices")) {
        for (const d of await HomeDevice.find({ owner }).select("kind name person status.version status.model status.agent createdAt lastSeen syncPaused").lean()) {
            const st = d.status || {};
            yield anon ? { t: "device", ...who, id: anonId(String(d._id)), kind: d.kind, agent: st.agent || "", version: st.version || "" }
                : { t: "device", id: String(d._id), kind: d.kind, name: d.name, person: d.person || "", agent: st.agent || "", version: st.version || "", model: st.model || "", createdAt: ms(d.createdAt), lastSeen: d.lastSeen ? ms(d.lastSeen) : null, syncPaused: Boolean(d.syncPaused) };
        }
    }
    if (want("places")) {
        const doc = await LearnedPlace.findOne({ owner }).lean();
        for (const p of (doc && doc.places) || []) {
            const acc = ((doc.accuracy && doc.accuracy.places) || []).find((x) => x.id === p.id) || {};
            const base = { t: "place", ...who, id: anon ? anonId(p.id) : p.id, radiusM: p.radiusM, visits: p.visits, days: p.days, avgMin: p.avgMin, hours: p.hours, networks: (p.fingerprint || []).map((w) => [w.b, w.f, w.r, w.sd]), accMedian: p.accMedian, precision: acc.precision ?? null, recall: acc.recall ?? null, medianErrMin: acc.medianErrMin ?? null };
            yield anon ? { ...base, ...(ref && Number.isFinite(p.lat) ? offsetOf(ref, p) : {}), kind: GENERIC.has(String(p.name || "").toLowerCase()) ? String(p.name).toLowerCase() : (p.name ? "named" : "unnamed") }
                : { ...base, name: p.name || "", lat: p.lat, lon: p.lon };
        }
    }
}

/**
 * Streams the export of the given accounts as NDJSON into `res` (an Express response). First line: a `meta` row describing it.
 * `owners` = [ids]; `anon` = de-identify. Returns the number of data rows written.
 */
async function stream(res, owners, { since, until, types, anon = false, label = "" } = {}) {
    const wanted = (types && types.length ? types.filter((t) => TYPES.includes(t)) : TYPES);
    let n = 0;
    // A month of data is streamed, so wait when the connection cannot keep up (and stop if the other side went away) instead of piling it up in memory.
    let closed = false;
    res.once("close", () => { closed = true; });
    const write = async (o) => {
        if (closed) return;
        if (!res.write(JSON.stringify(o) + "\n")) await new Promise((resolve) => { const done = () => { res.off("drain", done); res.off("close", done); resolve(); }; res.once("drain", done); res.once("close", done); });
    };
    await write({ t: "meta", schema: 1, exportedAt: Date.now(), label, anonymised: anon, accounts: owners.length, types: wanted, since: Number.isFinite(since) ? since : null, until: Number.isFinite(until) ? until : null,
        units: anon ? { x: "metres east of the account's home", y: "metres north of the account's home", at: "ms since 1970 UTC" } : { at: "ms since 1970 UTC" },
        notes: ["wifi / conn / up entries are ids hashed per household (not comparable across accounts), with the signal in dBm", "weekday and hour are not stored: derive them from `at` in the household's own time zone (default Asia/Kolkata)"] });
    for (const owner of owners) {
        const ref = anon ? await referenceOf(owner) : null;
        for await (const row of rowsOf(owner, { since, until, types: wanted, anon, ref })) { if (closed) return n; await write(row); n++; }
    }
    return n;
}

/** The accounts that opted in to sharing (off unless the owner switched it on). */
const optedIn = async () => (await HomeSettings.find({ "placeLearning.shareForTraining": true }).select("owner").lean()).map((s) => s.owner);

module.exports = { TYPES, stats, stream, optedIn, anonId, offsetOf, referenceOf, MAX_ROWS };

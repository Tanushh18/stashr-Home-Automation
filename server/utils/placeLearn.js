/*
 * Learns the places a family keeps going to, and says when someone arrives or leaves. The database side of utils/placeModel.js
 * (see docs/PLACE_LEARNING_PLAN.md).
 *
 *   observe(...)  runs on every report a phone sends anyway: keeps a sample, recognises the place, moves the arrive/leave state machine, says the events
 *   train(owner)  nightly (and the first time enough samples exist): stays -> places -> fingerprints, scored by leaving one day out
 *   tickAll()     called every minute by the home sweep; only does anything at 03:00 local time, or for a first model
 *
 * Nothing here ever throws into the phone's own report: every entry point catches its errors.
 */
const PlaceSample = require("../models/placeSample");
const LearnedPlace = require("../models/learnedPlace");
const HomeSettings = require("../models/homeSettings");
const model = require("./placeModel");
const dest = require("./destModel");
const { hashId } = require("./roomModel");

const KEEP_MS = 120 * 24 * 3600 * 1000;
const MAX_TRAIN_SAMPLES = 60000;
const FIRST_MIN_SAMPLES = 150;
const ASK_AGAIN_MS = 3 * 24 * 3600 * 1000;
const NAMES = ["Home", "Office", "School", "Gym", "Market", "Relative", "Friend"];     // the buttons on Telegram, by index

const clean = (name) => String(name || "").replace(/<[^>]*>/g, " ").replace(/[\u0000-\u001f<>&"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 24);
const esc = (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* ───────── settings and the model, cached for a minute ───────── */

const cfgCache = new Map(), docCache = new Map();
const TTL = 60 * 1000;

async function cfgOf(owner, now = Date.now()) {
    const k = String(owner), hit = cfgCache.get(k);
    if (hit && now - hit.at < TTL) return hit.v;
    const s = await HomeSettings.findOne({ owner }).select("placeLearning timezone homeSpot places spots modelDriven").lean();
    const v = { enabled: !s || !s.placeLearning || s.placeLearning.enabled !== false, askNames: !s || !s.placeLearning || s.placeLearning.askNames !== false, tz: (s && s.timezone) || "Asia/Kolkata", driven: Boolean(s && s.modelDriven && s.modelDriven.on), homeSpot: s && s.homeSpot, places: (s && s.places) || [], spots: (s && s.spots) || [] };
    cfgCache.set(k, { at: now, v });
    if (cfgCache.size > 300) cfgCache.delete(cfgCache.keys().next().value);
    return v;
}

async function docOf(owner, now = Date.now()) {
    const k = String(owner), hit = docCache.get(k);
    if (hit && now - hit.at < TTL) return hit.v;
    const v = await LearnedPlace.findOne({ owner }).lean();
    docCache.set(k, { at: now, v });
    if (docCache.size > 300) docCache.delete(docCache.keys().next().value);
    return v;
}
const forget = (owner) => { cfgCache.delete(String(owner)); docCache.delete(String(owner)); };

/* ───────── what a report becomes ───────── */

const lastKept = new Map();         // phone -> { at, lat, lon, key }: the sample stored last, so the same spot is not stored over and over

/** The strongest 12 networks, ids hashed with a key of this household: [{ b, r }]. Names never arrive here and are never kept. */
function wifiOf(owner, scan) {
    const list = scan && Array.isArray(scan.wifi) ? scan.wifi : [];
    return list.filter((x) => x && typeof x.b === "string" && x.b && Number(x.r) <= -1 && Number(x.r) >= -127)
        .sort((a, b) => Number(b.r) - Number(a.r)).slice(0, 12).map((x) => ({ b: hashId(owner, x.b), r: Math.round(Number(x.r)) }));
}
const connOf = (owner, bssid) => (bssid && /^[0-9a-f:]{11,17}$/i.test(String(bssid)) ? hashId(owner, bssid) : "");

/** Stores one sample unless it adds nothing (same spot, same Wi-Fi, a few minutes). Returns whether it was stored. */
async function keep(owner, phone, s, now) {
    const key = String(phone), prev = lastKept.get(key);
    const fingerprint = s.wifi.slice(0, 5).map((w) => w.b).join(",");
    if (prev) {
        const age = now - prev.at, moved = model.dist(prev, s);
        const fast = model.isMoving(s);
        if (s.same && age < 6 * 60000) return false;
        if (fast && age < 2 * 60000) return false;
        if (!s.same && !fast && age < 4 * 60000 && moved < 15 && fingerprint === prev.key) return false;
    }
    lastKept.set(key, { at: now, lat: s.lat, lon: s.lon, key: fingerprint });
    if (lastKept.size > 500) lastKept.delete(lastKept.keys().next().value);
    await PlaceSample.create({ owner, phone, at: new Date(s.at), lat: s.lat, lon: s.lon, acc: s.acc, speed: Number.isFinite(s.speed) ? s.speed : null, act: s.act || "", same: Boolean(s.same), conn: s.conn, wifi: s.wifi, expireAt: new Date(now + KEEP_MS) });
    return true;
}

/**
 * Fixes the phone kept and sent together (its trail) or uploaded late: real positions that belong in the training data, with no Wi-Fi and no change to where the
 * phone is now. Points already kept (the same time, within 2 seconds) are skipped. Never throws. Returns how many were stored.
 */
async function keepPoints(owner, device, points, { now = Date.now() } = {}) {
    try {
        const cfg = await cfgOf(owner, now);
        if (!cfg.enabled) return 0;
        const pts = (points || []).filter((p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)) && Number.isFinite(Number(p.at)) && Number(p.at) <= now + 60000 && Number(p.at) > now - KEEP_MS);
        if (!pts.length) return 0;
        const lo = Math.min(...pts.map((p) => Number(p.at))) - 2000, hi = Math.max(...pts.map((p) => Number(p.at))) + 2000;
        const have = (await PlaceSample.find({ owner, phone: device._id, at: { $gte: new Date(lo), $lte: new Date(hi) } }).select("at").lean()).map((r) => new Date(r.at).getTime());
        const fresh = pts.filter((p) => !have.some((t) => Math.abs(t - Number(p.at)) <= 2000));
        if (!fresh.length) return 0;
        await PlaceSample.insertMany(fresh.map((p) => ({ owner, phone: device._id, at: new Date(Number(p.at)), lat: Number(p.lat), lon: Number(p.lon), acc: Math.max(0, Number(p.acc) || 0), speed: Number.isFinite(Number(p.speed)) ? Number(p.speed) : null, act: ["still", "walk", "bike", "drive"].includes(p.act) ? p.act : "", same: false, conn: "", wifi: [], expireAt: new Date(now + KEEP_MS) })), { ordered: false });
        return fresh.length;
    } catch (e) { return 0; }
}

/* ───────── on every report ───────── */

/**
 * `loc` = { lat, lon, acc, at, speed, act } (for a "still here" call: the last position), `scan` = { wifi: [{ b, r }] } as the app sends it for
 * room location, `bssid` = the connected network. Never throws.
 */
async function observe(owner, device, { loc, scan = null, bssid = "", same = false, geofence = false, now = Date.now() } = {}) {
    try {
        if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lon))) return null;
        const cfg = await cfgOf(owner, now);
        if (!cfg.enabled) return null;
        const obs = { at: Number(loc.at) || now, lat: Number(loc.lat), lon: Number(loc.lon), acc: Math.max(0, Number(loc.acc) || 0), speed: Number.isFinite(Number(loc.speed)) ? Number(loc.speed) : null, act: loc.act || "", same, conn: connOf(owner, bssid), wifi: wifiOf(owner, scan) };
        await keep(owner, device._id, obs, now);
        const doc = await docOf(owner, now);
        if (!doc || !doc.places || !doc.places.length) return null;
        const id = String(device._id);
        const st = (doc.phones && doc.phones[id]) || null;
        const rec = model.recognise(doc.places, obs, model.weekHour(obs.at, cfg.tz));
        if (st && st.cur) { const here = doc.places.find((p) => p.id === st.cur); if (here) rec.curDist = model.dist(here, obs); }
        const r = model.step(st, rec, { ...obs, geofence }, doc.places);
        if (JSON.stringify(r.state) !== JSON.stringify(st || model.FRESH_STATE())) {
            await LearnedPlace.updateOne({ owner }, { $set: { ["phones." + id]: r.state } });
            if (doc.phones) doc.phones[id] = r.state; else doc.phones = { [id]: r.state };
        }
        for (const ev of r.events) await announce(owner, device, ev, doc, cfg).catch(() => {});
        return { rec, events: r.events };
    } catch (e) { return null; }
}

/* ───────── saying it ───────── */

const clockOf = (ms, tz) => { try { return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz }); } catch (e) { return ""; } };
const lengthOf = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`);

function isHomePlace(place, cfg) {
    if (place.name && place.name.toLowerCase() === "home") return true;
    const h = cfg.homeSpot;
    return Boolean(h && Number.isFinite(h.lat) && Number.isFinite(h.lon) && model.dist(place, h) <= (Number(h.radius) || 200) + 100);
}

async function announce(owner, device, ev, doc, cfg) {
    const place = doc.places.find((p) => p.id === ev.placeId);
    if (!place) return;
    const automation = require("./homeAutomation");
    const { record } = require("./homeEvents");
    const who = device.person || device.name;
    const key = `pl:${owner}:${device._id}:${ev.kind}:${place.id}:${Math.floor(ev.at / (30 * 60000))}`;
    if (!(await automation.claim(key))) return;
    const base = { owner, device: device._id, deviceName: device.name, person: who, at: new Date(ev.at) };
    const home = isHomePlace(place, cfg);
    if (place.name) require("./modelActions").onPlaceEvent(owner, { person: who, place: place.name, kind: ev.kind, at: ev.at }).catch(() => {});      // reminders waiting for this place
    if (place.name) require("./jarvisRules").onPlace(owner, { person: who, place: place.name, event: ev.kind === "arrive" ? "arrive" : "leave", at: ev.at }).catch(() => {});   // Jarvis's own rules
    require("./modelUse").bump(owner, ev.kind === "arrive" ? "place_arrive" : "place_leave");          // the place model recognised this (counted: utils/modelUse.js)
    if (ev.kind === "arrive") {
        if (!place.name) {
            // A regular place with no name yet: say so once, with buttons. The tap names it for good.
            const last = (doc.asked && doc.asked[place.id]) || 0;
            if (cfg.askNames && Date.now() - last > ASK_AGAIN_MS) {
                const when = clockOf(ev.at, cfg.tz);
                const text = `📍 <b>${esc(who)}</b> is at a place you keep going to (${place.visits} visits${place.avgMin ? `, usually about ${lengthOf(place.avgMin)}` : ""}) · ${when}.\nWhat is it called?`;
                const sent = await require("./telegramBot").askPlaceName(await userOf(owner), { placeId: place.id, text });
                if (sent) await LearnedPlace.updateOne({ owner }, { $set: { ["asked." + place.id]: Date.now() } });
            }
            await record({ ...base, kind: "place_state", text: `${who} arrived at a regular place that has no name yet (${place.visits} visits)` });
            return;
        }
        const pct = Math.round((ev.conf || 0) * 100);
        await record({ ...base, kind: home ? "learned_home" : "learned_arrived", text: `📍 ${who} reached ${place.name} · ${clockOf(ev.at, cfg.tz)}${pct ? ` · ${pct}% sure` : ""}` });
    } else if (ev.kind === "leave") {
        if (!place.name || ev.stayMin < 5) return;
        await record({ ...base, kind: home ? "learned_home" : "learned_left", text: `🚪 ${who} left ${place.name} · ${clockOf(ev.at, cfg.tz)} · stayed ${lengthOf(Math.max(0, ev.stayMin))}` });
    }
}

async function userOf(owner) {
    const User = require("../models/schema");
    const skip = Object.fromEntries([...User.HISTORY_FIELDS, ...User.PHOTO_FIELDS, "passwords"].map((f) => [f, 0]));
    return User.findById(owner, skip);
}

/* ───────── names ───────── */

/** Names a place (a person typed it, tapped a button, or it matched a saved place). Returns the place, or null. */
async function setName(owner, placeId, name, source = "user") {
    const n = clean(name);
    if (!n || !/^[a-f0-9]{10}$/.test(String(placeId))) return null;
    const res = await LearnedPlace.updateOne({ owner, "places.id": placeId }, { $set: { "places.$.name": n, "places.$.source": source } });
    forget(owner);
    if (!res.matchedCount) return null;
    return ((await LearnedPlace.findOne({ owner }).lean()).places || []).find((p) => p.id === placeId) || null;
}

/** A tap on Telegram: an index into NAMES, or "x" for "not now" (not asked again for 30 days). */
async function nameFromTelegram(owner, placeId, pick) {
    if (pick === "x") { await LearnedPlace.updateOne({ owner }, { $set: { ["asked." + placeId]: Date.now() + 27 * 24 * 3600 * 1000 } }); forget(owner); return { skipped: true }; }
    const name = NAMES[Number(pick)];
    return name ? { place: await setName(owner, placeId, name, "user") } : null;
}

async function removePlace(owner, placeId) {
    const res = await LearnedPlace.updateOne({ owner }, { $pull: { places: { id: placeId } }, $unset: { ["asked." + placeId]: 1 } });
    forget(owner);
    return res.modifiedCount > 0;
}

/** Two places that are really one: the first is folded into the second (its name is kept only if the second has none). */
async function mergePlaces(owner, fromId, intoId) {
    const doc = await LearnedPlace.findOne({ owner });
    if (!doc || fromId === intoId) return false;
    const a = doc.places.find((p) => p.id === fromId), b = doc.places.find((p) => p.id === intoId);
    if (!a || !b) return false;
    const w = a.visits + b.visits;
    const merged = { ...b, name: b.name || a.name, visits: w, days: Math.max(a.days, b.days), lastVisitAt: Math.max(a.lastVisitAt || 0, b.lastVisitAt || 0), radiusM: Math.max(a.radiusM, b.radiusM, Math.round(model.dist(a, b)) + 60),
        lat: (a.lat * a.visits + b.lat * b.visits) / w, lon: (a.lon * a.visits + b.lon * b.visits) / w,
        fingerprint: [...b.fingerprint, ...a.fingerprint.filter((x) => !b.fingerprint.some((y) => y.b === x.b))].slice(0, 25) };
    doc.places = doc.places.filter((p) => p.id !== fromId).map((p) => (p.id === intoId ? merged : p));
    doc.markModified("places");
    await doc.save();
    forget(owner);
    return true;
}

/** Names a new place from what the owner already told Stashr: the home spot, or a saved Place / spot nearby. */
function autoName(place, cfg) {
    const h = cfg.homeSpot;
    if (h && Number.isFinite(h.lat) && Number.isFinite(h.lon) && model.dist(place, h) <= (Number(h.radius) || 200) + 100) return "Home";
    for (const x of [...(cfg.places || []), ...(cfg.spots || [])]) {
        if (x && x.name && Number.isFinite(x.lat) && Number.isFinite(x.lon) && model.dist(place, x) <= (Number(x.radius) || 100) + 100) return clean(x.name);
    }
    return "";
}

/* ───────── training ───────── */

const trainingJobs = new Map();

/** Trains the owner's model from the last 120 days of samples. Returns a short report, or null when there is nothing to learn from. */
async function train(owner, { now = Date.now(), force = false, notify = false } = {}) {
    const cfg = await cfgOf(owner, now);
    if (!cfg.enabled && !force) return null;
    // The newest samples if there are more than the limit (the oldest were dropped before: a month of the newest matters more than the first month).
    const rows = (await PlaceSample.find({ owner, at: { $gte: new Date(now - KEEP_MS) } }).sort({ at: -1 }).limit(MAX_TRAIN_SAMPLES).lean()).reverse();
    if (rows.length < 30) return null;
    trainingJobs.set(String(owner), { startedAt: Date.now(), step: "preparing", samples: rows.length, phones: new Set(rows.map((r) => String(r.phone))).size });
    const byPhone = new Map();
    for (const r of rows) {
        if (!byPhone.has(String(r.phone))) byPhone.set(String(r.phone), []);
        byPhone.get(String(r.phone)).push({ at: new Date(r.at).getTime(), lat: r.lat, lon: r.lon, acc: r.acc, speed: r.speed, act: r.act, same: r.same, conn: r.conn, wifi: r.wifi || [] });
    }
    const series = [...byPhone.values()];
    const old = await LearnedPlace.findOne({ owner }).lean();
    const say = notify ? (t) => require("./homeAutomation").sendTelegram(owner, t).catch(() => false) : async () => false;
    await say(`🧠 <b>Place model training started</b>\n${rows.length.toLocaleString("en-IN")} location points from ${series.length} phone${series.length === 1 ? "" : "s"}. Running on <code>${require("./leader").hostOf ? require("os").hostname() : "this server"}</code> in the background — I'll update you at the halfway mark and when it is done.`);
    await new Promise((res) => setImmediate(res));
    trainingJobs.set(String(owner), { ...trainingJobs.get(String(owner)), step: "fitting model" });
    const trained = model.train(series, { tz: cfg.tz, prior: old ? old.places : [] });
    for (const p of trained.places) if (!p.name) { const n = autoName(p, cfg); if (n) { p.name = n; p.source = "auto"; } }
    let halfSaid = false;
    trainingJobs.set(String(owner), { ...trainingJobs.get(String(owner)), step: "validating model" });
    const cv = await model.crossValidateAsync(series, { tz: cfg.tz, full: trained, holdOut: 14 }, async ({ done, total }) => {
        if (!halfSaid && total >= 4 && done >= total / 2) { halfSaid = true; await say(`⏳ Training <b>50%</b> — found ${trained.places.length} place${trained.places.length === 1 ? "" : "s"} so far, now testing it on the last ${total} days.`); }
    });
    // A new model replaces the old one only if it is not clearly worse on the same kind of test (the accuracy is judged on the recent days, so it is never flattered).
    const prev = old && old.accuracy && old.accuracy.overall;
    // Not enough arrivals in the test days to measure the new model (fewer than 10): it is not proven better, so the saved places stay.
    const thinTest = cv.overall.n < 10;
    const hadPlaces = Boolean(old && Array.isArray(old.places) && old.places.length);
    // A model that found MORE places than the saved one has learned something new: it is kept even when its test is thin, because the saved model can never grow otherwise
    // (its accuracy came from a different, smaller test). A model with fewer or the same places still has to prove itself.
    const learnedMore = hadPlaces && trained.places.length > old.places.length && (cv.overall.precision == null || cv.overall.precision >= 0.5);
    const worse = hadPlaces && !learnedMore && (thinTest || Boolean(prev && prev.n >= 10 && ((cv.overall.recall != null && prev.recall != null && cv.overall.recall < prev.recall - 0.1) || (cv.overall.precision != null && prev.precision != null && cv.overall.precision < prev.precision - 0.1))));
    // Which place follows which, per person (Ashbrook and Starner; Gambs et al.), and how often the most likely next place is right (leaving each visit out in turn).
    const markov = {}, hits = { n: 0, ok: 0 }, routineStays = [];
    for (const [phoneId, list] of byPhone) {
        const visits = [];
        for (const stay of model.staysFrom(list)) {
            let place = null, bd = Infinity;
            for (const p of trained.places) { const d = model.dist(p, stay); if (d <= p.radiusM + 80 && d < bd) { place = p; bd = d; } }
            if (place) routineStays.push({ phone: phoneId, place: place.id, from: stay.from, to: stay.to });          // for the routines: who is at which place, and when
            if (!place || (visits.length && visits[visits.length - 1].id === place.id)) continue;
            visits.push({ id: place.id, hour: model.weekHour(stay.to, cfg.tz) % 24 });
        }
        markov[phoneId] = dest.learn(visits);
        const a = dest.accuracy(visits, trained.places.map((p) => p.id));
        if (a.n) { hits.n += a.n; hits.ok += Math.round(a.top1 * a.n); }
    }
    const accuracy = { trainedAt: now, samples: rows.length, stays: trained.stays.length, overall: cv.overall, places: cv.places, nextPlace: { n: hits.n, top1: hits.n ? Math.round((hits.ok / hits.n) * 1000) / 1000 : null }, kept: worse ? "The new model could not be shown to be better (not enough test days or it scored lower), so the previous places were kept." : "" };
    // Every night: when each person usually arrives and leaves each place, and a name and address for the places that have none (Google, else OpenStreetMap).
    const routines = require("./placeRoutine").routinesFor(routineStays, cfg.tz);
    await require("./placeNames").fillNames(trained.places, { max: 12 }).catch(() => 0);
    const set = { accuracy, trainedAt: new Date(now) };
    if (!worse) { set.places = trained.places; set.markov = markov; set.routines = routines; }
    // What changed tonight, in words, for the morning report (utils/modelInsights.js). Nothing changed: nothing is sent.
    try {
        const phonesNow = await require("../models/homeDevice").find({ owner, kind: "phone" }).select("name person").lean();
        const people = Object.fromEntries(phonesNow.map((x) => [String(x._id), x.person || x.name]));
        const ins = require("./modelInsights").nightly({ before: old, after: { places: set.places || (old && old.places) || [], routines: set.routines || (old && old.routines) || {}, accuracy }, people, now });
        set.insights = { at: now, changed: ins.changed, text: ins.text, sentDay: "" };
    } catch (e) { console.log("[places] report failed:", e.message); }
    trainingJobs.set(String(owner), { ...trainingJobs.get(String(owner)), step: "saving model" });
    await LearnedPlace.updateOne({ owner }, { $set: set, $setOnInsert: { owner, phones: {}, asked: {} } }, { upsert: true });
    forget(owner);
    trainingJobs.delete(String(owner));
    const pct = (v) => (v == null ? "—" : Math.round(v * 100) + "%");
    await say(`✅ <b>Place model ready</b>\n${(worse ? old.places : trained.places).length} places · arrivals found ${pct(cv.overall.recall)} · correct ${pct(cv.overall.precision)}${worse ? "\nThe new one could not be shown to be better, so the previous places were kept." : ""}`);
    return { samples: rows.length, stays: trained.stays.length, places: (worse ? old.places : trained.places).length, overall: cv.overall, kept: Boolean(worse) };
}

async function trainingStatus(owner) {
    const [doc, samples] = await Promise.all([
        LearnedPlace.findOne({ owner }).select("trainedAt places accuracy").lean(),
        PlaceSample.countDocuments({ owner, at: { $gte: new Date(Date.now() - KEEP_MS) } })
    ]);
    const job = trainingJobs.get(String(owner));
    const active = Boolean(job && Date.now() - job.startedAt < 60 * 60 * 1000);
    if (job && !active) trainingJobs.delete(String(owner));
    return { running: active, step: active ? job.step : "idle", startedAt: active ? new Date(job.startedAt).toISOString() : null,
        samples: active ? job.samples : samples, phones: active ? job.phones : null,
        lastTrainedAt: doc && doc.trainedAt || null, places: doc && Array.isArray(doc.places) ? doc.places.length : 0,
        accuracy: doc && doc.accuracy && doc.accuracy.overall ? doc.accuracy.overall : null };
}

const lastTry = new Map();         // owner -> ms of the last first-model attempt

/** Every minute (from the home sweep): the nightly training at 03:00 local time, and a first model as soon as there is enough to learn from. */
/** At 8 am local time: what the model learned overnight and whether it is really being used. Once a day, and only when something changed. */
async function morningReport(now) {
    const automation = require("./homeAutomation"), modelUse = require("./modelUse");
    const owners = await HomeSettings.find({ "placeLearning.enabled": { $ne: false } }).select("owner timezone placeLearning").lean();
    for (const s of owners) {
        const tz = s.timezone || "Asia/Kolkata";
        require("./modelActions").lateCheck(s.owner, now).catch(() => {});                  // who is later than usual (notes it, or says it when the switch is on)
        const day = model.dayKey(now, tz), hour = Number(new Date(now).toLocaleString("en-GB", { timeZone: tz, hour: "2-digit", hour12: false })) % 24;
        if (hour !== 8 || (s.placeLearning && s.placeLearning.lastReportDay === day)) continue;
        const doc = await LearnedPlace.findOne({ owner: s.owner }).select("insights").lean();
        if (!doc || !doc.insights || !doc.insights.changed || !doc.insights.text || doc.insights.sentDay === day) continue;
        if (!(await automation.claim(`places:report:${s.owner}:${day}`).catch(() => false))) continue;
        await HomeSettings.updateOne({ owner: s.owner }, { $set: { "placeLearning.lastReportDay": day } });
        const used = modelUse.usageLines((await modelUse.summary(s.owner, 7, now)).totals, 7);
        const text = doc.insights.text + (used.used ? "\n\n✅ <b>Is it really working?</b> (last 7 days)\n" + used.lines.join("\n") : "");
        await automation.sendTelegram(s.owner, text).catch(() => false);
        await LearnedPlace.updateOne({ owner: s.owner }, { $set: { "insights.sentDay": day } });
    }
}

async function tickAll(now = Date.now()) {
    await require("./modelUse").flush();                                     // what the models were used for, written once a minute
    await morningReport(now).catch((e) => console.log("[places] morning report failed:", e.message));
    const owners = await HomeSettings.find({ "placeLearning.enabled": { $ne: false } }).select("owner timezone placeLearning").lean();
    for (const s of owners) {
        const tz = s.timezone || "Asia/Kolkata";
        const day = model.dayKey(now, tz), hour = Number(new Date(now).toLocaleString("en-GB", { timeZone: tz, hour: "2-digit", hour12: false })) % 24;
        const done = s.placeLearning && s.placeLearning.lastTrainDay === day;
        if (done) continue;
        // 03:00, or (when that run was missed: the server restarting for a deploy, a run that failed) each later hour until the 8 am report.
        const night = hour >= 3 && hour < 8;
        const have = await LearnedPlace.findOne({ owner: s.owner }).select("trainedAt").lean();
        const first = !have || !have.trainedAt;
        let go = night;
        if (!go) {
            if (first) {
                if (now - (lastTry.get(String(s.owner)) || 0) > 6 * 3600 * 1000) {
                    lastTry.set(String(s.owner), now);
                    const n = await PlaceSample.countDocuments({ owner: s.owner });
                    const oldest = n ? await PlaceSample.findOne({ owner: s.owner }).sort({ at: 1 }).select("at").lean() : null;
                    go = n >= FIRST_MIN_SAMPLES && oldest && now - new Date(oldest.at).getTime() >= 3 * 24 * 3600 * 1000;
                }
            }
        }
        if (!go) continue;
        // Every server runs this sweep: only the one that wins this claim trains for this account today.
        // One try an hour at most (a run that kills the server is not repeated every minute).
        if (!(await require("./homeAutomation").claim(`places:train:${s.owner}:${day}:${night ? "night" + hour : "first" + Math.floor(now / (6 * 3600000))}`).catch(() => false))) continue;
        try {
            const r = await train(s.owner, { now, notify: first });                       // the nightly one is quiet: the 8 am report says what it learned
            // Marked done only once it finished, so a run cut short is tried again the next hour.
            await HomeSettings.updateOne({ owner: s.owner }, { $set: { "placeLearning.lastTrainDay": day } });
            if (r) console.log(`[places] trained ${s.owner}: ${r.places} places from ${r.samples} samples`);
        } catch (e) { console.log("[places] training failed (tried again next hour until 08:00):", e.message); }
        return;                                       // one account a minute at most
    }
}

/** Once when a server starts: tells each account on Telegram that a server is up and doing the background work (not on a standby). */
async function announceLive(now = Date.now()) {
    try {
        const leader = require("./leader"), url = leader._state && leader._state.url;
        if (url && !leader.ownHosts(process.env).includes(url)) return 0;
        const automation = require("./homeAutomation"), host = require("os").hostname();
        const owners = await HomeSettings.find({ "placeLearning.enabled": { $ne: false } }).select("owner").lean();
        let n = 0;
        for (const s of owners) {
            if (!(await automation.claim(`serverlive:${s.owner}:${Math.floor(now / (30 * 60000))}`).catch(() => false))) continue;
            if (await automation.sendTelegram(s.owner, `🟢 <b>Server is live</b>\n<code>${host}</code> is up and handling the background work (place learning, home checks).`).catch(() => false)) n++;
        }
        return n;
    } catch (e) { console.log("[places] live notice failed:", e.message); return 0; }
}

/* ───────── for the page, the app and Telegram ───────── */

const dayText = (hours) => { const day = [0, 0, 0, 0, 0, 0, 0]; (hours || []).forEach((n, i) => { day[Math.floor(i / 24)] += n; }); const best = day.indexOf(Math.max(...day)); return day[best] ? ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"][best] : ""; };

/** The Places card: what was learned (without the Wi-Fi fingerprint), who is where, and how good the model is. */
async function overview(owner, now = Date.now()) {
    const cfg = await cfgOf(owner, now);
    const [doc, count, oldest] = await Promise.all([LearnedPlace.findOne({ owner }).lean(), PlaceSample.countDocuments({ owner }), PlaceSample.findOne({ owner }).sort({ at: 1 }).select("at").lean()]);
    const places = ((doc && doc.places) || []).map((p) => {
        const acc = ((doc.accuracy && doc.accuracy.places) || []).find((x) => x.id === p.id) || {};
        return { id: p.id, name: p.name || "", source: p.source || "", lat: p.lat, lon: p.lon, radiusM: p.radiusM, visits: p.visits, days: p.days, avgMin: p.avgMin, lastVisitAt: p.lastVisitAt, usually: dayText(p.hours), networks: (p.fingerprint || []).length, precision: acc.precision ?? null, recall: acc.recall ?? null, medianErrMin: acc.medianErrMin ?? null };
    });
    const phones = Object.entries((doc && doc.phones) || {}).map(([phone, st]) => ({ phone, placeId: st && st.cur || null, since: st && st.since || null }));
    return { enabled: cfg.enabled, askNames: cfg.askNames, samples: count, since: oldest ? new Date(oldest.at).getTime() : null, trainedAt: doc && doc.trainedAt ? new Date(doc.trainedAt).getTime() : null, accuracy: (doc && doc.accuracy) || {}, places, phones };
}

async function setSettings(owner, { enabled, askNames }) {
    const set = {};
    if (typeof enabled === "boolean") set["placeLearning.enabled"] = enabled;
    if (typeof askNames === "boolean") set["placeLearning.askNames"] = askNames;
    if (Object.keys(set).length) await HomeSettings.updateOne({ owner }, { $set: set }, { upsert: true });
    forget(owner);
}

/** Deletes every sample and the learned model of this account. */
async function wipe(owner) {
    const [a, b] = await Promise.all([PlaceSample.deleteMany({ owner }), LearnedPlace.deleteOne({ owner })]);
    forget(owner);
    return { samples: a.deletedCount, model: b.deletedCount };
}

/** What the phone is told with each answer: whether to attach the cached Wi-Fi list, and the learned places to watch with Android geofences. From the cache (never waits). */
function hintFor(owner, battery = null) {
    const hit = docCache.get(String(owner)), cfg = cfgCache.get(String(owner));
    if (!hit || Date.now() - hit.at > 10 * TTL) { void docOf(owner).catch(() => {}); void cfgOf(owner).catch(() => {}); }
    const on = Boolean(cfg && cfg.v.enabled) && !(Number.isFinite(battery) && battery <= 20);
    const places = (hit && hit.v && hit.v.places) || [];
    return { placeOn: on, placeFences: on ? places.filter((p) => p.visits >= 5).sort((a, b) => b.visits - a.visits).slice(0, 8).map((p) => ({ id: p.id, lat: p.lat, lon: p.lon, r: Math.max(150, p.radiusM), lowGps: (p.accMedian || 0) > 80 })) : [] };
}

/**
 * When and how the phone should look next, from the learned places (utils/trackPlan.js): the distance to the edge of the nearest place that matters decides how long
 * it can sleep, and a phone resting at a place it knows can sleep long (its motion sensor and the geofence wake it). From the cache, never waits.
 * -> { sec, method, kind } or null when nothing is learned yet (the phone then follows the usual rules).
 */
/**
 * Does the place model agree with one of the owner's own place automations? `spot` is the place the owner set ({ lat, lon, radius }). true when the model has the phone
 * at the learned place at that spot (for an arrival) or not at it (for a departure); null when the model has no opinion (nothing learned there yet).
 */
function agreement(owner, deviceId, spot, arrive) {
    const hit = docCache.get(String(owner));
    if (!hit || !hit.v || !Array.isArray(hit.v.places) || !spot || !Number.isFinite(Number(spot.lat))) return null;
    const st = hit.v.phones && hit.v.phones[String(deviceId)];
    if (!st) return null;
    const near = hit.v.places.find((q) => model.dist(q, { lat: Number(spot.lat), lon: Number(spot.lon) }) <= (Number(spot.radius) || 100) + (Number(q.radiusM) || 60));
    if (!near) return null;
    const at = st.cur === near.id || (st.pend && (st.pend === near.id || st.pend.id === near.id));
    return arrive ? Boolean(at) : !at;
}

/** Is the "let the models decide" switch on for this owner? Read from the settings cache (false until read once). */
function drivenSync(owner) { const h = cfgCache.get(String(owner)); return Boolean(h && h.v && h.v.driven); }
function clearCfg(owner) { cfgCache.delete(String(owner)); }

/**
 * What the place model says about one of the owner's own place circles: "in" (it has the phone at the learned place there), "out" (it has the phone at another place,
 * or knows it left this one), or null (no opinion: nothing learned there, or it cannot tell yet). Used by the owner's place rules when the switch is on, so a rule
 * follows the model's steadier reading (it needs two readings to leave and ignores poor fixes) and not one raw GPS circle.
 */
function verdictFor(owner, deviceId, spot) {
    const hit = docCache.get(String(owner));
    if (!hit || !hit.v || !Array.isArray(hit.v.places) || !spot || !Number.isFinite(Number(spot.lat))) return null;
    const st = hit.v.phones && hit.v.phones[String(deviceId)];
    if (!st) return null;
    const near = hit.v.places.find((q) => model.dist(q, { lat: Number(spot.lat), lon: Number(spot.lon) }) <= (Number(spot.radius) || 100) + (Number(q.radiusM) || 60));
    if (!near) return null;
    if (st.cur === near.id) return "in";
    if (st.cur || st.last === near.id) return "out";
    return null;
}

function planFor(owner, deviceId, loc, battery = null, now = Date.now()) {
    const trackPlan = require("./trackPlan");
    const hit = docCache.get(String(owner)), cfg = cfgCache.get(String(owner));
    if (!hit || !hit.v || !hit.v.places || !hit.v.places.length || !(cfg && cfg.v.enabled)) return null;
    if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lon))) return null;
    const here = { lat: Number(loc.lat), lon: Number(loc.lon) };
    const places = hit.v.places.map((p) => ({ lat: p.lat, lon: p.lon, radiusM: p.radiusM, lowGps: (p.accMedian || 0) > 80 }));
    const h = cfg.v.homeSpot;
    if (h && Number.isFinite(h.lat) && Number.isFinite(h.lon)) places.push({ lat: h.lat, lon: h.lon, radiusM: Number(h.radius) || 200 });
    for (const x of cfg.v.places || []) if (x && Number.isFinite(x.lat) && Number.isFinite(x.lon)) places.push({ lat: x.lat, lon: x.lon, radiusM: Number(x.radius) || 100 });
    const st = hit.v.phones && hit.v.phones[String(deviceId)];
    const speed = Number.isFinite(Number(loc.speed)) ? Number(loc.speed) : 0;
    const still = loc.act === "still" || (!loc.act && speed < 0.6);
    const plan = trackPlan.plan({ edge: trackPlan.edgeDistance(here, places, model.dist), speed, act: loc.act || "", resting: Boolean(st && st.cur) && still && speed < 0.6, battery });
    // Resting at a place the person usually stays at until later: sleep until shortly before the usual leave time (utils/placeRoutine.js). Moving always wakes the phone
    // at once (the place's geofence and its motion sensor), so a long sleep does not miss a departure.
    if (plan.kind === "resting" && st && st.cur) {
        const routine = hit.v.routines && hit.v.routines[String(deviceId)] && hit.v.routines[String(deviceId)][st.cur];
        const rest = require("./placeRoutine").restSleepSec(routine, now, cfg.v.tz || "Asia/Kolkata");
        const use = require("./modelUse");
        use.bump(owner, "plan_resting");
        if (rest && rest.sec > plan.sec) { use.bump(owner, "plan_stretch"); use.bump(owner, "plan_added_sec", rest.sec - plan.sec); plan.sec = rest.sec; plan.why = rest.why; }
    }
    // Where GPS is usually poor (indoors, a basement car park) asking for it wastes the battery: the nearest such place is located by the network and Wi-Fi instead.
    if (plan.method === "gps" && plan.kind === "moving") {
        let near = null, nd = Infinity;
        for (const p of places) { const e = model.dist(here, p) - (Number(p.radiusM) || 100); if (e < nd) { nd = e; near = p; } }
        if (near && near.lowGps) plan.method = "net";
    }
    return plan;
}

/**
 * The chance that the trip this phone is on is going HOME, from where it began, where it is now, and the places before (utils/destModel.js). null when it cannot say
 * (no model, no home place learned, or the phone is not on a trip from a known place): the caller then keeps the usual rules.
 */
function headingHomeProb(owner, deviceId, loc) {
    const hit = docCache.get(String(owner)), cfg = cfgCache.get(String(owner));
    if (!hit || !hit.v || !hit.v.places || hit.v.places.length < 2 || !(cfg && cfg.v.enabled) || !loc) return null;
    const st = hit.v.phones && hit.v.phones[String(deviceId)];
    if (!st || st.cur || !st.last) return null;
    const origin = hit.v.places.find((p) => p.id === st.last);
    const h = cfg.v.homeSpot;
    const home = hit.v.places.find((p) => (p.name && p.name.toLowerCase() === "home") || (h && Number.isFinite(h.lat) && model.dist(p, h) <= (Number(h.radius) || 200) + 100));
    if (!origin || !home) return null;
    const markov = (hit.v.markov && hit.v.markov[String(deviceId)]) || null;
    const hour = Number(new Date().toLocaleString("en-GB", { timeZone: cfg.v.tz, hour: "2-digit", hour12: false })) % 24;
    const p = dest.predict({ places: hit.v.places.map((x) => ({ id: x.id, lat: x.lat, lon: x.lon })), model: markov, trip: { origin: { lat: origin.lat, lon: origin.lon }, now: { lat: Number(loc.lat), lon: Number(loc.lon) } }, ctx: { prev: st.prev || null, last: st.last, hour } });
    const row = p.ranking.find((r) => r.id === home.id);
    return row ? row.p : null;
}

module.exports = { announceLive, keepPoints, headingHomeProb, planFor, agreement, verdictFor, drivenSync, clearCfg, observe, train, trainingStatus, tickAll, overview, setName, nameFromTelegram, removePlace, mergePlaces, setSettings, wipe, hintFor, autoName, keep, wifiOf, connOf, NAMES, forget, docOf, cfgOf };

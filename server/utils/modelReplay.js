/*
 * Replays a phone's saved fixes through the LIVE place model (the places and fingerprints saved on the server), one fix at a time, and says for each
 * what the model thought: the place it recognised, how well GPS and the Wi-Fi each fitted, its state, and any arrive / leave it announced.
 * It answers "why did the model say Tanush left Office at 12:17?" with the real model, not a copy. Read-only: nothing is written or sent, and the
 * fingerprints (the hashed network ids) never leave the server; only the scores do.
 */
const model = require("./placeModel");

const MAX_ROWS = 1500;

const hhmm = (ms, tz) => { try { return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz }); } catch { return ""; } };
const round = (v, n = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : null);

/**
 * places: the saved places (with fingerprints). samples: PlaceSample-like rows ({ at, lat, lon, acc, speed, act, same, conn, wifi: [{ b, r }] }), oldest first.
 * opts: { tz, start: name or id of the place the phone is at the start (default: none) }.
 * -> { rows: [...], events: [...] }
 */
function replay(places, samples, { tz = "Asia/Kolkata", start = "" } = {}) {
    const byId = (id) => (places || []).find((p) => p.id === id);
    const nameOf = (id) => { const p = byId(id); return p ? (p.name || id.slice(0, 4)) : null; };
    const first = start ? (places || []).find((p) => p.id === start || String(p.name || "").toLowerCase() === String(start).toLowerCase()) : null;
    let st = first ? { ...model.FRESH_STATE(), cur: first.id, since: samples.length ? Number(samples[0].at) : null } : null;
    const rows = [], events = [];
    for (const s of samples.slice(0, MAX_ROWS)) {
        const obs = { at: Number(s.at), lat: Number(s.lat), lon: Number(s.lon), acc: Math.max(0, Number(s.acc) || 0), speed: Number.isFinite(Number(s.speed)) ? Number(s.speed) : null, act: s.act || "", same: Boolean(s.same), conn: s.conn || "", wifi: (s.wifi || []).map((w) => (Array.isArray(w) ? { b: w[0], r: w[1] } : { b: w.b, r: w.r })) };
        const wh = model.weekHour(obs.at, tz);
        const rec = model.recognise(places, obs, wh);
        if (st && st.cur) { const here = byId(st.cur); if (here) rec.curDist = model.dist(here, obs); }
        const r = model.step(st, rec, obs, places);
        st = r.state;
        const topId = rec.best || rec.id;
        const top = byId(topId);
        const sc = top ? model.scorePlace(top, obs, wh) : null;
        const row = {
            at: obs.at, time: hhmm(obs.at, tz), act: obs.act || null, acc: Math.round(obs.acc), speed: round(obs.speed, 1), wifiHeard: obs.wifi.length, connected: Boolean(obs.conn),
            recognised: nameOf(rec.id), best: nameOf(topId), conf: round(rec.conf, 3), distM: top && Number.isFinite(sc.d) ? Math.round(sc.d) : null,
            gps: sc && sc.g !== null && sc.g !== undefined ? round(sc.g) : null, wifi: sc && sc.w !== null && sc.w !== undefined ? round(sc.w) : null, score: sc ? round(sc.s) : null,
            state: nameOf(st.cur), moving: model.isMoving(obs)
        };
        const ev = r.events.map((e) => ({ kind: e.kind, place: nameOf(e.placeId), at: e.at, time: hhmm(e.at, tz), stayMin: e.stayMin ?? null }));
        if (ev.length) { row.events = ev; events.push(...ev); }
        rows.push(row);
    }
    return { rows, events };
}

/** Reads the live model and the saved samples for one phone and replays them. */
async function replayLive(owner, { phone, from, until, start = "" }) {
    const LearnedPlace = require("../models/learnedPlace"), PlaceSample = require("../models/placeSample"), HomeDevice = require("../models/homeDevice"), HomeSettings = require("../models/homeSettings");
    const [doc, settings, phones] = await Promise.all([
        LearnedPlace.findOne({ owner }).select("places trainedAt").lean(),
        HomeSettings.findOne({ owner }).select("timezone").lean(),
        HomeDevice.find({ owner, kind: "phone" }).select("name person").lean()
    ]);
    if (!doc || !(doc.places || []).length) return { error: "No places are learned yet." };
    const want = String(phone || "").trim().toLowerCase();
    const ph = phones.find((p) => String(p._id) === phone || String(p.person || "").toLowerCase() === want || String(p.name || "").toLowerCase() === want);
    if (!ph) return { error: "Unknown phone. Use its id, or its person or device name.", phones: phones.map((p) => ({ id: String(p._id), person: p.person || "", name: p.name })) };
    const tz = (settings && settings.timezone) || "Asia/Kolkata";
    const rows = await PlaceSample.find({ owner, phone: ph._id, at: { $gte: new Date(from), $lte: new Date(until) } }).sort({ at: 1 }).limit(MAX_ROWS).select("at lat lon acc speed act same conn wifi").lean();
    const out = replay(doc.places, rows.map((r) => ({ ...r, at: new Date(r.at).getTime() })), { tz, start });
    return {
        phone: { id: String(ph._id), person: ph.person || "", name: ph.name }, modelTrainedAt: doc.trainedAt ? new Date(doc.trainedAt).getTime() : null,
        places: doc.places.map((p) => ({ id: p.id, name: p.name || "", radiusM: p.radiusM, anchors: (p.fingerprint || []).filter((w) => w.f >= 0.4).length })),
        samples: rows.length, ...out
    };
}

module.exports = { replay, replayLive, MAX_ROWS };

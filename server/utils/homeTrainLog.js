/*
 * Training data for later: every fix with what the phone said and what Stashr decided, every announced decision with its evidence, and the
 * home Wi-Fi's opinion as a free label (truthHome). Best effort: a failure here never touches the phone's own report. Read it back with
 * GET /home/training-data (newline-separated JSON, newest last) when it is time to train a model.
 */
const HomeTrainLog = require("../models/homeTrainLog");

const KEEP_MS = 365 * 24 * 3600 * 1000;
const round = (v, n = 1) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 10 ** n) / 10 ** n : null);

/** Writes one row. Never throws. */
function note(owner, phone, kind, data, at = Date.now()) {
    return HomeTrainLog.create({ owner, phone, at: new Date(at), kind, data, expireAt: new Date(at + KEEP_MS) }).then(() => true, () => false);
}

/** The features of one fix and the decisions made on it. */
function fixRow({ loc, status, d, state, atHome, truthHome, next, nextCheckSec, device }) {
    const s = status || {};
    return {
        lat: round(loc.lat, 6), lon: round(loc.lon, 6), acc: round(loc.acc, 0), speed: round(loc.speed, 1), act: loc.act || "", fixAt: Number(loc.at),
        distM: round(d, 0), wifi: Boolean(s.wifi), bssid: s.bssid || "", ip: s.ip || "", battery: Number.isFinite(Number(s.battery)) ? Number(s.battery) : null, charging: s.charging === true,
        state, atHome: Boolean(atHome), truthHome: truthHome === undefined ? null : Boolean(truthHome),
        coming: Boolean(next && next.coming), etaSec: next && Number.isFinite(next.etaSec) ? next.etaSec : null, etaLoSec: next && Number.isFinite(next.etaLoSec) ? next.etaLoSec : null,
        etaHiSec: next && Number.isFinite(next.etaHiSec) ? next.etaHiSec : null, src: (next && next.src) || "", road: Boolean(next && next.road), traffic: Boolean(next && next.traffic),
        approach: next ? next.approach || 0 : 0, still: next ? next.still || 0 : 0, near: next ? next.near || 0 : 0, nextCheckSec: nextCheckSec ?? null,
        name: device ? device.name : "", appVersion: device && device.status ? device.status.version || "" : ""
    };
}

/** Rows as newline-separated JSON for a download. */
async function exportRows(owner, { since, kinds, limit = 20000 } = {}) {
    const q = { owner };
    if (since) q.at = { $gte: new Date(since) };
    if (kinds && kinds.length) q.kind = { $in: kinds };
    const rows = await HomeTrainLog.find(q).sort({ at: 1 }).limit(Math.min(limit, 100000)).lean();
    return rows.map((r) => JSON.stringify({ at: new Date(r.at).getTime(), phone: r.phone ? String(r.phone) : null, kind: r.kind, ...r.data })).join("\n");
}

module.exports = { note, fixRow, exportRows, KEEP_MS };

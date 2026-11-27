/**
 * When a phone really left home, and how the "left home" alert reads.
 *
 * A phone with no internet keeps its fixes and sends them all when it is back online. From those points the server can say when the phone
 * crossed the edge of home, instead of when the first fix outside reached the server. Pure (no database) apart from noteDeparture.
 */
const rad = (x) => (x * Math.PI) / 180;
function distM(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const DAY_MS = 24 * 3600 * 1000;
const FIVE_MIN = 5 * 60 * 1000;
const QUIET_MS = 45 * 60 * 1000;

/**
 * The moment the phone crossed the edge of home on its LAST departure, or null (never left, or it is back inside at the end).
 * points: [{ lat, lon, at, acc }], any order. spot: { lat, lon, radius }.
 * Between the last point inside and the first point outside the phone is assumed to move steadily, so the crossing time is worked out
 * from where the circle's edge lies between the two points.
 */
function departureTime(points, spot) {
    if (!spot || !Number.isFinite(Number(spot.lat)) || !Number.isFinite(Number(spot.lon))) return null;
    const home = { lat: Number(spot.lat), lon: Number(spot.lon) };
    const R = Number(spot.radius) || 200;
    const pts = (points || [])
        .map((p) => ({ lat: Number(p && p.lat), lon: Number(p && p.lon), at: Number(p && p.at), acc: Number(p && p.acc) || 0 }))
        .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number.isFinite(p.at))
        .sort((a, b) => a.at - b.at);
    if (pts.length < 2) return null;
    const d = (p) => distM(p, home);
    const inside = (p) => d(p) <= R + Math.min(p.acc, 100);
    if (inside(pts[pts.length - 1])) return null;                       // back home at the end: nothing to report
    let idx = -1;
    for (let i = pts.length - 1; i >= 1; i--) if (inside(pts[i - 1]) && !inside(pts[i])) { idx = i; break; }
    if (idx < 0) return null;
    const a = pts[idx - 1], b = pts[idx];
    const da = d(a), db = d(b), span = b.at - a.at;
    if (!(db > da) || span <= 0) return b.at;
    const frac = Math.min(1, Math.max(0, (R - da) / (db - da)));
    return Math.round(a.at + span * frac);
}

/**
 * The text of a "left home" alert. hint: { at } is the real time of leaving when the phone kept its points offline; seenAt is when the
 * person was last seen at home. hhmm(ms) turns a time into "9:14" in the family's time zone.
 */
function leftMessage({ person, far = "", hint = null, seenAt = 0, now = Date.now(), hhmm }) {
    if (hint && Number.isFinite(Number(hint.at)) && Number(hint.at) <= now && now - Number(hint.at) <= DAY_MS) {
        const late = now - Number(hint.at) >= FIVE_MIN;
        return `⚪ ${person} left home at ${hhmm(Number(hint.at))}${far}${late ? ` · reported ${hhmm(now)}` : ""}`;
    }
    // Said late because the phone was quiet: say when it was last seen at home, so nobody thinks the leaving was just now.
    const quiet = seenAt && now - seenAt >= QUIET_MS ? ` · last seen at home ${hhmm(seenAt)}, may have left earlier` : "";
    return `⚪ ${person} left home${far}${quiet}`;
}

/**
 * From the points a phone just uploaded (its trail, the fix before them and the newest fix), works out when it left home and keeps that
 * on the person's presence state until the "left home" alert is said. Returns the time or null. Never throws.
 */
async function noteDeparture({ owner, person, spot, prev, trail, loc, now = Date.now() }) {
    try {
        const name = String(person || "").trim();
        if (!name || /[.$]/.test(name) || !Array.isArray(trail) || !trail.length) return null;   // only a batch of kept points can tell
        const seq = [];
        if (prev && Number.isFinite(Number(prev.lat)) && Number.isFinite(Number(prev.at)) && Number(prev.at) < trail[0].at) seq.push({ lat: Number(prev.lat), lon: Number(prev.lon), at: Number(prev.at), acc: Number(prev.acc) || 0 });
        seq.push(...trail, { lat: loc.lat, lon: loc.lon, at: loc.at, acc: loc.acc });
        const at = departureTime(seq, spot);
        if (!at || at > now || now - at > DAY_MS) return null;
        const HomeSettings = require("../models/homeSettings");
        await HomeSettings.updateOne({ owner }, { $set: { [`presenceState.${name}.leftHint`]: { at, by: "trail" } } });
        return at;
    } catch { return null; }
}

/**
 * The moment the phone crossed INTO the edge of home on its LAST arrival, or null (it is outside at the end, or never came in from outside).
 * The same rule as departureTime, the other way round.
 */
function arrivalTime(points, spot) {
    if (!spot || !Number.isFinite(Number(spot.lat)) || !Number.isFinite(Number(spot.lon))) return null;
    const home = { lat: Number(spot.lat), lon: Number(spot.lon) };
    const R = Number(spot.radius) || 200;
    const pts = (points || [])
        .map((p) => ({ lat: Number(p && p.lat), lon: Number(p && p.lon), at: Number(p && p.at), acc: Number(p && p.acc) || 0 }))
        .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number.isFinite(p.at))
        .sort((a, b) => a.at - b.at);
    if (pts.length < 2) return null;
    const d = (p) => distM(p, home);
    const inside = (p) => d(p) <= R + Math.min(p.acc, 100);
    if (!inside(pts[pts.length - 1])) return null;                      // outside at the end: not home
    let idx = -1;
    for (let i = pts.length - 1; i >= 1; i--) if (!inside(pts[i - 1]) && inside(pts[i])) { idx = i; break; }
    if (idx < 0) return null;
    const a = pts[idx - 1], b = pts[idx];
    const da = d(a), db = d(b), span = b.at - a.at;
    if (!(da > db) || span <= 0) return b.at;
    const frac = Math.min(1, Math.max(0, (da - R) / (da - db)));
    return Math.round(a.at + span * frac);
}

/** Keeps the real arrival time for the "reached home" alert (the same way as noteDeparture). Never throws. */
async function noteArrival({ owner, person, spot, prev, trail, loc, now = Date.now() }) {
    try {
        const name = String(person || "").trim();
        if (!name || /[.$]/.test(name) || !Array.isArray(trail) || !trail.length) return null;
        const seq = [];
        if (prev && Number.isFinite(Number(prev.lat)) && Number.isFinite(Number(prev.at)) && Number(prev.at) < trail[0].at) seq.push({ lat: Number(prev.lat), lon: Number(prev.lon), at: Number(prev.at), acc: Number(prev.acc) || 0 });
        seq.push(...trail, { lat: loc.lat, lon: loc.lon, at: loc.at, acc: loc.acc });
        const at = arrivalTime(seq, spot);
        if (!at || at > now || now - at > DAY_MS) return null;
        const HomeSettings = require("../models/homeSettings");
        await HomeSettings.updateOne({ owner }, { $set: { [`presenceState.${name}.arrivedHint`]: { at, by: "trail" } } });
        return at;
    } catch { return null; }
}

/**
 * The text of a "reached home" alert. When the phone kept its points offline, the real time of arriving is said, and when it was reported.
 */
function arrivedMessage({ person, hint = null, now = Date.now(), hhmm }) {
    if (hint && Number.isFinite(Number(hint.at)) && Number(hint.at) <= now && now - Number(hint.at) <= DAY_MS) {
        const late = now - Number(hint.at) >= FIVE_MIN;
        return `🟢 ${person} reached home at ${hhmm(Number(hint.at))}${late ? ` · reported ${hhmm(now)}` : ""}`;
    }
    return `🟢 ${person} reached home`;
}

module.exports = { departureTime, arrivalTime, leftMessage, arrivedMessage, noteDeparture, noteArrival, distM };

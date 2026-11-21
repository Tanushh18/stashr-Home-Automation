/*
 * "How long until this phone is home" and "when should it look again", as pure functions (no database, no network), so they can be
 * tested on their own (tests/etaModel.test.js) and replayed on recorded trips (scripts/eta-eval.js).
 *
 * What was wrong before: the time came from the straight line x 1.3 at the phone's own speed capped at 90 km/h, which says 20 minutes
 * for 23 km at best and is far too hopeful whenever a stale or a lucky fast sample was used; the number was also not counted down
 * between checks. Now, like the navigation apps do:
 *   1. the distance is by road (the routing answer, or the straight line times a detour that depends on the distance);
 *   2. the time is the road time x a congestion factor learned from this family's own finished trips (1.2 to start with), unless the
 *      routing answer already includes live traffic;
 *   3. what the phone really did in the last minutes (its closing speed) is blended in, and the result can never be faster than a
 *      car could drive that road (120 km/h on long roads, 60 km/h inside a city);
 *   4. between checks the number counts down by itself, and it is marked old when the last fix is old.
 */
const MIN_SEC = 60;
const DEFAULT_FACTOR = 1.2;          // free-flow routing time -> real time, until trips teach better
const FACTOR_MIN = 0.9, FACTOR_MAX = 2.2;

/** Road metres from a straight line: short trips wind more than long ones. */
function detour(straightM) {
    return straightM < 1500 ? 1.4 : straightM < 8000 ? 1.35 : 1.3;
}

/** The fastest a car can realistically cover this road on average (m/s). Nothing is ever promised faster than this. */
function vmax(roadM) {
    return roadM > 20000 ? 33 : roadM > 5000 ? 25 : 17;     // 120, 90 and 60 km/h
}

/** Door-to-door average when nothing better is known (m/s): about 25, 34, 45 and 58 km/h. */
function fallbackSpeed(roadM) {
    return roadM < 3000 ? 7 : roadM < 10000 ? 9.5 : roadM < 30000 ? 12.5 : 16;
}

/**
 * What the phone really did lately: its net speed towards home over the last 10 minutes, as road metres per second.
 * hist = [{ t, d }] (fix time in ms, straight distance to home in metres), oldest first. null when it is not clear yet
 * (under 2 minutes of history, or it is not getting closer). Returns { v, sec }.
 */
function observed(hist, now) {
    const h = (hist || []).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.d) && now - p.t <= 10 * 60000);
    if (h.length < 2) return null;
    const a = h[0], b = h[h.length - 1], sec = (b.t - a.t) / 1000;
    if (sec < 120 || a.d - b.d < 300) return null;
    return { v: ((a.d - b.d) * detour(b.d)) / sec, sec };
}

/**
 * How congested the road really is on this trip, measured directly: the routing service's free-flow time of the road still ahead
 * falls by `free` seconds while `real` seconds pass. 1 = the road is as empty as the map says, 2 = twice as slow.
 * hist = [{ t, d, rs }] where rs (the routing time at that fix, only when it was asked fresh) may be missing. Returns { c, sec } or null.
 */
function congestion(hist, now) {
    const h = (hist || []).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.rs) && now - p.t <= 15 * 60000);
    if (h.length < 2) return null;
    const a = h[0], b = h[h.length - 1], real = (b.t - a.t) / 1000, free = a.rs - b.rs;
    if (real < 180 || free < 120) return null;
    return { c: Math.min(Math.max(real / free, 0.9), 3), sec: real };
}

/**
 * The time home in seconds.
 *   straightM  distance to home in a straight line
 *   route      { seconds, meters, traffic } from the routing service, or null
 *   obs        observed(...) or null
 *   cong       congestion(...) or null: how slow this very trip really is (beats the learned factor as the trip goes on)
 *   factor     congestion factor (learned); ignored when the route already has live traffic
 *   gpsSpeed   the phone's own speed in m/s, or NaN (only used when nothing else is known)
 * -> { sec, meters, source: "route" | "route+motion" | "line" | "line+motion" }
 */
function estimate({ straightM, route, obs, cong, factor, gpsSpeed }) {
    const roadM = route && Number.isFinite(route.meters) && route.meters > 0 ? Math.max(route.meters, straightM) : straightM * detour(straightM);
    const f = Math.min(Math.max(Number.isFinite(factor) ? factor : DEFAULT_FACTOR, FACTOR_MIN), FACTOR_MAX);
    let sec, source;
    if (route && Number.isFinite(route.seconds)) {
        if (route.traffic) sec = route.seconds * 1.05;
        else if (cong) { const w = Math.min(0.85, cong.sec / 600); sec = route.seconds * ((1 - w) * f + w * cong.c); }   // 10 minutes of driving: the trip itself is trusted most
        else sec = route.seconds * f;
        source = cong && !route.traffic ? "route+trip" : "route";
    } else {
        // No routing: the observed speed when there is one, else the phone's own while it drives, else the typical door-to-door speed.
        let v = fallbackSpeed(roadM);
        if (obs && obs.v > 2) v = obs.v;                              // capped below with the rest
        else if (Number.isFinite(gpsSpeed) && gpsSpeed >= 8) v = gpsSpeed * 0.8;      // a steady drive; a lower speed is a stop or a crawl
        sec = roadM / Math.min(Math.max(v, 3), vmax(roadM) * (obs && obs.v > 2 ? 0.85 : 1)); source = "line";
    }
    if (obs && obs.v > 2 && route && !cong) {
        const w = Math.min(0.4, obs.sec / 1500);                                      // what it really did counts more the longer it has been going
        sec = (1 - w) * sec + w * (roadM / Math.min(Math.max(obs.v, 3), vmax(roadM) * 0.85));
        source = "route+motion";
    } else if (obs && obs.v > 2) source = "line+motion";
    sec = Math.max(sec, roadM / vmax(roadM), MIN_SEC);
    return { sec: Math.round(sec), meters: Math.round(roadM), source };
}

/**
 * The minutes to show now: the time at the last fix, counted down by the time since. Never below 1 while still out.
 * -> { minutes, old } ; old = the last fix is more than 15 minutes ago, so the number is a guess that nobody should plan on.
 */
function remaining(etaSec, fixAt, now) {
    if (!Number.isFinite(etaSec) || !Number.isFinite(fixAt)) return { minutes: null, old: true };
    const gone = Math.max(0, (now - fixAt) / 1000);
    return { minutes: Math.max(1, Math.ceil((etaSec - gone) / 60)), old: gone > 15 * 60 };
}

/** The congestion factor after one finished trip: actual / predicted free-flow, smoothed, kept in a sane range. */
function learn(calib, predictedSec, actualSec) {
    if (!(predictedSec >= 300) || !(actualSec >= 120)) return calib || { n: 0, ratio: DEFAULT_FACTOR };
    const r = Math.min(Math.max(actualSec / predictedSec, FACTOR_MIN), FACTOR_MAX);
    const n = ((calib && calib.n) || 0) + 1;
    const old = calib && Number.isFinite(calib.ratio) ? calib.ratio : DEFAULT_FACTOR;
    const a = n <= 1 ? 0.5 : 0.25;
    return { n: Math.min(n, 1000), ratio: Math.round((old * (1 - a) + r * a) * 1000) / 1000 };
}

/** Part of the day, because Monday 9 am and Sunday 2 pm are different roads: "am" 07-11, "mid" 11-17, "pm" 17-21, "night" otherwise. */
function bucket(minutesOfDay) {
    const m = Number(minutesOfDay);
    return m >= 420 && m < 660 ? "am" : m >= 660 && m < 1020 ? "mid" : m >= 1020 && m < 1260 ? "pm" : "night";
}

/** The congestion factor to use now: this part of the day's own, once it has 2 finished trips; else the all-day one; else the default. */
function factorFor(calib, calibH, b) {
    if (calibH && calibH[b] && calibH[b].n >= 2) return calibH[b].ratio;
    if (calib && calib.n >= 2) return calib.ratio;
    return DEFAULT_FACTOR;
}

/** Walking and cycling speeds on the road (m/s), when the phone itself says it is walking or cycling. */
const FOOT = 1.4, BIKE = 4.5;

/**
 * How far off the time can be, as a fraction: a trip already measured for 10 minutes is sure to about 12%, the routing's time alone 22%, a straight line 40%,
 * and the older the last fix, the wider. Shown as "10-14 min" instead of a false "12 min" when the doubt is 2 minutes or more.
 * -> { lo, hi } in seconds
 */
function range(sec, source, fixAgeSec) {
    const base = { "route+trip": 0.12, "route+motion": 0.2, route: 0.22, "line+motion": 0.3, line: 0.4, walk: 0.25 }[source] || 0.3;
    const f = Math.min(0.6, base + Math.min(0.3, Math.max(0, fixAgeSec || 0) / 3600));
    return { lo: Math.round(sec * (1 - f)), hi: Math.round(sec * (1 + f)) };
}

/** Impossible jump: the phone cannot have covered this many metres in this many seconds (over 250 km/h) with a poor fix. */
function glitch(movedM, dtSec, acc) {
    return dtSec > 0 && dtSec < 600 && movedM / dtSec > 70 && (Number(acc) || 0) > 50;
}

/** The minutes of the day this person usually leaves home at (3 or more leaves within 25 minutes of now): look for it closely. */
function habitNear(leaves, nowMin) {
    const hit = (leaves || []).filter((m) => { const d = Math.abs(m - nowMin); return Math.min(d, 1440 - d) <= 25; });
    return hit.length >= 3;
}

/** Checkpoints of one trip: the time promised when 20, 10 and 5 minutes were left; at arrival they become predicted-vs-actual rows. */
const CHECKPOINTS = [1200, 600, 300];
function checkpoints(cps, sec, at) {
    const out = { ...(cps || {}) };
    for (const c of CHECKPOINTS) if (!out[c] && sec <= c && sec > c - 240) out[c] = { at, pred: sec };
    return out;
}
function tripRows(cps, arrivedAt, mode) {
    return Object.entries(cps || {}).map(([c, v]) => {
        const actual = Math.max(1, (arrivedAt - v.at) / 1000);
        return { at: arrivedAt, cp: Number(c) / 60, predMin: Math.round(v.pred / 6) / 10, actualMin: Math.round(actual / 6) / 10, errMin: Math.round((v.pred - actual) / 6) / 10, rel: Math.round(((v.pred - actual) / actual) * 100) / 100, mode: mode || "drive" };
    });
}
function summarize(trips) {
    const t = (trips || []).filter((x) => Number.isFinite(x.errMin));
    if (!t.length) return { n: 0 };
    const abs = t.map((x) => Math.abs(x.errMin));
    return { n: t.length, maeMin: Math.round((abs.reduce((a, b) => a + b, 0) / abs.length) * 10) / 10, within20pct: Math.round((t.filter((x) => Math.abs(x.rel) <= 0.2).length / t.length) * 100), biasMin: Math.round((t.reduce((a, x) => a + x.errMin, 0) / t.length) * 10) / 10 };
}

/** The same summary for each way of travelling (drive, walk, bike), since they are different problems. */
function summarizeByMode(trips) {
    const out = {};
    for (const m of ["drive", "walk", "bike"]) { const s = summarize((trips || []).filter((t) => (t.mode || "drive") === m)); if (s.n) out[m] = s; }
    return out;
}

/**
 * Seconds until the phone should look again (the server's `nextCheckSec`), before battery scaling.
 * The idea of region monitoring: the soonest the family could see a change is the time the phone needs to cross the gap, so look
 * part of the way through it, never sooner than the floor and never later than half an hour.
 *  - on the way home: a fifth of the time left (every minute within 3 km), so "arriving in 5 minutes" is right and the arrival is seen;
 *  - away: half the time a car would need to come home, 5 to 25 minutes (10 minimum when over 5 km away) (a phone that sits still looks half as often);
 *  - at home: leaving is announced by the Wi-Fi going away and by the phone's motion sensor, so this is only the safety net.
 */
function nextCheckSec({ state, distanceM, etaSec, still, speed, habit, night }) {
    const calm = (s) => ((still || 0) >= 3 ? Math.min(s * 2, 1800) : s);
    if (state === "coming") {
        if (!(distanceM > 3000)) return 60;
        let sec = Number.isFinite(etaSec) ? etaSec / 5 : distanceM / 12 / 5;
        // Land a fix right at the next "arriving in N minutes" notice (15, 10, 5, 3, 2, 1), so the number said is the number measured, not a guess between two fixes.
        if (Number.isFinite(etaSec)) { const next = [900, 600, 300, 180, 120, 60].find((m) => m < etaSec - 20); if (next) sec = Math.min(sec, Math.max(90, etaSec - next + 10)); }
        return Math.round(Math.min(Math.max(sec, 90), 600));
    }
    if (state === "away") {
        const gap = Math.max(0, (distanceM || 0) - 200);
        // A phone that is already moving fast is closer to a surprise than one that is parked.
        const v = Number(speed) >= 8 ? 33 : 28;
        return Math.round(Math.min(calm(Math.min(Math.max(gap / v / 2, distanceM > 5000 ? 600 : 300), 1500)), 1800));
    }
    if (state === "home") return habit ? 180 : night && (still || 0) >= 3 ? 1800 : calm(600);       // asleep at home, nobody moving: the safety net is rare       // at the usual leaving time of this person, look closely

    return 900;
}

module.exports = { summarizeByMode, range, FOOT, BIKE, bucket, factorFor, glitch, habitNear, checkpoints, tripRows, summarize, estimate, observed, congestion, remaining, learn, nextCheckSec, detour, vmax, fallbackSpeed, DEFAULT_FACTOR };

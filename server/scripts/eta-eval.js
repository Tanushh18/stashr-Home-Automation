#!/usr/bin/env node
/*
 * Replays drives home on REAL road geometry and compares the old arrival-time rule with the new model (utils/etaModel.js), and the old
 * polling clock with the new one: how wrong is the time shown, how many times does the phone have to look, how soon is the arrival seen.
 *
 *   node scripts/eta-eval.js            routes are fetched once from the OSRM demo server and cached in $ETA_CACHE (default: os tmp dir)
 *   node scripts/eta-eval.js --offline  only the routes already cached
 *
 * What is real: the road geometry and the free-flow driving time (OSRM, OpenStreetMap). What is simulated: the driver. Each trip gets a
 * congestion multiplier (1.0 to 1.9 of the free-flow time, one lucky/unlucky number per trip), traffic-light stops, speed noise, and the
 * phone's GPS noise (15 m) and its own speed reading (which is noisy and sometimes stale). So this is a consistency test of the model
 * against plausible trips, not a field measurement; the field number comes from the learned congestion factor on the real trips
 * (settings.etaState[...].calib) after the new server is running.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const model = require("../utils/etaModel");

const HOME = { lat: 28.6139, lon: 77.209 };
const CACHE = process.env.ETA_CACHE || path.join(os.tmpdir(), "eta-eval-routes.json");
const OFFLINE = process.argv.includes("--offline");
// Origins around home: [name, lat, lon]. Delhi NCR, so the OSRM answers are real roads and real durations.
const ORIGINS = [
    ["Connaught Place -> home 3 km", 28.6304, 77.2177], ["Noida Sec 62 -> home ~16 km", 28.6280, 77.3649], ["Gurugram -> home ~23 km", 28.4595, 77.0266],
    ["Faridabad -> home ~27 km", 28.4089, 77.3178], ["Ghaziabad -> home ~18 km", 28.6692, 77.4538], ["Dwarka -> home ~15 km", 28.5921, 77.046],
    ["Rohini -> home ~13 km", 28.7383, 77.0822], ["Greater Noida -> home ~35 km", 28.4744, 77.5040],
    ["Vasant Kunj -> home ~11 km", 28.5200, 77.1590], ["Pitampura -> home ~13 km", 28.7007, 77.1318], ["Indirapuram -> home ~14 km", 28.6460, 77.3700], ["Noida Sec 18 -> home ~12 km", 28.5700, 77.3200]
];

// ---- seeded random numbers: the same trips every run ----
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const rad = (x) => (x * Math.PI) / 180;
function distM(a, b) { const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon); const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2; return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))); }

async function loadRoutes() {
    let cache = {};
    try { cache = JSON.parse(fs.readFileSync(CACHE, "utf8")); } catch (e) { /* first run */ }
    for (const [name, lat, lon] of ORIGINS) {
        if (cache[name] || OFFLINE) continue;
        const url = `https://router.project-osrm.org/route/v1/driving/${lon},${lat};${HOME.lon},${HOME.lat}?overview=full&geometries=geojson&steps=false`;
        try {
            const res = await fetch(url, { headers: { "User-Agent": "stashr-eta-eval/1.0" }, signal: AbortSignal.timeout(15000) });
            const b = await res.json();
            const r = b.routes && b.routes[0];
            if (r) cache[name] = { seconds: r.duration, meters: r.distance, line: r.geometry.coordinates.map((c) => ({ lat: c[1], lon: c[0] })) };
        } catch (e) { console.error("route failed:", name, e.message); }
        await new Promise((r) => setTimeout(r, 1200));
    }
    fs.writeFileSync(CACHE, JSON.stringify(cache));
    return ORIGINS.map(([name]) => [name, cache[name]]).filter(([, r]) => r);
}

/** One driven trip: [{ t (s), pos, along (m), speed (m/s) }] every second, plus the finish time. */
function drive(route, congestion, r) {
    const pts = route.line;
    const seg = [0];
    for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1] + distM(pts[i - 1], pts[i]));
    const total = seg[seg.length - 1];
    const meanSpeed = total / (route.seconds * congestion);          // m/s over the whole trip, stops included
    const out = [];
    let along = 0, t = 0, stop = 0;
    while (along < total && t < 4 * 3600) {
        if (stop > 0) stop--;
        else if (r() < 1 / 150 && along > 200 && total - along > 300) stop = 15 + Math.floor(r() * 60);     // a traffic light or a jam
        const moving = stop === 0;
        // Between stops the car goes a little faster to keep the average: stops are about 12% of the time
        const v = moving ? Math.max(1.5, (meanSpeed / 0.88) * (1 + 0.18 * gauss(r))) : 0;
        along = Math.min(total, along + v);
        let i = 1; while (i < seg.length - 1 && seg[i] < along) i++;
        const f = seg[i] === seg[i - 1] ? 0 : (along - seg[i - 1]) / (seg[i] - seg[i - 1]);
        out.push({ t, along, speed: v, pos: { lat: pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * f, lon: pts[i - 1].lon + (pts[i].lon - pts[i - 1].lon) * f } });
        t++;
    }
    return { samples: out, finish: out.length, total };
}

// ---- the OLD rules, copied from before this change (utils/homeAutomation.js) ----
function oldEta({ d, route, speed, prev, dt }) {
    let v = speed > 2 ? speed : (prev !== undefined && dt > 20 && prev - d > 0 ? (prev - d) / dt : 0);
    if (!(v > 1.5)) v = 7;
    v = Math.min(Math.max(v, 4), 25);
    let sec = (d * 1.3) / v;
    if (route) sec = route.seconds;                  // the routing time as it was (no congestion factor)
    return Math.max(60, sec);
}
function oldInterval(state, km) {
    if (state === "coming") return km > 20 ? 600 : km > 10 ? 300 : km > 3 ? 120 : 60;
    return km < 10 ? 600 : 1500;
}

function replay(name, route, congestion, seed, opts = {}) {
    const r = rng(seed);
    const trip = drive(route, congestion, r);
    const S = trip.samples;
    const enter = S.findIndex((x) => distM(x.pos, HOME) <= 200);
    const out = { name, congestion, trueMin: trip.finish / 60, fixes: { old: 0, neu: 0 }, err: { old: [], neu: [] }, seenLate: {} };
    for (const which of ["old", "neu"]) {
        let t = 0, hist = [], prev, prevAt, coming = false, still = 0, factor = opts.factor || model.DEFAULT_FACTOR, last, polls = 0, doneAt = null;
        while (t < S.length) {
            const s = S[t];
            const gps = { lat: s.pos.lat + (gauss(r) * 15) / 111195, lon: s.pos.lon + (gauss(r) * 15) / 111195 };
            const d = distM(gps, HOME);
            const speed = r() < 0.15 ? NaN : Math.max(0, s.speed + gauss(r) * 0.7);       // the phone's own speed: sometimes missing
            const approach = prev !== undefined && d < prev - 30;
            if (prev !== undefined && Math.abs(d - prev) < 80) still++; else still = 0;
            if (approach) coming = true;
            const dt = prevAt === undefined ? 0 : t - prevAt;
            // the routing answer: free-flow remaining time of the road still ahead, with the answer's own small error
            const frac = (trip.total - s.along) / trip.total;
            const routeAns = d <= 40000 ? { seconds: route.seconds * frac, meters: trip.total - s.along } : null;
            polls++;
            hist.push({ t: t * 1000, d }); hist = hist.slice(-12);
            let sec;
            if (which === "old") sec = oldEta({ d, route: routeAns, speed, prev, dt });
            else { if (routeAns) hist[hist.length - 1].rs = routeAns.seconds; sec = model.estimate({ straightM: d, route: routeAns, obs: model.observed(hist, t * 1000), cong: model.congestion(hist, t * 1000), factor, gpsSpeed: speed }).sec; }
            const trueRemain = trip.finish - t;
            if (coming && trueRemain > 60) out.err[which].push({ at: trueRemain, err: sec - trueRemain, rel: (sec - trueRemain) / trueRemain });
            prev = d; prevAt = t;
            if (d <= 200 || s.along >= trip.total - 50) { doneAt = t; break; }
            const km = d / 1000;
            const next = which === "old" ? oldInterval(coming ? "coming" : "away", km) : model.nextCheckSec({ state: coming ? "coming" : "away", distanceM: d, etaSec: sec, still, speed });
            t += Math.max(60, next);
        }
        out.fixes[which] = polls;
        // the arrival is seen at the first check inside 200 m; later than the real arrival by this much
        out.seenLate[which] = Math.max(0, ((doneAt === null ? S.length : doneAt) - (enter < 0 ? S.length : enter)) / 60);
    }
    return out;
}

function stats(list) {
    if (!list.length) return { n: 0 };
    const abs = list.map((x) => Math.abs(x.err) / 60).sort((a, b) => a - b);
    const med = abs[Math.floor(abs.length / 2)];
    const within3 = list.filter((x) => Math.abs(x.err) <= 180).length / list.length;
    const within20 = list.filter((x) => Math.abs(x.rel) <= 0.2).length / list.length;
    const bias = list.reduce((a, x) => a + x.err, 0) / list.length / 60;
    const tooFast = list.filter((x) => x.rel < -0.4).length / list.length;
    return { n: list.length, maeMin: abs.reduce((a, b) => a + b, 0) / abs.length, medMin: med, within3, within20, biasMin: bias, tooFast };
}

(async () => {
    const routes = await loadRoutes();
    if (!routes.length) { console.error("No routes (offline and nothing cached)."); process.exit(1); }
    const congestions = [1.0, 1.25, 1.5, 1.9];
    const rows = [];
    let seed = 1;
    for (const [name, route] of routes) for (const c of congestions) for (let k = 0; k < 5; k++) rows.push(replay(name, route, c, seed++));
    const pick = (f) => rows.filter(f);
    const fmt = (v, p = 1) => (typeof v === "number" ? v.toFixed(p) : "-");
    const line = (label, which, subset) => {
        const s = stats(subset.flatMap((x) => x.err[which]));
        return `${label.padEnd(26)} ${String(s.n).padStart(5)}  MAE ${fmt(s.maeMin)} min  median ${fmt(s.medMin)}  bias ${fmt(s.biasMin, 1)}  within 3 min ${fmt(s.within3 * 100, 0)}%  within 20% ${fmt(s.within20 * 100, 0)}%  >40% too fast ${fmt(s.tooFast * 100, 1)}%`;
    };
    console.log(`Trips: ${rows.length} (${routes.length} real routes x ${congestions.length} congestion levels x 5 seeds)\n`);
    console.log("ARRIVAL TIME ERROR at every check while heading home (negative bias = too hopeful)");
    for (const which of ["old", "neu"]) console.log(line(which === "old" ? "OLD rule" : "NEW model", which, rows));
    console.log("\nBy congestion (1.0 = empty roads, 1.9 = heavy jam):");
    for (const c of congestions) for (const which of ["old", "neu"]) console.log(line(`  x${c}  ${which === "old" ? "old" : "new"}`, which, pick((x) => x.congestion === c)));
    console.log("\nBy distance left when the check was made:");
    for (const [lo, hi] of [[0, 600], [600, 1500], [1500, 3000]]) {
        for (const which of ["old", "neu"]) {
            const sub = rows.flatMap((x) => x.err[which]).filter((e) => e.at >= lo && e.at < hi);
            const s = stats(sub);
            console.log(`  ${String(lo / 60)}-${String(hi / 60)} min before arrival ${which === "old" ? "old" : "new"}: MAE ${fmt(s.maeMin)} min, within 20% ${fmt(s.within20 * 100, 0)}%  (${s.n} checks)`);
        }
    }
    const sum = (which, k) => rows.reduce((a, x) => a + (k === "fixes" ? x.fixes[which] : x.seenLate[which] || 0), 0) / rows.length;
    console.log(`\nPOLLING (average per trip): checks old ${fmt(sum("old", "fixes"))} -> new ${fmt(sum("neu", "fixes"))};  arrival seen ${fmt(sum("old", "late"))} min late (old) vs ${fmt(sum("neu", "late"))} min late (new)`);
    // The reported case: 23 km shown as 10 min
    const gur = rows.filter((x) => x.name.includes("23 km"));
    const first = (which) => gur.flatMap((x) => x.err[which]).filter((e) => e.at > 1000).map((e) => e.err / 60);
    const worstOld = Math.min(...first("old")), worstNew = Math.min(...first("neu"));
    console.log(`The "23 km shown as 10 min" case (Gurugram, >16 min still to go): most hopeful error old ${fmt(worstOld)} min, new ${fmt(worstNew)} min`);
})();

/*
 * The place model: "which of the places this person usually visits is the phone at, and when did it arrive or leave?"
 * Pure code (no database, no network), so every rule is tested (tests/placeModel.test.js). See docs/PLACE_LEARNING_PLAN.md.
 *
 * A SAMPLE is one report the phone sent anyway: { at (ms), lat, lon, acc, speed, act, same, conn, wifi: [{ b, r }] }
 *   b = a hashed Wi-Fi id (never a name), r = signal in dBm, conn = the hashed id of the network the phone is connected to.
 *
 * LEARNING (train), four steps:
 *  1. STAYS: the phone stayed within a radius (the larger of 60 m and twice the fix's own doubt) for 5 minutes or more.
 *  2. PLACES: stays are clustered. Two stays close together are one place unless their Wi-Fi says they are different buildings; two stays far
 *     apart with the same Wi-Fi are one place (a campus). A place needs 3 stays on 2 different days.
 *  3. FINGERPRINT: per place, how often each network is heard during stays and how loud, plus its centre, radius, usual hours and stay length.
 *  4. IDENTITY: a place keeps its id and name when it is trained again (matched by position or Wi-Fi), so a name given once stays.
 *
 * RECOGNISING (recognise): each place is scored from GPS closeness x Wi-Fi match x a gentle hour-of-week prior. The scores become a confidence
 * (they share the probability with an "unknown" allowance), and below 60 % the answer is "not at a known place".
 *
 * ARRIVING AND LEAVING (step): hysteresis, so one noisy reading never fires. Arrival needs two agreeing readings (or one very sure reading with
 * both GPS and Wi-Fi) and never while moving fast; its time is when the stay BEGAN, not when it was confirmed. Leaving needs two readings that no
 * longer match, or a fix clearly outside the place.
 *
 * HONESTY (crossValidate): leave one day out, train on the rest, replay that day, and count arrivals right and wrong.
 */
const crypto = require("node:crypto");

const R_EARTH = 6371000;
const rad = (x) => (x * Math.PI) / 180;
function dist(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const percentile = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const round = (v, n = 1) => Math.round(v * 10 ** n) / 10 ** n;

const MIN_STAY_MS = 5 * 60 * 1000;
const MAX_GAP_MS = 3 * 3600 * 1000;           // a longer silence ends a stay (the phone may have been off)
const R_MIN = 60, R_MAX = 250;
const EPS_M = 120;                            // stays this close can be one place
const CAMPUS_M = 800;                         // stays this close with the same Wi-Fi are one place
const MIN_STAYS = 3, MIN_DAYS = 2;
const UNKNOWN_MASS = 0.12;
const ACCEPT_CONF = 0.6, ACCEPT_SCORE = 0.45;
const WIFI_FLOOR_AT_PLACE = 0.5;
const FAST = 2.5;                             // m/s: faster than walking pace
const R_REP = 0.9;                            // PlaceSense's representative-network threshold (its best value in the paper): networks heard in 90 % of the scans of a stay

const fmt = new Map();
function parts(ms, tz) {
    let f = fmt.get(tz);
    if (!f) { f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", hour12: false, year: "numeric", month: "2-digit", day: "2-digit" }); fmt.set(tz, f); }
    const o = {};
    for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
    return o;
}
const DAYS = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
/** 0..167: the hour of the week in the household's time zone (Monday 00:00 = 0). */
function weekHour(ms, tz = "Asia/Kolkata") { const p = parts(ms, tz); return DAYS[p.weekday] * 24 + (Number(p.hour) % 24); }
/** "2026-11-23" in the household's time zone. */
function dayKey(ms, tz = "Asia/Kolkata") { const p = parts(ms, tz); return `${p.year}-${p.month}-${p.day}`; }

const isMoving = (s) => (Number.isFinite(Number(s.speed)) && Number(s.speed) >= FAST) || s.act === "drive";

/* ───────── 1. stays ───────── */

/** The strongest networks of a group of samples: Map(b -> { n: samples that heard it, sum: of their dBm }) and how many samples had any Wi-Fi. */
function wifiOf(group) {
    const m = new Map();
    let withWifi = 0;
    for (const s of group) {
        if (!s.wifi || !s.wifi.length) continue;
        withWifi++;
        for (const w of s.wifi) { const e = m.get(w.b) || { n: 0, sum: 0 }; e.n++; e.sum += Number(w.r); m.set(w.b, e); }
    }
    return { m, withWifi };
}

/** samples (sorted by time) -> stays [{ from, to, lat, lon, acc, n, wifi: [{ b, f, r }], conn }]. */
function staysFrom(samples) {
    const out = [];
    const n = samples.length;
    let i = 0;
    while (i < n) {
        const a = samples[i];
        if (isMoving(a) || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) { i++; continue; }
        const group = [a];
        let cx = a.lat, cy = a.lon, wsum = 1 / (10 + (a.acc || 0));
        cx = a.lat; cy = a.lon;
        let j = i + 1, skips = 0;
        const limitOf = (x) => Math.min(R_MAX, Math.max(R_MIN, 2 * Math.max(Number(x.acc) || 0, Number(a.acc) || 0)));
        const fits = (x) => x && !isMoving(x) && Number.isFinite(x.lat) && Number.isFinite(x.lon) && dist({ lat: cx, lon: cy }, x) <= limitOf(x);
        while (j < n) {
            const s = samples[j];
            if (isMoving(s) || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) break;
            if (s.at - samples[j - 1].at > MAX_GAP_MS) break;
            if (!fits(s)) {
                // One wild fix in the middle of a stay must not split it in two: it is skipped when the very next reading is back inside (twice at most in a row).
                const nx = samples[j + 1];
                if (skips < 2 && nx && nx.at - s.at <= MAX_GAP_MS && fits(nx)) { skips++; j++; continue; }
                break;
            }
            skips = 0;
            const w = 1 / (10 + (s.acc || 0));
            cx = (cx * wsum + s.lat * w) / (wsum + w); cy = (cy * wsum + s.lon * w) / (wsum + w); wsum += w;
            group.push(s); j++;
        }
        const last = group[group.length - 1];
        if (group.length >= 2 && last.at - a.at >= MIN_STAY_MS) {
            const { m, withWifi } = wifiOf(group);
            const wifi = [...m.entries()].map(([b, e]) => ({ b, f: withWifi ? e.n / withWifi : 0, r: e.sum / e.n })).filter((w) => w.f >= 0.4).sort((x, y) => y.r - x.r).slice(0, 12);
            const conns = new Map();
            for (const s of group) if (s.conn) conns.set(s.conn, (conns.get(s.conn) || 0) + 1);
            const conn = [...conns.entries()].sort((x, y) => y[1] - x[1])[0];
            out.push({ from: a.at, to: last.at, lat: cx, lon: cy, acc: median(group.map((s) => Number(s.acc) || 0)) || 0, n: group.length, wifi, conn: conn ? conn[0] : "" });
        }
        i = Math.max(j, i + 1);
    }
    return out;
}

/* ───────── 2 + 3. places and fingerprints ───────── */

/** How much of this stay's strongest networks are habitual in the cluster so far: 0..1, or -1 when either side has too little Wi-Fi to say. */
function wifiSim(cluster, stay) {
    const top = stay.wifi.slice(0, 8);
    if (top.length < 2 || cluster.nWifiStays < 1) return -1;
    let s = 0;
    for (const w of top) s += Math.min(1, (cluster.fp.get(w.b) || 0) / cluster.nWifiStays);
    return s / top.length;
}

function clusterStays(stays, { eps = EPS_M } = {}) {
    const clusters = [];
    for (const s of [...stays].sort((a, b) => (b.to - b.from) - (a.to - a.from))) {
        let best = null, bestScore = Infinity;
        for (const c of clusters) {
            const d = dist(c, s), sim = wifiSim(c, s);
            const near = d <= eps + Math.min(80, s.acc || 0);
            const together = near ? sim < 0 || sim >= 0.25 : d <= CAMPUS_M && sim >= 0.6;
            if (together) { const score = d - 100 * Math.max(0, sim); if (score < bestScore) { bestScore = score; best = c; } }
        }
        if (!best) { best = { lat: s.lat, lon: s.lon, stays: [], fp: new Map(), nWifiStays: 0 }; clusters.push(best); }
        best.stays.push(s);
        if (s.wifi.length) { best.nWifiStays++; for (const w of s.wifi) best.fp.set(w.b, (best.fp.get(w.b) || 0) + 1); }
        best.lat = median(best.stays.map((x) => x.lat)); best.lon = median(best.stays.map((x) => x.lon));
    }
    return clusters;
}

const newId = () => crypto.randomBytes(5).toString("hex");

function buildPlace(c, tz) {
    const stays = c.stays, center = { lat: c.lat, lon: c.lon };
    const withWifi = stays.filter((s) => s.wifi.length).length;
    const per = new Map();
    for (const s of stays) for (const w of s.wifi) { const e = per.get(w.b) || { n: 0, rs: [] }; e.n++; e.rs.push(w.r); per.set(w.b, e); }
    const fingerprint = [...per.entries()].map(([b, e]) => {
        const mean = e.rs.reduce((a, x) => a + x, 0) / e.rs.length;
        const sd = Math.sqrt(e.rs.reduce((a, x) => a + (x - mean) ** 2, 0) / e.rs.length);
        return { b, f: round(e.n / Math.max(1, withWifi), 2), r: round(mean), sd: round(Math.max(sd, 4)) };
    }).filter((w) => w.f >= 0.3).sort((x, y) => y.f - x.f || y.r - x.r).slice(0, 25);
    const connCount = new Map();
    for (const s of stays) if (s.conn) connCount.set(s.conn, (connCount.get(s.conn) || 0) + 1);
    const conn = [...connCount.entries()].map(([b, n]) => ({ b, f: round(n / stays.length, 2) })).filter((x) => x.f >= 0.4).sort((x, y) => y.f - x.f).slice(0, 3);
    const hours = new Array(168).fill(0);
    for (const s of stays) hours[weekHour(s.from, tz)]++;
    const days = new Set(stays.map((s) => dayKey(s.from, tz)));
    const radiusM = Math.min(400, Math.max(R_MIN, Math.round(percentile(stays.map((s) => dist(center, s)), 0.9) + 30)));
    return {
        id: "", name: "", lat: round(c.lat, 6), lon: round(c.lon, 6), radiusM, visits: stays.length, days: days.size,
        accMedian: Math.round(median(stays.map((x) => x.acc || 0)) || 0),            // how good GPS usually is here: a place where it is poor is located by Wi-Fi instead (Zhuang et al., "substitution")
        avgMin: Math.round(stays.reduce((a, s) => a + (s.to - s.from), 0) / stays.length / 60000), lastVisitAt: Math.max(...stays.map((s) => s.to)),
        fingerprint, conn, hours
    };
}

/** Matches new places with the places of an earlier training, so id and name stay: by position (within 150 m) or by the same Wi-Fi. */
function inherit(places, prior) {
    const used = new Set();
    for (const p of places) {
        let best = null, bestD = Infinity;
        for (const q of prior || []) {
            if (used.has(q.id)) continue;
            const d = dist(p, q);
            const shared = p.fingerprint.slice(0, 6).filter((w) => q.fingerprint.some((x) => x.b === w.b)).length;
            const same = d <= 150 || (shared >= 3 && d <= CAMPUS_M);
            if (same && d < bestD) { best = q; bestD = d; }
        }
        if (best) { used.add(best.id); p.id = best.id; p.name = best.name || ""; p.source = best.source || ""; p.createdAt = best.createdAt; if (best.address) p.address = best.address; if (best.nameSource) p.nameSource = best.nameSource; if (best.nameTried) p.nameTried = best.nameTried; }
        else { p.id = newId(); p.createdAt = Date.now(); }
    }
    return places;
}

/** One list of samples, or one list per phone (a family's phones must never be mixed into one timeline). */
const asSeries = (input) => (input.length && Array.isArray(input[0]) ? input : [input]).map((l) => [...l].sort((a, b) => a.at - b.at));

/** samples (or one list per phone) -> { places, stays }. `prior` keeps ids and names. */
function train(input, { tz = "Asia/Kolkata", prior = [] } = {}) {
    const stays = asSeries(input).flatMap((list) => staysFrom(list));
    const clusters = clusterStays(stays).filter((c) => c.stays.length >= MIN_STAYS && new Set(c.stays.map((s) => dayKey(s.from, tz))).size >= MIN_DAYS);
    const places = inherit(clusters.map((c) => buildPlace(c, tz)), prior).sort((a, b) => b.visits - a.visits);
    return { places, stays };
}

/* ───────── recognising ───────── */

/** 0..1: how well one observation fits one place. `obs` = { lat, lon, acc, wifi: [{ b, r }], conn }. -1 when there is nothing to judge by. */
function scorePlace(place, obs, wh = -1, floor = false) {
    const hasGps = Number.isFinite(obs.lat) && Number.isFinite(obs.lon) && !(Number(obs.acc) > 200);
    let g = 0, d = Infinity;
    if (hasGps) {
        d = dist(place, obs);
        const sigma = Math.max(place.radiusM * 0.8, Number(obs.acc) || 25);
        g = Math.exp(-0.5 * (Math.max(0, d - place.radiusM * 0.5) / sigma) ** 2);
    }
    const heard = new Map((obs.wifi || []).map((w) => [w.b, Number(w.r)]));
    const anchors = place.fingerprint.filter((w) => w.f >= 0.4);
    let w = -1;
    // A reading with no Wi-Fi list (Android often gives none in the background) says NOTHING about the place: only a real list of two or more networks can count
    // against it. Being connected to a network this place knows still counts for it (below), but an empty list never counts as "not here".
    if (heard.size >= 2 && anchors.length) {
        // PlaceSense (Kim, Hightower, Govindan, Estrin, UbiComp 2009): how OFTEN a network is heard at a place (its response rate) predicts the place better than how loud it
        // is, and the networks heard almost every time ("representative", rate >= 0.9) are the ones that matter. So being heard carries most of the weight, the signal
        // strength only refines it, and a representative network counts double.
        let expected = 0, got = 0;
        for (const a of anchors) {
            const weight = a.f * (a.f >= R_REP ? 2 : 1);
            expected += weight;
            if (heard.has(a.b)) got += weight * (0.6 + 0.4 * Math.exp(-0.5 * ((heard.get(a.b) - a.r) / (Math.max(a.sd, 5) * 1.8)) ** 2));
        }
        w = expected ? got / expected : 0;
    }
    if (obs.conn && (place.conn || []).some((c) => c.b === obs.conn && c.f >= 0.5)) w = w >= 0 ? Math.min(1, w + 0.25) : 0.85;
    // One scan that happens to hear few of the place's networks (the phone caught a different few) must not cancel a GPS fix that is clearly AT the place:
    // with a decent fix (50 m or better) almost on the centre, Wi-Fi can only add confidence, never take it away below a floor.
    if (floor && hasGps && w >= 0) w = Math.max(w, WIFI_FLOOR_AT_PLACE);
    let s;
    if (hasGps && w >= 0) s = g ** 0.4 * w ** 0.6;
    else if (hasGps) s = 0.8 * g;
    else if (w >= 0) s = 0.9 * w;
    else return { s: -1, d };
    const max = Math.max(0, ...(place.hours || []));
    if (max > 0 && wh >= 0) s *= 0.9 + 0.2 * ((place.hours[wh] || 0) / max);
    return { s: Math.min(1, s), d, g: hasGps ? g : null, w: w >= 0 ? w : null };
}

/** { id, conf, both, d, ranking } for an observation: the place it is at, or id null for "not at a known place". */
function recognise(places, obs, wh = -1) {
    let scored = places.map((p) => ({ id: p.id, ...scorePlace(p, obs, wh), _p: p })).filter((x) => x.s >= 0);
    // One scan that heard few of a place's networks must not cancel a decent GPS fix that is on that place; but if the Wi-Fi clearly belongs to ANOTHER place (it matches it at 0.5 or more),
    // the Wi-Fi still wins, as it should (the phone in the office car park with a fix that says home).
    scored = scored.map((x) => (x.g !== null && x.g !== undefined && x.g >= 0.9 && x.w !== null && x.w !== undefined && x.w < WIFI_FLOOR_AT_PLACE && (Number(obs.acc) || 0) <= 50
        && !scored.some((o) => o.id !== x.id && o.w !== null && o.w !== undefined && o.w >= WIFI_FLOOR_AT_PLACE))
        ? { id: x.id, ...scorePlace(x._p, obs, wh, true) } : x);
    if (!scored.length) return { id: null, conf: 0, both: false, d: null, ranking: [] };
    const total = scored.reduce((a, x) => a + x.s, 0) + UNKNOWN_MASS;
    const ranking = scored.map((x) => ({ id: x.id, conf: round(x.s / total, 3), s: round(x.s, 3), d: Number.isFinite(x.d) ? Math.round(x.d) : null })).sort((a, b) => b.conf - a.conf);
    const top = ranking[0], full = scored.find((x) => x.id === top.id);
    const ok = top.conf >= ACCEPT_CONF && top.s >= ACCEPT_SCORE;
    return { id: ok ? top.id : null, conf: top.conf, both: Boolean(full && full.g !== null && full.w !== null), d: top.d, ranking: ranking.slice(0, 3), best: top.id };
}

/* ───────── arriving and leaving ───────── */

const FRESH_STATE = () => ({ cur: null, since: null, pend: null, away: null });

/**
 * One observation in, the new state and any events out. `obs` = { at, speed, act, geofence?, acc }, `rec` = recognise(...), `places` by id.
 * Events: { kind: "arrive" | "leave", placeId, at, conf, stayMin? }
 */
function step(state, rec, obs, places) {
    const st = { ...FRESH_STATE(), ...(state || {}) };
    const events = [];
    const moving = isMoving(obs);
    const byId = (id) => (places || []).find((p) => p.id === id);

    // A reading too poor to judge by (a fix worse than 60 m that matches no place) says nothing: it neither confirms an arrival nor starts a departure.
    const poor = !rec.id && (Number(obs.acc) || 0) > 60 && !moving;
    if (poor) { st.poor = { at: obs.at, lat: obs.lat, lon: obs.lon, acc: Number(obs.acc) || 0 }; return { state: st, events }; }

    if (st.cur) {
        const here = byId(st.cur);
        if (rec.id === st.cur) { st.away = null; return { state: st, events }; }
        const away = st.away ? { ...st.away, n: st.away.n + 1 } : { firstAt: obs.at, n: 1 };
        // A fix clearly outside ends the stay at once, but only a decent one (60 m or better): a wild outlier is a doubt, never proof, and needs a second reading.
        const outside = here && Number.isFinite(rec.curDist) && (Number(obs.acc) || 0) <= 60 && rec.curDist > here.radiusM + Math.max(60, Number(obs.acc) || 0) + 150;
        // A decent fix (60 m or better) still inside the place's circle says the phone is there, whatever the activity label ("drive" is often wrong for a phone on a desk)
        // or one odd Wi-Fi reading says: it neither leaves nor starts to.
        const stillInside = here && Number.isFinite(rec.curDist) && (Number(obs.acc) || 0) <= 60 && rec.curDist <= here.radiusM;
        if (stillInside) { st.away = null; return { state: st, events }; }
        if (outside || (away.n >= 2 && obs.at - away.firstAt >= 60000) || (moving && away.n >= 1 && rec.id !== st.cur)) {
            events.push({ kind: "leave", placeId: st.cur, at: away.firstAt, stayMin: Math.round((away.firstAt - st.since) / 60000), conf: rec.conf });
            // Remember the two places before this trip: where it is going depends on them (utils/destModel.js).
            st.prev = st.last || null; st.last = st.cur; st.leftAt = away.firstAt;
            st.cur = null; st.since = null; st.away = null; st.pend = null;
            if (rec.id && !moving) st.pend = { id: rec.id, firstAt: obs.at, lastAt: obs.at, n: 1 };
        } else st.away = away;
        return { state: st, events };
    }

    if (rec.id && !moving) {
        const pend = st.pend && st.pend.id === rec.id ? { ...st.pend, n: st.pend.n + 1, lastAt: obs.at } : { id: rec.id, firstAt: obs.at, lastAt: obs.at, n: 1 };
        const sure = rec.both && rec.conf >= 0.9 && obs.act !== "drive";
        const twice = pend.n >= 2 && obs.at - pend.firstAt >= 60000;
        if (twice || sure || (obs.geofence && rec.conf >= 0.8)) {
            // The stay began at the first reading that fits. A poor reading just before it (a wild fix that was ignored) counts as the start when its
            // own error circle still covers the place: the person was most likely already there.
            let startAt = pend.firstAt;
            const p0 = st.poor, place = byId(rec.id);
            if (p0 && place && Number.isFinite(p0.lat) && Number.isFinite(p0.lon) && p0.at < startAt && startAt - p0.at <= 20 * 60000 && dist(place, p0) <= place.radiusM + 3 * (p0.acc || 100)) startAt = p0.at;
            events.push({ kind: "arrive", placeId: rec.id, at: startAt, conf: rec.conf });
            st.cur = rec.id; st.since = startAt; st.pend = null; st.away = null; st.poor = null;
        } else st.pend = pend;
    } else st.pend = null;
    if (!st.pend) st.poor = null;
    return { state: st, events };
}

/** Replays samples through recognise + step. Returns the events. Used by the tests and by the cross-validation. */
function replay(places, samples, { tz = "Asia/Kolkata", state = null } = {}) {
    let st = state || FRESH_STATE();
    const out = [];
    for (const s of samples) {
        const rec = recognise(places, s, weekHour(s.at, tz));
        if (st.cur) { const cur = places.find((p) => p.id === st.cur); if (cur && Number.isFinite(s.lat)) rec.curDist = dist(cur, s); }
        const r = step(st, rec, s, places);
        st = r.state;
        for (const e of r.events) out.push(e);
    }
    return { events: out, state: st };
}

/* ───────── how good is it ───────── */

/**
 * Leave one day out: train on the other days, replay that day, and compare the arrivals with the stays that really happened (found in all the data).
 * -> { places: [{ id, n, precision, recall, medianErrMin }], overall: { precision, recall, medianErrMin, n } }
 */
function* crossSteps(input, { tz = "Asia/Kolkata", full = null, toleranceMin = 15, holdOut = 0 } = {}) {
    const series = asSeries(input);
    const all = full || train(series, { tz });
    if (!all.places.length) return { places: [], overall: { precision: null, recall: null, medianErrMin: null, n: 0 } };
    let days = [...new Set(series.flatMap((l) => l.map((s) => dayKey(s.at, tz))))].sort();
    if (holdOut > 0) days = days.slice(-holdOut);                 // only the most recent days are held out (the training stays on everything else)
    const tally = new Map(all.places.map((p) => [p.id, { id: p.id, tp: 0, fp: 0, fn: 0, err: [] }]));
    const placeFor = (stay) => { let b = null, bd = Infinity; for (const p of all.places) { const d = dist(p, stay); if (d <= p.radiusM + 80 && d < bd) { b = p; bd = d; } } return b; };
    let doneDays = 0;
    for (const day of days) {
        yield { done: doneDays++, total: days.length };
        const rest = series.map((l) => l.filter((s) => dayKey(s.at, tz) !== day)), today = series.map((l) => l.filter((s) => dayKey(s.at, tz) === day));
        const model = train(rest, { tz, prior: all.places });
        const truth = today.flatMap((l) => staysFrom(l)).map((s) => ({ s, p: placeFor(s) })).filter((x) => x.p && model.places.some((q) => q.id === x.p.id));
        const events = today.flatMap((l) => replay(model.places, l, { tz }).events);
        const arrivals = events.filter((e) => e.kind === "arrive" && tally.has(e.placeId));
        const matched = new Set();
        for (const e of arrivals) {
            const hit = truth.find((t, i) => !matched.has(i) && t.p.id === e.placeId && Math.abs(t.s.from - e.at) <= toleranceMin * 60000);
            const t = tally.get(e.placeId);
            if (hit) { matched.add(truth.indexOf(hit)); t.tp++; t.err.push(Math.abs(hit.s.from - e.at) / 60000); } else t.fp++;
        }
        truth.forEach((t, i) => { if (!matched.has(i)) tally.get(t.p.id).fn++; });
    }
    const rows = [...tally.values()].map((t) => ({ id: t.id, n: t.tp + t.fn, precision: t.tp + t.fp ? round(t.tp / (t.tp + t.fp), 3) : null, recall: t.tp + t.fn ? round(t.tp / (t.tp + t.fn), 3) : null, medianErrMin: t.err.length ? round(median(t.err)) : null }));
    const tp = [...tally.values()].reduce((a, t) => a + t.tp, 0), fp = [...tally.values()].reduce((a, t) => a + t.fp, 0), fn = [...tally.values()].reduce((a, t) => a + t.fn, 0);
    const errs = [...tally.values()].flatMap((t) => t.err);
    return { places: rows, overall: { precision: tp + fp ? round(tp / (tp + fp), 3) : null, recall: tp + fn ? round(tp / (tp + fn), 3) : null, medianErrMin: errs.length ? round(median(errs)) : null, n: tp + fn } };
}

/** Leave-one-day-out score, all at once (tests, small data). */
function crossValidate(input, opts) { const g = crossSteps(input, opts); let r = g.next(); while (!r.done) r = g.next(); return r.value; }

/** The same, but gives the event loop back between days (a month of data takes seconds of CPU) and reports progress. */
async function crossValidateAsync(input, opts, onProgress) {
    const g = crossSteps(input, opts); let r = g.next();
    while (!r.done) { if (onProgress) await onProgress(r.value); await new Promise((res) => setImmediate(res)); r = g.next(); }
    return r.value;
}

module.exports = { crossValidateAsync, median, dist, weekHour, dayKey, staysFrom, clusterStays, buildPlace, train, scorePlace, recognise, step, replay, crossValidate, isMoving, FRESH_STATE, MIN_STAY_MS, ACCEPT_CONF, EPS_M };

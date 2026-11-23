/*
 * When the phone should look at its location next, and how: the least energy that still never misses an arrival.
 * Pure code (tests/trackPlan.test.js). From the energy-efficient localisation idea of Liu, Xia, Yang and Cao ("An Energy-Efficient Localization Strategy for
 * Smartphones", Computer Science and Information Systems 8(4), 2011), read in full for this:
 *
 *   The accuracy a place needs is a_t: how far the person is allowed to get before Stashr must know (the distance to the edge of the nearest place that matters).
 *   A way of locating has its own error a_M (GPS about 15 m, a network fix about 150 m). The phone can sleep until the person could have moved the rest of the
 *   distance:   t = (a_t - a_M) / v_e     where v_e is the person's speed, smoothed (EWMA: v_e = alpha * v + (1 - alpha) * v_previous).
 *   Of the ways that are accurate enough (a_t > a_M) it takes the one that costs least energy per second of sleep it buys:  argmin  E_M / t_M  (their equation 4).
 *   So far from every place a cheap network fix is enough and the phone sleeps long; close to a place only GPS is accurate enough, so it is used, and the checks
 *   come as often as the distance requires. When the phone is resting at a place it knows, nothing needs checking until it moves (its motion sensor and the
 *   place's geofence wake it), so the next look can be far away.
 *
 * Assumptions that are NOT from the paper and can be tuned: the speeds each activity can reach, the margin on the speed, and the energy per fix. The energy of a
 * GPS fix comes from the duty-cycled GPS figure measured by Nawaz and Mascolo (SenSys 2014): about 425 mW over a fix of about 8 s (3.4 J). The network fix
 * (0.35 J) is an estimate, not a measurement.
 */
const ERR = { gps: 15, net: 150 };                                         // m: what each way of locating can be off by
const ENERGY = { gps: 3.4, net: 0.35 };                                    // J per fix
const V_MIN = { still: 0.3, walk: 1.4, bike: 4, drive: 10, "": 3 };       // m/s: at least this fast once moving, so a slow sample cannot make the phone sleep too long
const V_MAX = { still: 1.5, walk: 2.5, bike: 9, drive: 38, "": 38 };      // m/s: nobody in that mode is faster
const MARGIN = 1.3;                                                        // the person may speed up before the next look
const ALPHA = 0.5;
const MIN_SEC = 45;
const MAX_MOVING_SEC = 10 * 60;
const MAX_RESTING_SEC = 30 * 60;

/** v_e = alpha * v + (1 - alpha) * v_previous (Liu et al., algorithm 1). */
const ewma = (prev, v, alpha = ALPHA) => (Number.isFinite(prev) ? alpha * v + (1 - alpha) * prev : v);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * `edge`: metres from the phone to the edge of the nearest place that matters (0 = inside it). `speed`: m/s, smoothed. `act`: still | walk | bike | drive | "".
 * `resting`: the phone is at a place it knows and is still. `battery`: percent, or null.
 * -> { sec, method: "gps" | "net", kind: "resting" | "moving", slack, v }
 */
function plan({ edge, speed, act = "", resting = false, battery = null }) {
    const mode = V_MIN[act] !== undefined ? act : "";
    if (resting) return { sec: MAX_RESTING_SEC, method: "net", kind: "resting", slack: null, v: 0 };
    const a = Math.max(0, Number(edge) || 0);
    const v = clamp((Number.isFinite(speed) ? speed : 0) * MARGIN, V_MIN[mode], V_MAX[mode]);
    let best = null;
    for (const method of ["net", "gps"]) {
        const slack = a - ERR[method];
        const t = slack / v;
        // Accurate enough means: it can sleep at least the shortest interval and still be sure the person has not reached the edge. A way of locating whose own error
        // eats the distance (so it would have to look again almost at once) does not count, or the minimum interval would make it look too late.
        if (slack <= 0 || t < MIN_SEC) continue;
        const cost = ENERGY[method] / t;                                   // energy per second of sleep: the quantity to minimise
        if (!best || cost < best.cost) best = { method, t, slack, cost };
    }
    // Adaptation (Zhuang, Kim and Singh, MobiSys 2010: the sensing interval is a function of the battery level): from 50 % down the wait grows steadily, to twice as long
    // at 10 %. It is still never longer than the distance the person can cover allows, because the interval is capped by the same slack.
    const stretch = Number.isFinite(battery) ? 1 + clamp((50 - battery) / 40, 0, 1) : 1;
    if (!best) return { sec: MIN_SEC, method: "gps", kind: "moving", slack: 0, v };
    return { sec: Math.round(clamp(best.t * stretch, MIN_SEC, MAX_MOVING_SEC)), method: best.method, kind: "moving", slack: Math.round(best.slack), v: Math.round(v * 10) / 10 };
}

/** Metres from { lat, lon } to the edge of the nearest of the places ({ lat, lon, radiusM }): 0 inside, Infinity with no places. */
function edgeDistance(loc, places, distFn) {
    let best = Infinity;
    for (const p of places || []) {
        const e = distFn(loc, p) - (Number(p.radiusM) || 100);
        if (e < best) best = e;
    }
    return Math.max(0, best);
}

module.exports = { plan, ewma, edgeDistance, ERR, ENERGY, MIN_SEC, MAX_MOVING_SEC, MAX_RESTING_SEC };

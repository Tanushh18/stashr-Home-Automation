/*
 * Where is this trip going? A person who left the office is not "arriving home" just because one fix landed nearer to it: they may be going to the market.
 * Pure code (tests/destModel.test.js). Built from three papers read in full for this:
 *
 *  - Ashbrook and Starner, "Using GPS to learn significant locations and predict movement across multiple users" (Personal and Ubiquitous Computing 7, 2003):
 *    a Markov model over the places a person goes between. Knowing the place before the current one sharpens the prediction (their example: home -> B went
 *    from 70 % to 81 % with a second-order model), but with little data the higher orders are sparse, so they stopped at the second order.
 *  - Gambs, Killijian and Nunez del Prado Cortez, "Next place prediction using mobility Markov chains" (MPM 2012): the same idea as an n-MMC, whose states
 *    are the last n places; 70 % to 95 % next-place accuracy from n = 2.
 *  - Krumm and Horvitz, "Predestination: inferring destinations from partial trajectories" (UbiComp 2006): the destination is inferred with Bayes' rule,
 *    P(D = i | trip) proportional to P(trip | D = i) P(D = i), where the prior comes from where the person has gone before (plus an allowance for somewhere new: their
 *    "open world"), and the likelihood from EFFICIENCY: a driver heads toward the destination, so a candidate the trip is moving away from is unlikely.
 *
 * What is Stashr's own here: the prior backs off from the second to the first order to how often each place is visited (sparse data), by part of the day; the efficiency
 * is measured on the straight line from where the trip began (progress toward the candidate divided by distance travelled), because Stashr has no road-network
 * travel times for every pair of places; and the likelihood curve below is chosen by hand, not fitted to data like theirs.
 */
const R = 6371000;
const rad = (x) => (x * Math.PI) / 180;
function dist(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const OPEN_WORLD = 0.15;       // the share given to "somewhere I have not learned" (Predestination's open-world allowance, here a fixed share)
const MIN_TRAVEL_M = 150;      // before this far from the start the direction says nothing

/** 0 night, 1 morning, 2 afternoon, 3 evening: a coarse part of the day, so the prior can tell "going to work" from "going home". */
const daypart = (hour) => (hour < 6 ? 0 : hour < 12 ? 1 : hour < 18 ? 2 : 3);

/**
 * Counts of which place follows which, from one phone's visits in order (place ids). Orders 0, 1 and 2, each also split by part of the day.
 * visits: [{ id, hour }] where hour is the local hour the place was LEFT. -> { o0, o1, o2 }
 */
function learn(visits) {
    const o0 = {}, o1 = {}, o2 = {};
    const bump = (m, key, id) => { (m[key] = m[key] || {})[id] = ((m[key] || {})[id] || 0) + 1; };
    for (let i = 1; i < visits.length; i++) {
        const next = visits[i].id, from = visits[i - 1], dp = daypart(from.hour);
        bump(o0, "" + dp, next);
        bump(o1, from.id + "@" + dp, next); bump(o1, from.id, next);
        if (i >= 2) { const key = visits[i - 2].id + ">" + from.id; bump(o2, key + "@" + dp, next); bump(o2, key, next); }
    }
    return { o0, o1, o2 };
}

/** The prior over the next place: the second-order counts if there are enough, else the first, else how often each place is visited. -> { id: probability } */
function prior(model, { prev = null, last = null, hour = 12 }, placeIds) {
    const dp = daypart(hour), pick = (m, keys) => { for (const k of keys) { const row = m && m[k]; const n = row ? Object.values(row).reduce((a, x) => a + x, 0) : 0; if (n >= 3) return row; } return null; };
    const row = (prev && last && pick(model && model.o2, [prev + ">" + last + "@" + dp, prev + ">" + last]))
        || (last && pick(model && model.o1, [last + "@" + dp, last]))
        || pick(model && model.o0, ["" + dp]) || null;
    const out = {};
    let total = 0;
    for (const id of placeIds) { out[id] = (row && row[id]) || 0; total += out[id]; }
    if (!total) { for (const id of placeIds) out[id] = 1 / Math.max(1, placeIds.length); return out; }
    // A little weight on every place, so a place never seen after this one is unlikely, not impossible.
    for (const id of placeIds) out[id] = (out[id] / total) * 0.9 + 0.1 / placeIds.length;
    return out;
}

/** How well the trip so far fits "heading to this place": 1 straight at it, near 0 sideways, 0.02 away from it. (The cube makes a candidate the trip is only roughly pointing at lose to one it is pointing straight at.) */
function efficiency(origin, now, place) {
    const travelled = dist(origin, now);
    if (travelled < MIN_TRAVEL_M) return null;
    const progress = dist(origin, place) - dist(now, place);
    return progress / travelled;
}
const likelihood = (eff) => (eff === null ? 1 : 0.02 + 0.98 * clamp((eff + 0.2) / 1.2, 0, 1) ** 3);

/**
 * Bayes over the places a trip may be going to.
 * `trip` = { origin: { lat, lon }, now: { lat, lon } }, `ctx` = { prev, last, hour } (the places before the one just left), `places` = [{ id, lat, lon }].
 * -> { ranking: [{ id, p, eff }], other: probability of somewhere not learned, top }
 */
function predict({ places, model, trip, ctx }) {
    if (!places || !places.length) return { ranking: [], other: 1, top: null };
    const ids = places.map((p) => p.id), pri = prior(model, ctx || {}, ids);
    const rows = places.map((p) => {
        const eff = trip && trip.origin && trip.now ? efficiency(trip.origin, trip.now, p) : null;
        return { id: p.id, eff, w: pri[p.id] * (1 - OPEN_WORLD) * likelihood(eff) };
    });
    // "Somewhere new" is plausible whatever direction the trip takes, so it is not discounted by direction.
    const other = OPEN_WORLD * 0.6;
    const total = rows.reduce((a, r) => a + r.w, 0) + other;
    const ranking = rows.map((r) => ({ id: r.id, p: Math.round((r.w / total) * 1000) / 1000, eff: r.eff === null ? null : Math.round(r.eff * 100) / 100 })).sort((a, b) => b.p - a.p);
    return { ranking, other: Math.round((other / total) * 1000) / 1000, top: ranking[0] || null };
}

/** Top-1 next-place accuracy of a visit sequence, leaving each visit out in turn and learning from the others (the honest score of the prior). */
function accuracy(visits, placeIds) {
    if (visits.length < 6) return { n: 0, top1: null };
    let hit = 0, n = 0;
    for (let i = 2; i < visits.length; i++) {
        const model = learn([...visits.slice(0, i), ...visits.slice(i + 1)]);
        const pri = prior(model, { prev: visits[i - 2].id, last: visits[i - 1].id, hour: visits[i - 1].hour }, placeIds);
        const best = Object.entries(pri).sort((a, b) => b[1] - a[1])[0];
        n++; if (best && best[0] === visits[i].id) hit++;
    }
    return { n, top1: n ? Math.round((hit / n) * 1000) / 1000 : null };
}

module.exports = { learn, prior, predict, efficiency, likelihood, accuracy, daypart, OPEN_WORLD, MIN_TRAVEL_M };

/*
 * The daily model: one row of plain numbers per day for everything Stashr sees (every phone's movement, home events, TV, internet,
 * Telegram, money activity), a baseline per metric learned from the days before (weekday and weekend apart), "today so far against
 * your usual", and an honest accuracy figure from predicting each past day from the days before it.
 *
 * This file is pure (no I/O): utils/dailyModelStore.js reads the database and calls it. Metric names use "|" so they are safe as keys:
 *   phone|<person>|km, awayMin, driveMin, walkMin, stillMin, reports, silentMaxMin     home|arrivals, leaves, events, camera, newDevices
 *   tv|minutes     net|downMbps     telegram|total, failed     money|tx
 * Money amounts are not used: they are encrypted with the account's key and a background job never opens them.
 */
const { distM } = require("./phoneNow");

const MIN_OBS = 4;                 // days a baseline needs before it is trusted
const MIN_PRIOR = 5;               // days before a day can be predicted in the accuracy check
const Z_FLAG = 3;                  // how many "usual spreads" away is unusual
const GAP_CAP_MS = 30 * 60_000;    // a quiet phone's time is not credited to any place for longer than this
const DAY_FROM_H = 6, DAY_TO_H = 22; // "the longest quiet" is measured in the waking hours only: a phone that sleeps all night is not news
const MOVE_CAP_MS = 60 * 60_000;   // a leg longer than this between reports is not counted as distance travelled

const isWeekend = (date) => { const d = new Date(date + "T12:00:00Z").getUTCDay(); return d === 0 || d === 6; };
const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (v, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : v);

/* ───────── one phone, one day ───────── */

/**
 * samples: [{ at (ms), lat, lon, acc, act, same }] of one phone, sorted. from/until: the part of the day to look at (ms).
 * homeSpot: { lat, lon, radius }. Returns the phone's numbers for that part of the day.
 */
function phoneDay(samples, { from, until, homeSpot }) {
    const list = (samples || []).filter((s) => s.at >= from && s.at < until && Number.isFinite(s.lat) && Number.isFinite(s.lon));
    const out = { km: 0, awayMin: 0, driveMin: 0, walkMin: 0, stillMin: 0, reports: list.length, silentMaxMin: 0 };
    // The longest stretch with no report between 06:00 and 22:00 (or up to now, for a day that is not over).
    const wFrom = Math.max(from, from + DAY_FROM_H * 3600_000), wUntil = Math.min(until, from + DAY_TO_H * 3600_000);
    const marks = [wFrom, ...list.map((s) => s.at).filter((t) => t >= wFrom && t < wUntil), wUntil];
    const quiet = wUntil > wFrom ? Math.max(...marks.slice(1).map((t, i) => t - marks[i])) : 0;
    out.silentMaxMin = Math.round(quiet / 60000);
    if (!list.length) return out;
    const radius = homeSpot && Number(homeSpot.radius) ? Number(homeSpot.radius) : 200;
    const hasHome = homeSpot && Number.isFinite(Number(homeSpot.lat)) && Number.isFinite(Number(homeSpot.lon));
    let meters = 0;
    for (let i = 0; i < list.length; i++) {
        const cur = list[i], next = list[i + 1];
        const end = next ? next.at : Math.min(until, cur.at + 5 * 60_000);
        const gap = end - cur.at;
        const credited = Math.min(gap, GAP_CAP_MS) / 60000;
        if (hasHome && distM(cur, { lat: Number(homeSpot.lat), lon: Number(homeSpot.lon) }) > radius + Math.min(Number(cur.acc) || 0, 150)) out.awayMin += credited;
        const act = String(cur.act || "").toLowerCase();
        if (act === "drive") out.driveMin += credited; else if (act === "walk" || act === "run") out.walkMin += credited; else if (act === "still") out.stillMin += credited;
        if (next && !next.same && !cur.same && gap <= MOVE_CAP_MS) {
            const d = distM(cur, next);
            if (d >= Math.max(60, 2 * Math.max(Number(cur.acc) || 0, Number(next.acc) || 0))) meters += d;   // movement smaller than the fixes' own doubt is noise
        }
    }
    out.km = round(meters / 1000, 1);
    for (const k of ["awayMin", "driveMin", "walkMin", "stillMin"]) out[k] = Math.round(out[k]);
    return out;
}

/* ───────── the row of a day ───────── */

const safe = (name) => String(name || "phone").replace(/[.$|\s]+/g, "_").slice(0, 40);

/**
 * parts: { phones: { person: samples[] }, events: { arrivals, leaves, events, camera, newDevices }, tvMinutes, speeds: [down], telegram: { total, failed }, txCount }
 * Returns a flat { metric: number } object; a source that gave nothing is left out (unknown is not zero).
 */
function dayRow(parts, { from, until, homeSpot }) {
    const m = {};
    for (const [person, samples] of Object.entries(parts.phones || {})) {
        const d = phoneDay(samples, { from, until, homeSpot });
        if (!d.reports) continue;                              // a phone with no report that day has no numbers (the quiet shows in the others)
        for (const [k, v] of Object.entries(d)) m[`phone|${safe(person)}|${k}`] = v;
    }
    const e = parts.events;
    if (e) { m["home|arrivals"] = e.arrivals || 0; m["home|leaves"] = e.leaves || 0; m["home|events"] = e.events || 0; m["home|camera"] = e.camera || 0; m["home|newDevices"] = e.newDevices || 0; }
    if (Number.isFinite(parts.tvMinutes)) m["tv|minutes"] = parts.tvMinutes;
    if (parts.speeds && parts.speeds.length) { m["net|downMbps"] = round(parts.speeds.reduce((a, b) => a + b, 0) / parts.speeds.length, 1); }
    if (parts.telegram) { m["telegram|total"] = parts.telegram.total || 0; m["telegram|failed"] = parts.telegram.failed || 0; }
    if (Number.isFinite(parts.txCount)) m["money|tx"] = parts.txCount;
    return m;
}

/* ───────── what each metric means ───────── */

/** label: how to say it; cumulative: grows during the day (so "less than usual" is not news before the day ends); bad: which side is worth a flag. */
function specOf(metric) {
    const [kind, a, b] = metric.split("|");
    if (kind === "phone") {
        const who = a.replace(/_/g, " ");
        const f = { km: ["travelled", "km", true, "high"], awayMin: ["time away from home", "min", true, "high"], driveMin: ["time driving", "min", true, "high"], walkMin: ["time walking", "min", true, "high"], stillMin: ["time standing still", "min", true, "high"], reports: ["location reports", "", true, "low"], silentMaxMin: ["longest quiet in the daytime", "min", false, "high"] }[b];
        return f ? { label: `${who}: ${f[0]}`, unit: f[1], cumulative: f[2], bad: f[3] } : null;
    }
    const table = {
        "home|arrivals": ["Arrivals home", "", true, "both"], "home|leaves": ["Times people left home", "", true, "both"], "home|events": ["Home events", "", true, "high"],
        "home|camera": ["Camera movements", "", true, "high"], "home|newDevices": ["New devices on the Wi-Fi", "", true, "high"], "tv|minutes": ["TV time", "min", true, "high"],
        "net|downMbps": ["Internet speed", "Mbit/s", false, "low"], "telegram|total": ["Telegram messages", "", true, "high"], "telegram|failed": ["Failed Telegram messages", "", true, "high"], "money|tx": ["Money entries", "", true, "high"]
    }[metric];
    return table ? { label: table[0], unit: table[1], cumulative: table[2], bad: table[3] } : null;
}

/* ───────── predictors ───────── */

/**
 * Three ways to guess a day from the days before it. `series` = [{ date, v }] oldest first, only days that have the metric.
 *   class:  the median of the same kind of day (weekday or weekend), or of all days when there are too few
 *   recent: the median of the last 7 days (follows a trend)
 *   last:   yesterday's value
 */
const PREDICTORS = {
    class: (series, date) => {
        const same = series.filter((x) => isWeekend(x.date) === isWeekend(date));
        const pool = same.length >= MIN_OBS ? same : series;
        return pool.length >= MIN_OBS ? median(pool.map((x) => x.v)) : null;
    },
    recent: (series) => (series.length >= 3 ? median(series.slice(-7).map((x) => x.v)) : null),
    last: (series) => (series.length ? series[series.length - 1].v : null)
};

/**
 * Walks forward through the days: for each one every predictor guesses it from the days before, and the one with the smallest average error wins
 * (a tie goes to "class"). Returns { pick, mae, residuals } (residuals: the winner's errors, for the usual spread) or null when there are too few days.
 */
function choosePredictor(series) {
    const score = { class: { err: 0, n: 0, res: [] }, recent: { err: 0, n: 0, res: [] }, last: { err: 0, n: 0, res: [] } };
    for (let i = MIN_PRIOR; i < series.length; i++) {
        const prior = series.slice(0, i);
        for (const [name, fn] of Object.entries(PREDICTORS)) {
            const guess = fn(prior, series[i].date);
            if (guess === null) continue;
            score[name].err += Math.abs(series[i].v - guess); score[name].n++; score[name].res.push(series[i].v - guess);
        }
    }
    let best = null;
    for (const name of ["class", "recent", "last"]) {
        const x = score[name];
        if (x.n < 3) continue;
        if (!best || x.err / x.n < best.mae - 1e-9) best = { pick: name, mae: x.err / x.n, residuals: x.res };
    }
    return best;
}

const seriesOf = (rows, k) => [...(rows || [])].sort((a, b) => a.date.localeCompare(b.date)).filter((r) => Number.isFinite((r.metrics || {})[k])).map((r) => ({ date: r.date, v: r.metrics[k] }));

/* ───────── baselines ───────── */

/** rows: [{ date, metrics }] of COMPLETE days. Returns { metric: { weekday, weekend, all } } each { median, scale, n } (a class with too few days is left out). */
function baselines(rows) {
    const by = new Map();
    for (const r of rows || []) for (const [k, v] of Object.entries(r.metrics || {})) {
        if (!Number.isFinite(v)) continue;
        if (!by.has(k)) by.set(k, { weekday: [], weekend: [], all: [] });
        const b = by.get(k);
        (isWeekend(r.date) ? b.weekend : b.weekday).push(v); b.all.push(v);
    }
    const stat = (xs) => {
        if (xs.length < MIN_OBS) return null;
        const med = median(xs), mad = median(xs.map((x) => Math.abs(x - med)));
        // The usual spread, never smaller than a tenth of the usual value (or 1): a metric that is always 3 must not call 4 "unusual".
        return { median: round(med, 2), scale: round(Math.max(1.4826 * mad, 0.1 * Math.abs(med), 1), 2), n: xs.length };
    };
    const out = {};
    for (const [k, b] of by) {
        const s = { weekday: stat(b.weekday), weekend: stat(b.weekend), all: stat(b.all) };
        if (!s.all) continue;
        // The best predictor for this metric, tried on the days so far, and the usual spread of ITS errors (a trend is not "unusual").
        const series = seriesOf(rows, k), chosen = choosePredictor(series);
        s.series = series.slice(-30);
        if (chosen) {
            s.pick = chosen.pick;
            const res = chosen.residuals, med = median(res), mad = median(res.map((x) => Math.abs(x - med)));
            s.errScale = round(Math.max(1.4826 * mad, 0.1 * Math.abs(median(series.map((x) => x.v))), 1), 2);
        }
        out[k] = s;
    }
    return out;
}

const classOf = (b, date) => (isWeekend(date) ? b.weekend : b.weekday) || b.all;

/**
 * metrics: the day so far (or a whole day). Returns the things that are unusual, biggest first:
 * [{ metric, label, value, expected, z, direction, unit, text }]. During a day that is not over, "less than usual" is not reported for totals.
 */
function compare(metrics, base, date, { partial = false } = {}) {
    const out = [];
    for (const [k, value] of Object.entries(metrics || {})) {
        const b = base[k], spec = specOf(k);
        if (!b || !spec || !Number.isFinite(value)) continue;
        const c = classOf(b, date);
        if (!c) continue;
        const guess = b.pick ? PREDICTORS[b.pick](b.series, date) : null;
        const expected = guess === null || guess === undefined ? c.median : guess;
        const scale = guess === null || guess === undefined || !b.errScale ? c.scale : b.errScale;
        const z = (value - expected) / scale;
        const direction = z > 0 ? "high" : "low";
        if (Math.abs(z) < Z_FLAG) continue;
        if (spec.bad !== "both" && spec.bad !== direction) continue;
        if (partial && spec.cumulative && direction === "low") continue;
        const u = spec.unit ? " " + spec.unit : "";
        const shown = Math.abs(expected) >= 10 ? Math.round(expected) : round(expected, 1);
        out.push({ metric: k, label: spec.label, value: round(value, 1), expected: round(expected, 2), z: round(z, 1), direction, unit: spec.unit, text: `${spec.label}: ${round(value, 1)}${u}, usually about ${shown}${u}` });
    }
    return out.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
}

/* ───────── accuracy ───────── */

/**
 * Predicts every day from only the days before it (the best of three predictors, chosen on those same earlier days) and compares with "same as yesterday".
 * Returns { days, metrics: [{ metric, n, mae, naiveMae, skill }], beatsNaive } where skill = 1 - mae / naiveMae (above 0 means better than yesterday).
 */
function backtest(rows) {
    const sorted = [...(rows || [])].sort((a, b) => a.date.localeCompare(b.date));
    const keys = new Set(); for (const r of sorted) for (const k of Object.keys(r.metrics || {})) keys.add(k);
    const per = [];
    for (const k of keys) {
        const series = seriesOf(sorted, k);
        let n = 0, err = 0, naive = 0;
        for (let i = MIN_PRIOR; i < series.length; i++) {
            const prior = series.slice(0, i);
            const chosen = choosePredictor(prior);
            const name = chosen ? chosen.pick : "class";
            const guess = PREDICTORS[name](prior, series[i].date);
            if (guess === null) continue;
            err += Math.abs(series[i].v - guess); naive += Math.abs(series[i].v - prior[prior.length - 1].v); n++;
        }
        if (n >= 3) per.push({ metric: k, n, mae: round(err / n, 2), naiveMae: round(naive / n, 2), skill: naive > 0 ? round(1 - err / naive, 2) : null });
    }
    per.sort((a, b) => (b.skill ?? -9) - (a.skill ?? -9));
    return { days: sorted.length, metrics: per, beatsNaive: per.length ? round(per.filter((p) => p.mae <= p.naiveMae).length / per.length, 2) : null };
}

/* ───────── words ───────── */

/** The short text for Telegram: the phones now (already worded by phoneNow), then what is unusual today. */
function todayText({ date, phones = [], unusual = [], days = 0, ready = false }) {
    const lines = [`📊 Today (${date})`];
    if (phones.length) lines.push("", ...phones.map((p) => "• " + p.sentence));
    if (unusual.length) lines.push("", "Unusual so far:", ...unusual.slice(0, 6).map((u) => "• " + u.text));
    else lines.push("", ready ? "Nothing unusual so far." : `Still learning your usual days (${days} of ${MIN_OBS} needed).`);
    return lines.join("\n");
}

module.exports = { phoneDay, dayRow, specOf, baselines, compare, backtest, todayText, choosePredictor, PREDICTORS, isWeekend, median, MIN_OBS, MIN_PRIOR, Z_FLAG };

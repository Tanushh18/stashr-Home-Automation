/*
 * How fast a phone's battery goes down, and when it reaches the low level, from its own history (the fix rows in HomeTrainLog: at,
 * battery, charging). Only the times it was NOT charging count, and only short gaps between fixes (a gap of two hours or more says
 * nothing about the drain). Pure (no database): tests/batteryForecast.test.js.
 */
const WINDOW_MS = 3 * 24 * 3600 * 1000;
const MAX_GAP_MS = 2 * 3600 * 1000;
const MIN_SEGMENTS = 6;
const LOW = 10;

const median = (xs) => { const a = [...xs].sort((x, y) => x - y); const n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : null; };

/**
 * points: [{ at (ms), battery (0-100), charging }]. -> { rate (% per hour), hoursToLow, segments } or { rate: null, why } when it cannot tell.
 */
function forecast(points, now = Date.now()) {
    const pts = (points || [])
        .map((p) => ({ at: Number(p && p.at), b: Number(p && p.battery), c: Boolean(p && p.charging) }))
        .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.b) && p.b >= 0 && p.b <= 100 && p.at >= now - WINDOW_MS && p.at <= now)
        .sort((a, b) => a.at - b.at);
    const rates = [];
    for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const dt = b.at - a.at;
        if (a.c || b.c || dt <= 0 || dt > MAX_GAP_MS) continue;
        const drop = a.b - b.b;
        if (drop < 0) continue;                                              // it went up: a charge we did not see; skip
        if (dt < 10 * 60 * 1000) continue;                                   // too short to say anything
        rates.push(drop / (dt / 3600000));
    }
    if (rates.length < MIN_SEGMENTS) return { rate: null, hoursToLow: null, segments: rates.length, why: "needs more time off the charger" };
    const rate = Math.round(median(rates) * 10) / 10;
    const last = pts[pts.length - 1];
    if (!(rate > 0)) return { rate: 0, hoursToLow: null, segments: rates.length, why: "not draining" };
    const hoursToLow = last.c ? null : Math.max(0, Math.round(((last.b - LOW) / rate) * 10) / 10);
    return { rate, hoursToLow, segments: rates.length, why: last.c ? "charging now" : "" };
}

/** The sentence for /models: "drains about 4 % an hour; about 9 h to 10 %". */
function text(f) {
    if (!f || f.rate == null) return f && f.why ? `battery: ${f.why}` : "";
    if (f.rate === 0) return "battery: not draining";
    if (f.hoursToLow == null) return `battery: drains about ${f.rate} % an hour`;
    return `battery: drains about ${f.rate} % an hour; about ${f.hoursToLow} h to ${LOW} %`;
}

module.exports = { forecast, text, LOW, MIN_SEGMENTS };

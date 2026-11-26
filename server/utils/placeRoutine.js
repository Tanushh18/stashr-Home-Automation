/*
 * Routines: for each phone and each place it visits, when the person usually arrives, when they usually leave and how long they stay,
 * weekdays and weekends apart. Learned from the same stays the place model finds (utils/placeModel.js), every night with its training.
 * Pure code (no database, no network): tests/placeRoutine.test.js.
 *
 * Two uses:
 *  - the Places page and /myplaces: "Mukta · Office · weekdays 9:40 to 18:10 · 22 visits";
 *  - the battery: a phone resting at a place it knows, long before the person usually leaves, does not need a look every 30 minutes.
 *    restSleepSec says how long it may sleep. Real movement still wakes it at once (the place's geofence and the motion sensor).
 */
const MIN_DAYS = 3;               // days of visits before a weekday (or weekend) routine is reported
const REST_MIN_DAYS = 5;          // days before the battery relies on it
const LONG_REST_SEC = 60 * 60;    // the longest a resting phone may sleep
const WINDOW_BEFORE_MIN = 30;     // the leave window opens this long (at least) before the usual leave time
const SAFETY_MIN = 10;            // and the phone looks again this long before the window opens

const DAY = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
function parts(ms, tz) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
        .formatToParts(new Date(ms)).filter((x) => x.type !== "literal").map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute), weekend: DAY[p.weekday] >= 5 };
}

const median = (xs) => { const a = [...xs].sort((x, y) => x - y); const n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : null; };
const quantile = (xs, q) => { const a = [...xs].sort((x, y) => x - y); if (!a.length) return null; const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i); return a[lo] + (a[hi] - a[lo]) * (i - lo); };
/** The usual minute and how much it varies (half the range of the middle half of the days). */
const usual = (mins) => ({ at: Math.round(median(mins)), spread: Math.round(((quantile(mins, 0.75) - quantile(mins, 0.25)) / 2) || 0) });

/**
 * stays: [{ phone, place, from, to }] (ms; place is a place id). Returns { [phone]: { [place]: routine } } where routine is
 * { visits, days, totalMin, avgMin, firstAt, lastAt, weekday: part | null, weekend: part | null } and part is
 * { days, arrive: { at, spread }, leave: { at, spread }, stayMin } (minutes after midnight; a leave after midnight counts past 1440).
 * Per day, the FIRST arrival and the LAST leave count (a short trip out in between is not the day's routine).
 */
function routinesFor(stays, tz = "Asia/Kolkata") {
    const out = {};
    const byKey = new Map();
    for (const s of stays || []) {
        if (!s || !s.phone || !s.place || !(s.to > s.from)) continue;
        const k = `${s.phone}|${s.place}`;
        if (!byKey.has(k)) byKey.set(k, { phone: String(s.phone), place: String(s.place), stays: [] });
        byKey.get(k).stays.push(s);
    }
    for (const { phone, place, stays: list } of byKey.values()) {
        const days = new Map();                                    // date -> { weekend, arrive, leave, minutes }
        for (const s of list.sort((a, b) => a.from - b.from)) {
            const a = parts(s.from, tz), b = parts(s.to, tz);
            const leave = b.date === a.date ? b.minutes : 1440 + b.minutes;       // past midnight: counted on the day it began
            const d = days.get(a.date) || { weekend: a.weekend, arrive: a.minutes, leave, minutes: 0 };
            d.leave = Math.max(d.leave, leave);
            d.minutes += Math.round((s.to - s.from) / 60000);
            days.set(a.date, d);
        }
        const rows = [...days.values()];
        const part = (weekend) => {
            const r = rows.filter((x) => x.weekend === weekend);
            if (r.length < MIN_DAYS) return null;
            return { days: r.length, arrive: usual(r.map((x) => x.arrive)), leave: usual(r.map((x) => x.leave)), stayMin: Math.round(median(r.map((x) => x.minutes))) };
        };
        const total = list.reduce((a, s) => a + Math.round((s.to - s.from) / 60000), 0);
        (out[phone] = out[phone] || {})[place] = {
            visits: list.length, days: days.size, totalMin: total, avgMin: Math.round(total / list.length),
            firstAt: Math.min(...list.map((s) => s.from)), lastAt: Math.max(...list.map((s) => s.to)),
            weekday: part(false), weekend: part(true)
        };
    }
    return out;
}

/**
 * How long a phone that is resting at a place may sleep, from the routine of this person at this place.
 * Long before the usual leave time: until shortly before the window in which they usually leave opens (at most an hour).
 * Inside that window, or without a reliable routine: null, and the normal plan applies. Never shorter than the normal plan: a caller only lengthens with it.
 */
function restSleepSec(routine, now, tz = "Asia/Kolkata") {
    if (!routine) return null;
    const p = parts(now, tz);
    const part = p.weekend ? routine.weekend : routine.weekday;
    if (!part || part.days < REST_MIN_DAYS || !part.leave) return null;
    const open = part.leave.at - Math.max(WINDOW_BEFORE_MIN, 2 * part.leave.spread);       // minutes after midnight when the leave window opens
    const wait = open - p.minutes - SAFETY_MIN;                                            // minutes it may sleep
    if (wait < 15) return null;
    return { sec: Math.min(LONG_REST_SEC, Math.round(wait * 60)), why: "usual leave time not near" };
}

const hhmm = (m) => { const x = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };

/** "weekdays 09:40 to 18:10 · weekends 11:00 to 13:30", or "" when no routine is known yet. */
function routineText(r) {
    if (!r) return "";
    const one = (label, p) => (p ? `${label} ${hhmm(p.arrive.at)} to ${hhmm(p.leave.at)}` : "");
    return [one("weekdays", r.weekday), one("weekends", r.weekend)].filter(Boolean).join(" · ");
}

module.exports = { routinesFor, restSleepSec, routineText, hhmm, parts, MIN_DAYS, REST_MIN_DAYS, LONG_REST_SEC };

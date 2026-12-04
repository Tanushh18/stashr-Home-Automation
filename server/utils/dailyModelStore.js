/*
 * The daily model's database side (the maths is in utils/dailyModel.js): collects a day's numbers from what Stashr already keeps, stores one
 * row per day, learns the baselines from the finished days, and answers "where is each phone, what is it doing, and what is unusual today".
 */
const HomeDevice = require("../models/homeDevice");
const HomeEvent = require("../models/homeEvent");
const HomeSettings = require("../models/homeSettings");
const HomeSpeed = require("../models/homeSpeed");
const PlaceSample = require("../models/placeSample");
const LearnedPlace = require("../models/learnedPlace");
const TelegramNotification = require("../models/TelegramNotification");
const ExpenseTx = require("../models/expenseTx");
const DailyStat = require("../models/dailyStat");
const dm = require("./dailyModel");
const { phoneNow } = require("./phoneNow");

const DAY_MS = 86400000;
const KEEP_DAYS = 400;
const HISTORY_DAYS = 30;           // how far back a first run looks (the sources keep 60 to 120 days)
const ROW_VERSION = 2;             // 2: a source counts only from its first record (before it, 0 meant "not kept"); older rows are made again

/** The household's date (YYYY-MM-DD) of a moment, and the moment a date starts, in a time zone. */
function dateOf(ms, tz) { return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms)); }
function dayStartMs(date, tz) {
    const [y, m, d] = date.split("-").map(Number);
    const guess = Date.UTC(y, m - 1, d);
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
    const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    return guess - (local - guess);
}
const addDays = (date, n) => { const d = new Date(date + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** One day's numbers. `until` cuts a day that is not over (the day so far). */
async function collectDay(owner, date, { settings, tz, now = Date.now() }) {
    const from = dayStartMs(date, tz), end = dayStartMs(addDays(date, 1), tz), until = Math.min(end, now);
    if (until <= from) return {};
    const range = { $gte: new Date(from), $lt: new Date(until) };
    const phones = await HomeDevice.find({ owner, kind: "phone" }).select("person name").lean();
    const personOf = new Map(phones.map((p) => [String(p._id), String(p.person || p.name || "phone")]));
    const samples = await PlaceSample.find({ owner, at: range }).sort({ at: 1 }).select("phone at lat lon acc act same").lean();
    const byPerson = {};
    for (const s of samples) {
        const person = personOf.get(String(s.phone)) || "phone";
        (byPerson[person] || (byPerson[person] = [])).push({ at: new Date(s.at).getTime(), lat: s.lat, lon: s.lon, acc: s.acc, act: s.act, same: s.same });
    }
    for (const list of Object.values(byPerson)) list.sort((a, b) => a.at - b.at);
    // A source only counts for a day on or after its first record: before that "0" would mean "not kept", and zeros would teach the model a false usual.
    const firstEvent = await HomeEvent.findOne({ owner }).sort({ at: 1 }).select("at").lean();
    const kinds = firstEvent && new Date(firstEvent.at).getTime() < until ? await HomeEvent.aggregate([{ $match: { owner, at: range } }, { $group: { _id: "$kind", n: { $sum: 1 } } }]) : null;
    const n = (k) => (kinds.find((x) => x._id === k) || { n: 0 }).n;
    const events = kinds ? { arrivals: n("presence_home"), leaves: n("presence_away"), events: kinds.reduce((a, x) => a + x.n, 0), camera: n("camera"), newDevices: n("lan_new") } : undefined;
    const usage = (settings.usage || {})[date];
    const speeds = (await HomeSpeed.find({ owner, at: range }).select("down").lean()).map((s) => s.down).filter(Number.isFinite);
    const firstNote = await TelegramNotification.findOne({ owner }).sort({ createdAt: 1 }).select("createdAt").lean();
    const noteKnown = Boolean(firstNote) && new Date(firstNote.createdAt).getTime() < until;
    const total = noteKnown ? await TelegramNotification.countDocuments({ owner, createdAt: range }) : 0;
    const failed = total ? await TelegramNotification.countDocuments({ owner, createdAt: range, status: "failed" }) : 0;
    // Money: only how many entries, never the amounts (those are encrypted with the account's key). Left out for an account that has no entries at all.
    const hasMoney = await ExpenseTx.exists({ owner });
    const txCount = hasMoney ? await ExpenseTx.countDocuments({ owner, date }) : undefined;
    // A day Stashr kept nothing for is unknown, not a quiet day of zeros: no row (zeros would teach the model a false "usual").
    const evidence = samples.length > 0 || (events && events.events > 0) || Boolean(usage) || speeds.length > 0 || total > 0 || (txCount || 0) > 0;
    if (!evidence) return {};
    return dm.dayRow({ phones: byPerson, events, tvMinutes: usage && Number.isFinite(usage.minutes) ? usage.minutes : undefined, speeds, telegram: noteKnown ? { total, failed } : undefined, txCount }, { from, until, homeSpot: settings.homeSpot });
}

async function saveDay(owner, date, metrics, complete, now) {
    await DailyStat.updateOne({ owner, date }, { $set: { metrics, complete, v: ROW_VERSION, updatedAt: new Date(now), expireAt: new Date(now + KEEP_DAYS * DAY_MS) } }, { upsert: true });
}

/** Stores every finished day of the last `days` that has no complete row yet. Returns how many were stored. */
async function ensureHistory(owner, { settings, tz, now = Date.now(), days = HISTORY_DAYS } = {}) {
    const today = dateOf(now, tz);
    const have = new Set((await DailyStat.find({ owner, complete: true, v: { $gte: ROW_VERSION } }).select("date").lean()).map((r) => r.date));
    let stored = 0;
    for (let i = days; i >= 1; i--) {
        const date = addDays(today, -i);
        if (have.has(date)) continue;
        const metrics = await collectDay(owner, date, { settings, tz, now });
        if (!Object.keys(metrics).length) { await DailyStat.deleteOne({ owner, date, complete: true, v: { $lt: ROW_VERSION } }); continue; }   // nothing was kept for that day: no row (an old row made by older rules goes)
        await saveDay(owner, date, metrics, true, now);
        stored++;
    }
    return stored;
}

async function finishedRows(owner, limit = 120) {
    return (await DailyStat.find({ owner, complete: true, v: { $gte: ROW_VERSION } }).sort({ date: -1 }).limit(limit).lean()).reverse().map((r) => ({ date: r.date, metrics: r.metrics || {} }));
}

/** Where each phone is and what it is doing now (named places included). */
async function phonesNow(owner, { settings, tz, now = Date.now() } = {}) {
    const phones = await HomeDevice.find({ owner, kind: "phone" }).lean();
    const learned = await LearnedPlace.findOne({ owner }).select("places").lean();
    const places = ((learned && learned.places) || []).map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, radiusM: p.radiusM }));
    return phones.map((p) => ({ ...phoneNow({ phone: p, homeSpot: settings.homeSpot, places, now, tz }), name: String(p.name || "") }));
}

/** Everything for the page and for Telegram: the phones now, today so far against the usual, and how good the model's guesses are. */
async function overview(owner, { now = Date.now() } = {}) {
    const settings = await require("./homeAutomation").settingsOf(owner);
    const tz = settings.timezone || "Asia/Kolkata";
    const date = dateOf(now, tz);
    await ensureHistory(owner, { settings, tz, now });
    const rows = await finishedRows(owner);
    const base = dm.baselines(rows);
    const metrics = await collectDay(owner, date, { settings, tz, now });
    return {
        date, tz, days: rows.length, ready: rows.length >= dm.MIN_OBS,
        phones: await phonesNow(owner, { settings, tz, now }),
        metrics, unusual: dm.compare(metrics, base, date, { partial: true }),
        accuracy: dm.backtest(rows)
    };
}

/** "Train" now: re-reads the finished days and returns what was learned. */
async function train(owner, { now = Date.now() } = {}) {
    const settings = await require("./homeAutomation").settingsOf(owner);
    const tz = settings.timezone || "Asia/Kolkata";
    const stored = await ensureHistory(owner, { settings, tz, now });
    const rows = await finishedRows(owner);
    return { stored, days: rows.length, ready: rows.length >= dm.MIN_OBS, metrics: Object.keys(dm.baselines(rows)).length, accuracy: dm.backtest(rows) };
}

/**
 * Every minute (from the home sweep). Just after midnight yesterday is closed with its final numbers; at 21:00 one short note goes out
 * if something is unusual (at most one a day, never when the model is still learning).
 */
async function tickAll(now = Date.now()) {
    const automation = require("./homeAutomation");
    for (const owner of await HomeDevice.distinct("owner")) {
        try {
            const settings = await automation.settingsOf(owner);
            const tz = settings.timezone || "Asia/Kolkata";
            const local = automation.localParts(now, tz);
            if (local.minutes >= 5 && local.minutes < 15 && await automation.claim(`daily-close:${owner}:${local.date}`)) await ensureHistory(owner, { settings, tz, now });
            if (local.minutes >= 21 * 60 && local.minutes < 21 * 60 + 10 && await automation.claim(`daily-note:${owner}:${local.date}`)) {
                const o = await overview(owner, { now });
                if (o.ready && o.unusual.length) await automation.sendTelegram(owner, dm.todayText({ date: o.date, phones: [], unusual: o.unusual, days: o.days, ready: o.ready }), { dedupeKey: `daily:${o.date}` });
            }
        } catch (e) { console.log("[daily] failed:", e.message); }
    }
}

module.exports = { collectDay, ensureHistory, overview, train, phonesNow, tickAll, dateOf, dayStartMs, addDays };

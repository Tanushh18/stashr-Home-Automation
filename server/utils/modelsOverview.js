/*
 * What Stashr has learned, for people to read: every place grouped by the phone that goes there (the Places page and /myplaces), and
 * how much each model has learned (/models). The learning itself is in placeModel / placeLearn / placeRoutine / dailyModel / homeHabits.
 * The text builders are pure (tests/modelsOverview.test.js); the two readers use the database.
 */
const routine = require("./placeRoutine");
const modelUse = require("./modelUse");

const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const pct = (v) => (v == null || !Number.isFinite(Number(v)) ? "—" : Math.round(Number(v) * 100) + "%");
const hours = (min) => (min >= 120 ? `${Math.round(min / 60)} h` : `${Math.round(min)} min`);
const ago = (ms, now) => { if (!ms) return "never"; const m = Math.max(0, Math.round((now - ms) / 60000)); return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

/**
 * Pure. doc: the LearnedPlace document ({ places, routines, phones }), phones: HomeDevice rows (kind "phone").
 * -> [{ phoneId, person, device, lastSeen, places: [{ id, name, address, lat, lon, ... routine }] }], one entry per phone, its places most visited first.
 */
function groupByPhone(doc, phones) {
    const places = (doc && doc.places) || [];
    const routines = (doc && doc.routines) || {};
    const here = (doc && doc.phones) || {};
    return (phones || []).map((ph) => {
        const id = String(ph._id);
        const mine = routines[id] || {};
        const list = Object.entries(mine).map(([placeId, r]) => {
            const p = places.find((x) => x.id === placeId);
            if (!p) return null;
            return {
                id: p.id, name: p.name || "", address: p.address || "", nameSource: p.nameSource || (p.source === "user" ? "you" : p.source || ""),
                lat: p.lat, lon: p.lon, radiusM: p.radiusM, visits: r.visits, days: r.days, totalMin: r.totalMin, avgMin: r.avgMin, lastAt: r.lastAt,
                weekday: r.weekday || null, weekend: r.weekend || null, usually: routine.routineText(r), here: Boolean(here[id] && here[id].cur === p.id)
            };
        }).filter(Boolean).sort((a, b) => b.visits - a.visits);
        return { phoneId: id, person: String(ph.person || ph.name || "Phone"), device: String(ph.name || ""), lastSeen: ph.lastSeen ? new Date(ph.lastSeen).getTime() : null, places: list };
    });
}

/** The Telegram text of /myplaces: one block per phone, a few lines per place. */
function placesText(groups, { now = Date.now(), pending = false } = {}) {
    if (!groups.length) return "No family phones are paired yet.";
    const lines = ["📍 <b>Places by phone</b>"];
    for (const g of groups) {
        lines.push("", `📱 <b>${esc(g.person)}</b> · ${g.places.length} place${g.places.length === 1 ? "" : "s"}`);
        if (!g.places.length) { lines.push(pending ? "   Routines appear after tonight's training." : "   No place learned for this phone yet."); continue; }
        for (const p of g.places.slice(0, 8)) {
            const title = p.name || (p.address ? p.address : `${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}`);
            lines.push(`${p.here ? "🟢" : "▫️"} <b>${esc(title)}</b>${p.name && p.address ? ` <i>· ${esc(p.address)}</i>` : ""}`);
            lines.push(`      ${p.visits} visit${p.visits === 1 ? "" : "s"} on ${p.days} day${p.days === 1 ? "" : "s"} · usually ${hours(p.avgMin)}${p.usually ? ` · ${esc(p.usually)}` : ""} · last ${esc(ago(p.lastAt, now))}`);
        }
        if (g.places.length > 8) lines.push(`      … and ${g.places.length - 8} more on the website`);
    }
    return lines.join("\n");
}

/**
 * Pure. s: the numbers collected by modelStatus. -> Telegram HTML. One short block per model: what it has, whether it is ready, how good it is.
 */
function statusText(s, now = Date.now()) {
    const L = ["🧠 <b>What Stashr has learned</b>"];
    const p = s.places;
    L.push("", `📍 <b>Places</b> · ${p.places ? "ready" : "still learning"}`);
    L.push(`   ${p.places} place${p.places === 1 ? "" : "s"} (${p.named} named) from ${Number(p.samples).toLocaleString("en-IN")} saved points${p.sinceDays != null ? ` over ${p.sinceDays} days` : ""}`);
    L.push(p.trainedAt ? `   trained ${ago(p.trainedAt, now)} · arrivals found ${pct(p.recall)} · correct ${pct(p.precision)}${p.nextPlace != null ? ` · next place guessed ${pct(p.nextPlace)}` : ""}` : "   not trained yet: it needs a few days of normal movement (3 stays on 2 days to make a place)");
    L.push("", `🗓 <b>Routines</b> · ${s.routines.count ? "learning" : "waiting for places"}`);
    L.push(s.routines.count ? `   ${s.routines.count} usual pattern${s.routines.count === 1 ? "" : "s"} across ${s.routines.phones} phone${s.routines.phones === 1 ? "" : "s"}; ${s.routines.reliable} firm enough to save battery` : "   none yet: it needs 3 visits of the same kind (weekday or weekend) to a place");
    L.push("", `📊 <b>Daily model</b> · ${s.daily.ready ? "ready" : "learning"}`);
    L.push(`   ${s.daily.days} finished day${s.daily.days === 1 ? "" : "s"} (it trusts a usual day after ${s.daily.needed})${s.daily.beatsNaive != null ? ` · beats "same as yesterday" on ${pct(s.daily.beatsNaive)} of numbers` : ""}`);
    L.push("", `⏰ <b>Habits</b> · ${s.habits.people ? "ready" : "learning"}`);
    L.push(s.habits.people ? `   usual leave and arrive times known for ${s.habits.people} ${s.habits.people === 1 ? "person" : "people"}` : "   none yet: it needs 5 days that agree");
    L.push("", `🚗 <b>Trips</b>`);
    L.push(`   arrival time and destination guesses learn from every finished trip (${s.trips} logged)`);
    L.push("", `🏠 <b>Rooms</b> · ${s.rooms ? "trained" : "not trained"}`);
    L.push(s.rooms ? `   ${s.rooms} labelled scans` : "   stand in a room and tap “main yahan hoon” in Stashr Home to teach it");
    // Is it really used? What each model's answers decided in the last week (utils/modelUse.js).
    const u = modelUse.usageLines(s.use, 7);
    L.push("", "✅ <b>Is it really working?</b> (last 7 days)");
    if (u.used) for (const l of u.lines) L.push("   " + l);
    else L.push("   No decision has used a model yet. They start being used as soon as places are learned (about a week of normal days).");
    L.push("", "The place model trains again every night at 03:00; routines and place names are refreshed with it. A short report comes at 8 am when something changed.");
    return L.join("\n");
}

/** Reads every phone's places, grouped by phone. */
async function placesByPhone(owner) {
    const LearnedPlace = require("../models/learnedPlace"), HomeDevice = require("../models/homeDevice");
    const [doc, phones] = await Promise.all([LearnedPlace.findOne({ owner }).lean(), HomeDevice.find({ owner, kind: "phone" }).select("name person lastSeen").lean()]);
    const groups = groupByPhone(doc, phones);
    return { phones: groups, trainedAt: doc && doc.trainedAt ? new Date(doc.trainedAt).getTime() : null, pending: Boolean(doc && (doc.places || []).length && !Object.keys(doc.routines || {}).length), places: ((doc && doc.places) || []).length };
}

/** Reads how much each model has learned. */
async function modelStatus(owner, now = Date.now()) {
    const LearnedPlace = require("../models/learnedPlace"), PlaceSample = require("../models/placeSample"), DailyStat = require("../models/dailyStat");
    const HomeEvent = require("../models/homeEvent"), HomeRoomSample = require("../models/homeRoomSample"), HomeTrainLog = require("../models/homeTrainLog");
    const dm = require("./dailyModel"), habits = require("./homeHabits"), automation = require("./homeAutomation");
    const settings = await automation.settingsOf(owner);
    const tz = settings.timezone || "Asia/Kolkata";
    const [doc, samples, oldest, rows, events, rooms, trips] = await Promise.all([
        LearnedPlace.findOne({ owner }).lean(), PlaceSample.countDocuments({ owner }), PlaceSample.findOne({ owner }).sort({ at: 1 }).select("at").lean(),
        DailyStat.find({ owner, complete: true }).sort({ date: 1 }).select("date metrics").lean(),
        HomeEvent.find({ owner, kind: { $in: ["presence_away", "presence_home"] }, person: { $ne: "" }, at: { $gte: new Date(now - habits.WINDOW_DAYS * 86400000) } }).select("person kind at").lean(),
        HomeRoomSample.countDocuments({ owner }), HomeTrainLog.countDocuments({ owner, kind: { $in: ["trip", "arrival_check"] } })
    ]);
    const acc = (doc && doc.accuracy) || {}, places = (doc && doc.places) || [];
    const routines = (doc && doc.routines) || {};
    let count = 0, reliable = 0;
    for (const perPlace of Object.values(routines)) for (const r of Object.values(perPlace)) { count += (r.weekday ? 1 : 0) + (r.weekend ? 1 : 0); if ((r.weekday && r.weekday.days >= routine.REST_MIN_DAYS) || (r.weekend && r.weekend.days >= routine.REST_MIN_DAYS)) reliable++; }
    const learned = habits.learn(events.map((e) => ({ person: e.person, kind: e.kind, at: new Date(e.at).getTime() })), (ms) => automation.localParts(ms, tz), now);
    const bt = dm.backtest(rows.map((r) => ({ date: r.date, metrics: r.metrics })));
    return {
        places: {
            places: places.length, named: places.filter((p) => p.name).length, samples, sinceDays: oldest ? Math.max(1, Math.round((now - new Date(oldest.at).getTime()) / 86400000)) : null,
            trainedAt: doc && doc.trainedAt ? new Date(doc.trainedAt).getTime() : null, recall: acc.overall ? acc.overall.recall : null, precision: acc.overall ? acc.overall.precision : null,
            nextPlace: acc.nextPlace && acc.nextPlace.n ? acc.nextPlace.top1 : null
        },
        routines: { count, phones: Object.keys(routines).length, reliable },
        daily: { days: rows.length, needed: dm.MIN_OBS, ready: rows.length >= dm.MIN_OBS, beatsNaive: bt.beatsNaive },
        habits: { people: Object.keys(learned).length },
        rooms, trips,
        use: (await modelUse.summary(owner, 7, now)).totals
    };
}

/** The last nightly report and the "is it really working?" block: what the models told you and whether they are used. */
async function insightsText(owner, now = Date.now()) {
    const LearnedPlace = require("../models/learnedPlace");
    const doc = await LearnedPlace.findOne({ owner }).select("insights trainedAt").lean();
    const ins = doc && doc.insights && doc.insights.text ? doc.insights : null;
    const used = modelUse.usageLines((await modelUse.summary(owner, 7, now)).totals, 7);
    const head = ins ? ins.text : "🌙 <b>No report yet</b>\nThe first one comes after the first night's training (03:00), once there are a few days of movement to learn from.";
    const tail = used.used ? "\n\n✅ <b>Is it really working?</b> (last 7 days)\n" + used.lines.join("\n") : "\n\n✅ <b>Is it really working?</b>\nNo decision has used a model yet.";
    return head + tail + (ins ? `\n\n<i>Report made ${esc(ago(ins.at, now))}.</i>` : "");
}

module.exports = { groupByPhone, placesText, statusText, placesByPhone, modelStatus, insightsText };

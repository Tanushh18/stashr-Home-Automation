/**
 * The Reminders page's two read-only views.
 *
 *   board(owner)  every reminder Stashr sends for this account, in one list: your own reminders and tasks, the bill and
 *                 vehicle reminders to the WhatsApp group, the place automations ("reached office"), and leads sent on
 *                 WhatsApp. For each: who gets it, how many times it went, when it went last, and what is still to go.
 *   live(owner)   the live queue: what is on the tablet right now, what is waiting for its turn, and why.
 *
 * Never sends, claims or changes anything.
 */
const Reminder = require("../models/reminder");
const WaSend = require("../models/waSend");
const Bill = require("../models/bill");
const BillSettings = require("../models/billSettings");
const Vehicle = require("../models/vehicle");
const HomeSettings = require("../models/homeSettings");
const HomeEvent = require("../models/homeEvent");
const bills = require("./bills");
const vehicles = require("./vehicles");
const { pendingOf } = require("./pendingQueue");
const { keyFor } = require("./billsWhatsapp");

const DAY = 24 * 3600 * 1000;
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const paperName = (d) => d.label || vehicles.DOC_TYPES[d.type] || "Paper";
const keyLabel = (k) => (k === "over" ? "after the due day" : k === "0" ? "on the day" : `${k} day${k === "1" ? "" : "s"} before`);
const { reminderTypeOf } = require("./reminderKind");

/** The group reminder steps (days before) still to go for something due in `left` days (see billsWhatsapp.keyFor). */
function stepsToGo(left, days, sent) {
    const done = new Set(sent || []);
    if (left < 0) return done.has("over") ? [] : ["over"];
    const now = keyFor(left, days);                                  // the step whose window it is in today
    const keys = [...days].sort((a, b) => b - a).filter((d) => now === "" || d <= Number(now)).map(String);
    return keys.filter((k) => !done.has(k));
}

async function own(owner) {
    const rows = await Reminder.find({ owner, status: { $nin: ["draft"] } }).sort({ dueAt: 1 }).limit(300).lean();
    return rows.map((r) => ({
        source: r.kind === "task" ? "task" : "reminder", reminderType: reminderTypeOf(r), id: String(r._id), title: r.title || r.text.slice(0, 80), to: r.name,
        channel: r.contact === "tanush" ? "Telegram" : r.contact === "wethree" ? "WhatsApp group" : "normal WhatsApp",
        sentCount: r.sentCount || (r.status === "sent" ? 1 : 0), lastSentAt: r.lastSentAt || r.sentAt || null,
        next: ["scheduled", "sending"].includes(r.status) ? r.dueAt : null, repeatDays: r.repeatDays || 0,
        toGo: ["scheduled", "sending"].includes(r.status) ? [r.repeatDays ? `every ${r.repeatDays} day${r.repeatDays === 1 ? "" : "s"}` : "once"] : [],
        status: r.status, lead: r.leadId ? { id: String(r.leadId), name: r.leadName, phone: r.leadPhone } : null,
        leads: require("./reminders").storedLeads(r).map((l) => ({ id: String(l._id), name: l.name, phone: l.phone, sourceType: l.sourceType || "" })), error: r.error || ""
    }));
}

async function billRows(owner, today) {
    const set = await BillSettings.findOne({ owner }).lean();
    const days = set && set.days && set.days.length ? set.days : [3, 1, 0];
    const list = await Bill.find({ owner, $or: [{ status: "unpaid" }, { "waSent.0": { $exists: true } }] }).sort({ dueDate: 1 }).limit(200).lean();
    return list.map((b) => {
        const left = bills.daysBetween(today, b.dueDate);
        const unpaid = b.status === "unpaid";
        return {
            source: "bill", id: String(b._id), title: b.name, to: (set && set.group) || "no group set", channel: "WhatsApp group",
            sentCount: (b.waSent || []).length, sent: (b.waSent || []).map(keyLabel), lastSentAt: null,
            next: unpaid ? b.dueDate : null, toGo: unpaid && set && set.group ? stepsToGo(left, days, b.waSent).map(keyLabel) : [],
            status: unpaid ? (left < 0 ? "overdue" : "unpaid") : b.status, telegramToday: b.notifiedDay === today
        };
    });
}

async function vehicleRows(owner, today) {
    const set = await require("./vehiclesWhatsapp").settingsOf(owner);
    const out = [];
    for (const v of await Vehicle.find({ owner }).lean()) for (const d of (v.docs || []).filter((x) => x.expiresOn)) {
        const left = bills.daysBetween(today, d.expiresOn);
        out.push({
            source: "vehicle", id: `${v._id}:${d._id || d.type}`, title: `${v.name} · ${paperName(d)}`, to: set.group || "no group set", channel: "WhatsApp group",
            sentCount: (d.waSent || []).length + (d.notified || []).length, sent: (d.waSent || []).map(keyLabel), telegram: (d.notified || []).length,
            next: d.expiresOn, toGo: set.group ? stepsToGo(left, set.days, d.waSent).map(keyLabel) : [], status: left < 0 ? "expired" : "active"
        });
    }
    return out.sort((a, b) => String(a.next).localeCompare(String(b.next)));
}

async function placeRows(owner, now) {
    const s = await HomeSettings.findOne({ owner }).select("places").lean();
    const out = [];
    const since = new Date(now - 60 * DAY);
    for (const p of (s && s.places) || []) {
        if (!p || !p.name) continue;
        const match = { owner, kind: "place", at: { $gte: since }, text: new RegExp(`(reached|left) ${escapeRe(p.name)}:`) };
        const [count, last] = await Promise.all([HomeEvent.countDocuments(match), HomeEvent.findOne(match).sort({ at: -1 }).select("at text").lean()]);
        const texts = [p.arriveText && `arrive: “${p.arriveText}”`, p.leaveText && `leave: “${p.leaveText}”`].filter(Boolean);
        out.push({
            source: "place", id: String(p.id || p.name), title: `${p.name} automation`, to: p.group || "no group set", channel: "WhatsApp group",
            sentCount: count, lastSentAt: last ? last.at : null, lastText: last ? last.text : "", detail: texts.join(" · "),
            next: null, toGo: p.pending && p.pending.state ? [`${p.pending.state === "in" ? "arrive" : "leave"} message waiting for the tablet`] : [],
            status: p.enabled === false ? "off" : "on"
        });
    }
    return out;
}

async function placeReminderRows(owner) {
    const PlaceReminder = require("../models/placeReminder");
    const rows = await PlaceReminder.find({ owner, status: { $ne: "cancelled" } }).sort({ createdAt: -1 }).limit(50).lean();
    return rows.map((r) => ({
        source: "place-reminder", id: String(r._id), title: r.text, to: r.person || "anyone", channel: "Telegram",
        detail: `when ${r.person || "anyone"} ${r.event === "leave" ? "leaves" : "reaches"} ${r.place}`,
        sentCount: r.status === "done" ? 1 : 0, lastSentAt: r.doneAt || null, next: null,
        toGo: r.status === "active" ? [`on ${r.event === "leave" ? "leaving" : "reaching"} ${r.place}`] : [], status: r.status
    }));
}

async function leadShareRows(now) {
    const Batch = require("../models/leadShareBatch");
    const rows = await Batch.find({ createdAt: { $gte: new Date(now - 30 * DAY) } }).sort({ runAt: -1 }).limit(50).lean();
    return rows.map((b) => ({
        source: "lead-share", id: String(b._id), title: `${b.leadIds.length} lead${b.leadIds.length === 1 ? "" : "s"} to ${b.name || "+" + b.phone}`,
        to: b.name || "+" + b.phone, channel: "normal WhatsApp", sentCount: (b.done || []).length, lastSentAt: b.lastSentAt || null,
        next: ["scheduled", "running"].includes(b.status) ? b.runAt : null,
        toGo: ["scheduled", "running"].includes(b.status) ? [`${b.leadIds.length - (b.done || []).length - (b.failed || []).length} left`] : [],
        status: b.status, error: b.lastError || ""
    }));
}

/** Everything Stashr sends for this account, with counts. */
async function board(owner, now = Date.now(), { leads = false } = {}) {
    const today = bills.ist(now);
    const [mine, billList, vehicleList, places, placeReminders, leadShares, totals] = await Promise.all([
        own(owner), billRows(owner, today), vehicleRows(owner, today), placeRows(owner, now), placeReminderRows(owner),
        leads ? leadShareRows(now) : Promise.resolve([]),
        WaSend.aggregate([{ $match: { owner, createdAt: { $gte: new Date(now - 30 * DAY) } } }, { $group: { _id: { kind: "$kind", status: "$status" }, n: { $sum: 1 } } }])
    ]);
    const byKind = {};
    for (const t of totals) { const k = t._id.kind || "scheduled"; byKind[k] = byKind[k] || { queued: 0, sent: 0, failed: 0 }; byKind[k][t._id.status] = t.n; }
    return { today, reminders: mine, bills: billList, vehicles: vehicleList, places: [...places, ...placeReminders], leadShares, whatsapp30d: byKind };
}

const short = (t) => String(t || "").replace(/\s+/g, " ").slice(0, 120);

/** The live queue: on the tablet now, then everything waiting its turn, in the order it will go. */
async function live(owner, now = Date.now(), { leads = false } = {}) {
    const [p, onTablet, due, soon, places] = await Promise.all([
        pendingOf(owner, now),
        WaSend.find({ owner, status: "queued" }).sort({ queuedAt: 1 }).limit(50).lean(),
        Reminder.find({ owner, status: { $in: ["scheduled", "sending"] }, dueAt: { $lte: new Date(now) } }).sort({ dueAt: 1 }).limit(100).lean(),
        Reminder.find({ owner, status: "scheduled", dueAt: { $gt: new Date(now), $lte: new Date(now + DAY) } }).sort({ dueAt: 1 }).limit(50).lean(),
        HomeSettings.findOne({ owner }).select("places").lean()
    ]);
    const lastSent = await WaSend.findOne({ owner, status: "sent" }).sort({ doneAt: -1 }).select("doneAt").lean();
    const row = (r) => ({ id: String(r._id), title: r.title || short(r.text), to: r.name, dueAt: r.dueAt, status: r.status, repeatDays: r.repeatDays || 0, lead: r.leadName || "" });
    let batches = [];
    if (leads) {
        const Batch = require("../models/leadShareBatch");
        batches = (await Batch.find({ status: { $in: ["scheduled", "running"] } }).sort({ runAt: 1 }).limit(30).lean())
            .map((b) => ({ id: String(b._id), to: b.name || "+" + b.phone, left: b.leadIds.length - (b.done || []).length - (b.failed || []).length, runAt: b.runAt, status: b.status }));
    }
    return {
        now, tablets: p.tablets, tabletUp: p.tabletUp, beforeNine: p.beforeNine,
        lastSentAt: lastSent && lastSent.doneAt ? lastSent.doneAt : null,
        onTablet: onTablet.map((s) => ({ id: String(s._id), to: s.name || (s.phone ? "+" + s.phone : ""), kind: s.kind, account: s.account, text: short(s.text), queuedAt: s.queuedAt, step: ((s.steps || []).at(-1) || {}).label || "" })),
        commands: p.commands,
        dueReminders: due.map(row), upcoming: soon.map(row),
        groupReminders: p.whatsapp, telegram: p.telegram,
        places: ((places && places.places) || []).filter((x) => x && x.pending && x.pending.state).map((x) => ({ name: x.name, group: x.group, state: x.pending.state, at: x.pending.at })),
        leadBatches: batches
    };
}

module.exports = { board, live, stepsToGo };

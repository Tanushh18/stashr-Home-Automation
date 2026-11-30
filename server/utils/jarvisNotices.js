/**
 * "What notifications do I have?": one ranked, spoken summary of everything new for the owner (utils/jarvisReading.js):
 *   - notifications the owner's phones shared (Stashr Location → Share notifications with Jarvis; Android's Notification access)
 *   - Stashr's own alerts of the last hours (motion on the camera, a low battery away, someone arrived, a new Wi-Fi device…)
 *   - bills due in the next days and today's reminders
 *   - servers that are down (from the last check)
 * The full list is kept, so "read full details" reads every item.
 */
const reading = require("./jarvisReading");

const ALERT_KINDS = ["camera_auto", "battery_low", "late", "location_stopped", "empty_home", "tv_late", "tv_limit", "lan_new", "place_failed", "arrived", "presence_home", "presence_away", "arrive", "leave", "place_left"];
const PHONE_HOURS = 12, ALERT_HOURS = 6;

/** Cleans one notification a phone sent. -> row | null. Pure. */
function cleanNotice(n) {
    if (!n || typeof n !== "object") return null;
    const key = String(n.key || "").slice(0, 200);
    const app = String(n.app || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
    const title = reading.redact(String(n.title || "")).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 140);
    const text = reading.redact(String(n.text || "")).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 300);
    if (!key || (!title && !text)) return null;
    // Passwords and card numbers have no business here; a notification that looks like one is dropped whole.
    if (/\b(password|passcode|cvv)\b\s*[:=]/i.test(`${title} ${text}`)) return null;
    const at = Number(n.at);
    return { key, app, title, text, at: Number.isFinite(at) && at > 0 ? new Date(Math.min(at, Date.now())) : new Date() };
}

/** A phone's batch: new or updated notifications, and the keys it no longer shows. -> { saved, removed } */
async function save(device, { items = [], removed = [] } = {}) {
    const PhoneNotice = require("../models/phoneNotice");
    let saved = 0;
    for (const raw of (Array.isArray(items) ? items : []).slice(0, 50)) {
        const n = cleanNotice(raw);
        if (!n) continue;
        await PhoneNotice.updateOne({ owner: device.owner, device: device._id, key: n.key }, { $set: { ...n, person: device.person || device.name || "" } }, { upsert: true });
        saved++;
    }
    const gone = (Array.isArray(removed) ? removed : []).slice(0, 100).map((k) => String(k).slice(0, 200)).filter(Boolean);
    if (gone.length) await PhoneNotice.deleteMany({ owner: device.owner, device: device._id, key: { $in: gone } });
    return { saved, removed: gone.length };
}

/** Everything new, ranked and summarised. `deps` for the tests. -> { reply, count } */
async function summary(owner, { now = Date.now(), person = "", deps = {} } = {}) {
    const PhoneNotice = deps.PhoneNotice || require("../models/phoneNotice");
    const HomeEvent = deps.HomeEvent || require("../models/homeEvent");
    const since = (h) => new Date(now - h * 3600 * 1000);
    const [phone, alerts, bills, reminders] = await Promise.all([
        PhoneNotice.find({ owner, at: { $gte: since(PHONE_HOURS) }, ...(person ? { person: new RegExp(`^${person.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i") } : {}) }).sort({ at: -1 }).limit(60).lean().catch(() => []),
        HomeEvent.find({ owner, kind: { $in: ALERT_KINDS }, at: { $gte: since(ALERT_HOURS) } }).sort({ at: -1 }).limit(15).lean().catch(() => []),
        (deps.bills || ((o) => require("./jarvisData").read(o, "bills")))(owner).catch(() => null),
        (deps.reminders || ((o) => require("../models/reminder").find({ owner: o, status: { $in: ["scheduled"] }, dueAt: { $gte: new Date(now), $lte: new Date(now + 24 * 3600 * 1000) } }).sort({ dueAt: 1 }).limit(5).lean()))(owner).catch(() => [])
    ]);
    const items = [];
    // The same notification from several phones, or repeated by one app, is said once.
    const seen = new Set();
    for (const n of phone) {
        const k = `${n.app}|${n.title}|${n.text}`.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        items.push({ from: n.app || "Phone", title: n.title, text: n.text, at: n.at, src: "phone", person: n.person });
    }
    for (const e of alerts) items.push({ from: "Stashr Home", title: e.text, at: e.at, src: "home" });
    if (bills && bills.text && !/^No bills/.test(bills.text)) items.push({ from: "Bills", title: bills.text, at: new Date(now), src: "bills" });
    for (const r of reminders || []) items.push({ from: "Reminder", title: `${r.name ? `to ${r.name}: ` : ""}${String(r.text || "").slice(0, 80)}`, at: r.dueAt, src: "reminder" });
    const srv = require("./jarvisLive").lastServers.get(String(owner));
    if (srv && (srv.own.down.length || srv.sites.down.length)) items.push({ from: "Servers", title: `not answering: ${[...srv.own.down, ...srv.sites.down.map((d) => d.name)].slice(0, 4).join(", ")}`, at: new Date(srv.at), src: "servers" });
    if (!items.length) {
        const hint = phone.length ? "" : " Your phones aren't sharing notifications yet: in Stashr Location, turn on “Share notifications with Jarvis”.";
        return { reply: `Nothing new right now.${hint}`, count: 0 };
    }
    const out = reading.summarizeList("notification", items, { now });
    reading.keep(owner, "Notifications", out.full, now);
    return { reply: out.summary, count: items.length };
}

module.exports = { save, summary, cleanNotice, ALERT_KINDS };

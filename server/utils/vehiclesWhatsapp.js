/**
 * Vehicle paper reminders to a WhatsApp group (the family group), sent by the home tablet with normal WhatsApp, like the bill
 * reminders. Each paper is reminded N days before it runs out (default 15, 7, 3, 1 and the day itself) and once when it has.
 * Every reminder is claimed on the paper first, so a second minute or server never repeats it, and un-claimed if the tablet is offline.
 * The message has the vehicle's name, the paper and its date. Never a registration or policy number.
 */
const Vehicle = require("../models/vehicle");
const BillSettings = require("../models/billSettings");
const bills = require("./bills");
const { tabletOf, keyFor, cleanDays } = require("./billsWhatsapp");
const { DOC_TYPES } = require("./vehicles");

const FROM_MINUTE = 9 * 60;                       // from 09:00 India time
const DEFAULT_DAYS = [15, 7, 3, 1, 0];
const HORIZON_DAYS = 31;

/** { group, days, fromBills }: until a group is saved for vehicles, the bill reminders' group is used. */
async function settingsOf(owner) {
    const s = await Vehicle.Settings.findOne({ owner }).lean();
    if (s) return { group: s.group || "", days: s.days && s.days.length ? s.days : DEFAULT_DAYS, fromBills: false };
    const b = await BillSettings.findOne({ owner }).lean();
    return { group: (b && b.group) || "", days: DEFAULT_DAYS, fromBills: Boolean(b && b.group) };
}

async function saveSettings(owner, body) {
    const group = String((body && body.group) || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80);
    const days = cleanDays(body && body.days);
    await Vehicle.Settings.updateOne({ owner }, { $set: { group, days: days.length ? days : DEFAULT_DAYS } }, { upsert: true });
    return settingsOf(owner);
}

const niceDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
function groupText(vehicle, doc, today) {
    const d = bills.daysBetween(today, doc.expiresOn);
    const paper = doc.label || DOC_TYPES[doc.type] || "Paper";
    const when = d < 0 ? `expired ${-d} day${d === -1 ? "" : "s"} ago` : d === 0 ? "expires TODAY" : d === 1 ? "expires tomorrow" : `expires in ${d} days`;
    return `🚗 Vehicle reminder: ${vehicle.name} - ${paper} ${when} (${niceDate(doc.expiresOn)}). Please renew it.`.slice(0, 480);
}

/** `send(owner, group, text, now)` is injected in tests; the real one queues "send_whatsapp" on the tablet. Returns how many were sent. */
async function groupTick({ now = Date.now(), send } = {}) {
    if (bills.minutesIST(now) < FROM_MINUTE) return 0;
    const today = bills.ist(now);
    const horizon = bills.ist(Date.parse(`${today}T00:00:00Z`) + HORIZON_DAYS * 86400000);
    const vehicles = await Vehicle.find({ docs: { $elemMatch: { expiresOn: { $ne: "", $lte: horizon } } } }).sort({ createdAt: 1 }).lean();
    const settings = new Map();
    let sent = 0;
    for (const v of vehicles) {
        const k = String(v.owner);
        if (!settings.has(k)) settings.set(k, await settingsOf(v.owner));
        const s = settings.get(k);
        if (!s.group) continue;
        const docs = (v.docs || []).filter((d) => d.expiresOn).sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
        for (const d of docs) {
            const key = keyFor(bills.daysBetween(today, d.expiresOn), s.days);
            if (!key || (d.waSent || []).includes(key)) continue;
            const claim = await Vehicle.updateOne({ _id: v._id, docs: { $elemMatch: { _id: d._id, waSent: { $ne: key } } } }, { $addToSet: { "docs.$.waSent": key } });
            if (!claim.modifiedCount) continue;
            let ok = false;
            try {
                const text = groupText(v, d, today);
                if (send) ok = await send(v.owner, s.group, text, now);
                else {
                    const tablet = await tabletOf(v.owner, now);
                    ok = Boolean(tablet && await require("./homeAutomation").queue(tablet, "send_whatsapp", { group: s.group, text }));
                }
            } catch (e) { console.log("[vehicles] whatsapp send failed:", e && e.message); }
            if (ok) sent++; else await Vehicle.updateOne({ _id: v._id, "docs._id": d._id }, { $pull: { "docs.$.waSent": key } });
        }
    }
    return sent;
}

module.exports = { settingsOf, saveSettings, groupText, groupTick, DEFAULT_DAYS };

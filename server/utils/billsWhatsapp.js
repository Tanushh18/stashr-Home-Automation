/**
 * Bill reminders to a WhatsApp group (the family group). The tablet sends them with normal WhatsApp, the same way the place
 * messages go. Each bill is reminded N days before the due date (default 3, 1 and the day itself) and once when overdue; every
 * reminder is claimed on the bill first, so a second minute or server never repeats it, and un-claimed again if the tablet is offline.
 * The message has the name, amount and due date. Never the account number.
 */
const Bill = require("../models/bill");
const BillSettings = require("../models/billSettings");
const HomeDevice = require("../models/homeDevice");
const home = require("./home");
const bills = require("./bills");

const FROM_MINUTE = 9 * 60;                              // from 09:00 India time

const cleanDays = (v) => {
    const list = (Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 30);
    return [...new Set(list)].sort((a, b) => b - a).slice(0, 6);
};

async function settingsOf(owner) {
    const s = await BillSettings.findOne({ owner }).lean();
    return { group: (s && s.group) || "", days: s && s.days && s.days.length ? s.days : [3, 1, 0] };
}

async function saveSettings(owner, body) {
    const group = String((body && body.group) || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80);
    const days = cleanDays(body && body.days);
    await BillSettings.updateOne({ owner }, { $set: { group, days: days.length ? days : [3, 1, 0] } }, { upsert: true });
    return settingsOf(owner);
}

/** Which reminder a bill is due for today: "3"/"1"/"0" (the smallest chosen day that has come), "over", or "" for none. */
function keyFor(daysLeft, days) {
    if (daysLeft < 0) return "over";
    const hit = days.filter((o) => daysLeft <= o).sort((a, b) => a - b)[0];
    return hit === undefined ? "" : String(hit);
}

const inr = (n) => (n == null ? "amount not known yet" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const niceDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function groupText(b, today) {
    const d = bills.daysBetween(today, b.dueDate);
    const when = d < 0 ? `overdue by ${-d} day${d === -1 ? "" : "s"}` : d === 0 ? "due today" : d === 1 ? "due tomorrow" : `due in ${d} days`;
    return `🧾 Bill reminder: ${b.name} - ${inr(b.amount)}, ${when} (last date ${niceDate(b.dueDate)}).`.slice(0, 480);
}

/** The online tablet of an owner, or null. */
async function tabletOf(owner, now) {
    const hubs = await HomeDevice.find({ owner, kind: "hub" });
    return hubs.find((d) => (d.status || {}).agent === "stashr-hub" && Boolean(d.online) && home.isOnline(d, now)) || null;
}

/** `send(owner, group, text, now)` is injected in tests; the real one queues "send_whatsapp" on the tablet. Returns how many were sent. */
async function groupTick({ now = Date.now(), send } = {}) {
    if (bills.minutesIST(now) < FROM_MINUTE) return 0;
    const today = bills.ist(now);
    const owners = await Bill.distinct("owner", { status: "unpaid" });
    let sent = 0;
    for (const owner of owners) {
        const s = await BillSettings.findOne({ owner }).lean();
        if (!s || !s.group) continue;
        const days = s.days && s.days.length ? s.days : [3, 1, 0];
        const list = await Bill.find({ owner, status: "unpaid", dueDate: { $lte: bills.addMonth(today, 1) } }).sort({ dueDate: 1 }).lean();
        for (const b of list) {
            const key = keyFor(bills.daysBetween(today, b.dueDate), days);
            if (!key || (b.waSent || []).includes(key)) continue;
            const claim = await Bill.updateOne({ _id: b._id, waSent: { $ne: key } }, { $addToSet: { waSent: key } });
            if (!claim.modifiedCount) continue;
            let ok = false;
            try {
                if (send) ok = await send(owner, s.group, groupText(b, today), now);
                else {
                    const tablet = await tabletOf(owner, now);
                    const q = tablet && await require("./homeAutomation").queue(tablet, "send_whatsapp", { group: s.group, text: groupText(b, today) });
                    ok = Boolean(q);
                }
            } catch (e) { console.log("[bills] whatsapp send failed:", e && e.message); }
            if (ok) sent++; else await Bill.updateOne({ _id: b._id }, { $pull: { waSent: key } });
        }
    }
    return sent;
}

module.exports = { settingsOf, saveSettings, keyFor, groupText, groupTick, cleanDays, tabletOf };

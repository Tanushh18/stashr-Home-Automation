/*
 * "/queue" (or "/pending") on Telegram: everything that is still waiting to go out, in one message.
 *   - the home tablet: on, in tablet mode (Stashr off) or offline, and the work queued on it (and on the other home devices);
 *   - bill and vehicle reminders for the WhatsApp group that wait for the tablet (or for 09:00);
 *   - today's Telegram notes for bills and vehicles that have not gone yet (they go from 09:00 India time).
 * Read only: it never claims, sends or changes anything. Never shows an account, registration or policy number.
 */
const HomeDevice = require("../models/homeDevice");
const Bill = require("../models/bill");
const BillSettings = require("../models/billSettings");
const Vehicle = require("../models/vehicle");
const home = require("./home");
const bills = require("./bills");
const vehicles = require("./vehicles");
const { keyFor } = require("./billsWhatsapp");

const FROM_MINUTE = 9 * 60;
const esc = (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const paperName = (d) => d.label || vehicles.DOC_TYPES[d.type] || "Paper";

const ago = (ms) => {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};
const whenDue = (days) => (days < 0 ? `overdue ${-days}d` : days === 0 ? "due today" : days === 1 ? "due tomorrow" : `due in ${days}d`);
const whenExpires = (days) => (days < 0 ? `expired ${-days}d ago` : days === 0 ? "expires today" : days === 1 ? "expires tomorrow" : `expires in ${days}d`);

/* What a queued command is, in words. */
function commandLabel(c) {
    const a = c.args || {};
    if (c.type === "send_whatsapp") return `WhatsApp to ${a.group || a.to || "someone"}: ${String(a.text || "").replace(/\s+/g, " ").slice(0, 70)}`;
    return c.type.replace(/_/g, " ");
}

/** Everything pending for one owner. Pure data, so the text and the tests can use it. */
async function pendingOf(owner, now = Date.now()) {
    const today = bills.ist(now);
    const beforeNine = bills.minutesIST(now) < FROM_MINUTE;

    // the tablet(s) and the work waiting on every home device
    const devices = await HomeDevice.find({ owner, kind: { $ne: "phone" } }).select("name kind online standby lastSeen status commands").lean();
    const tablets = devices.filter((d) => d.kind === "hub").map((d) => ({
        name: d.name,
        state: d.standby ? "standby" : d.online && home.isOnline(d, now) ? "online" : "offline",
        lastSeen: d.lastSeen ? new Date(d.lastSeen).getTime() : 0
    }));
    const tabletUp = tablets.some((t) => t.state === "online");
    const commands = [];
    for (const d of devices) for (const c of d.commands || []) {
        if (c.status !== "pending" && c.status !== "sent") continue;
        commands.push({ device: d.name, label: commandLabel(c), status: c.status, at: new Date(c.createdAt).getTime() });
    }
    commands.sort((a, b) => a.at - b.at);

    // WhatsApp group reminders not handed to the tablet yet
    const whatsapp = [];
    const billSet = await BillSettings.findOne({ owner }).lean();
    if (billSet && billSet.group) {
        const days = billSet.days && billSet.days.length ? billSet.days : [3, 1, 0];
        const list = await Bill.find({ owner, status: "unpaid", dueDate: { $lte: bills.addMonth(today, 1) } }).sort({ dueDate: 1 }).lean();
        for (const b of list) {
            const left = bills.daysBetween(today, b.dueDate);
            const key = keyFor(left, days);
            if (key && !(b.waSent || []).includes(key)) whatsapp.push({ kind: "bill", text: `${b.name}: ${whenDue(left)}`, group: billSet.group });
        }
    }
    const vehSet = await require("./vehiclesWhatsapp").settingsOf(owner);
    const telegram = [];
    const owned = await Vehicle.find({ owner }).lean();
    for (const v of owned) for (const d of (v.docs || []).filter((x) => x.expiresOn)) {
        const left = bills.daysBetween(today, d.expiresOn);
        if (vehSet.group) {
            const key = keyFor(left, vehSet.days);
            if (key && !(d.waSent || []).includes(key)) whatsapp.push({ kind: "vehicle", text: `${v.name} ${paperName(d)}: ${whenExpires(left)}`, group: vehSet.group });
        }
        const step = vehicles.stepOf(d, today);
        if (step && !(d.notified || []).includes(step)) telegram.push({ kind: "vehicle", text: `${v.name} ${paperName(d)}: ${whenExpires(left)}` });
    }

    // today's Telegram bill note: the bills it would list that were not told today
    for (const b of await bills.dueList(owner, today)) {
        if (b.notifiedDay !== today) telegram.push({ kind: "bill", text: `${b.name}: ${whenDue(bills.daysBetween(today, b.dueDate))}` });
    }

    return { today, beforeNine, tablets, tabletUp, commands, whatsapp, telegram };
}

/** The Telegram message. */
function queueText(p, now = Date.now()) {
    const out = ["📋 <b>STASHR QUEUE</b> · what is still waiting"];

    out.push("");
    if (!p.tablets.length) out.push("📱 <b>Tablet:</b> none linked");
    else for (const t of p.tablets) {
        const state = t.state === "online" ? "🟢 on" : t.state === "standby" ? "🟡 tablet mode (Stashr off)" : "🔴 offline";
        out.push(`📱 <b>${esc(t.name)}:</b> ${state}${t.state !== "online" && t.lastSeen ? ` · last seen ${ago(now - t.lastSeen)}` : ""}`);
    }

    out.push("", `⏳ <b>Queued on the devices (${p.commands.length})</b>`);
    if (!p.commands.length) out.push("Nothing waiting.");
    for (const c of p.commands.slice(0, 15)) out.push(`• ${esc(c.device)}: ${esc(c.label)} · ${c.status === "sent" ? "sent, no answer yet" : "waiting"} · ${ago(now - c.at)}`);
    if (p.commands.length > 15) out.push(`…and ${p.commands.length - 15} more`);

    out.push("", `💬 <b>WhatsApp group reminders not sent yet (${p.whatsapp.length})</b>`);
    if (!p.whatsapp.length) out.push("Nothing waiting.");
    else out.push(p.beforeNine ? "They go from 9 AM." : p.tabletUp ? "Going out in the next minute." : "Waiting for the tablet: they go as soon as it is on again.");
    for (const w of p.whatsapp.slice(0, 15)) out.push(`• ${w.kind === "bill" ? "🧾" : "🚗"} ${esc(w.text)} → ${esc(w.group)}`);
    if (p.whatsapp.length > 15) out.push(`…and ${p.whatsapp.length - 15} more`);

    out.push("", `✉️ <b>Telegram reminders not sent yet today (${p.telegram.length})</b>`);
    if (!p.telegram.length) out.push("Nothing waiting.");
    else out.push(p.beforeNine ? "They come at 9 AM (no tablet needed)." : "Coming in the next minute (no tablet needed).");
    for (const t of p.telegram.slice(0, 15)) out.push(`• ${t.kind === "bill" ? "🧾" : "🚗"} ${esc(t.text)}`);
    if (p.telegram.length > 15) out.push(`…and ${p.telegram.length - 15} more`);

    return out.join("\n").slice(0, 4000);
}

module.exports = { pendingOf, queueText, commandLabel };

/**
 * Lead follow-ups (the Leads app): a lead gets a date and time to be contacted again.
 *   - that moment, a reminder goes to ShineOne Estate's WhatsApp (contact "shineone") with the lead's details;
 *   - the month's list: one reminder per month (the 1st, 09:00 IST; at once if the 1st has passed) lists every follow-up of
 *     that month. Its text is built when it is sent (messageOf -> digestText), so it is always current.
 */
const Lead = require("../models/Lead");
const Reminder = require("../models/reminder");
const reminders = require("./reminders");

const TZ = reminders.DEFAULT_TZ;
const pad = (n) => String(n).padStart(2, "0");
const monthKey = (ms) => { const p = reminders.zonedParts(ms, TZ); return `${p.y}-${pad(p.mo)}`; };
const monthRange = (key) => {
    const [y, mo] = key.split("-").map(Number);
    return [reminders.zonedToUtc(y, mo, 1, 0, 0, TZ), reminders.zonedToUtc(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, 1, 0, 0, TZ)];
};
const monthName = (key) => { const [y, mo] = key.split("-").map(Number); return new Date(Date.UTC(y, mo - 1, 15)).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }); };
const when = (ms) => new Date(ms).toLocaleString("en-IN", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: true });
const asText = (ms) => { const p = reminders.zonedParts(ms, TZ); return `${pad(p.d)}/${pad(p.mo)}/${p.y} ${pad(p.h)}:${pad(p.mi)}`; };

/** The WhatsApp text of a month's list. */
async function digestText(key) {
    const [from, to] = monthRange(key);
    const rows = await Lead.find({ archived: { $ne: true }, followUpAt: { $gte: new Date(from), $lt: new Date(to) } }).sort({ followUpAt: 1 }).limit(150).lean();
    const head = `*📅 Lead follow-ups: ${monthName(key)}*`;
    if (!rows.length) return `${head}\n\nNo follow-ups this month.`;
    const lines = rows.map((l, i) => `${i + 1}. ${when(l.followUpAt)} · *${l.name || "No name"}* · ${l.phone}${l.status ? ` · ${l.status}` : ""}${l.followUpNote ? `\n    ${l.followUpNote}` : ""}`);
    let out = `${head}\n${rows.length} lead${rows.length === 1 ? "" : "s"} to call back\n\n`;
    for (const [i, line] of lines.entries()) {
        if ((out + line).length > 3400) { out += `\n…and ${lines.length - i} more in the Leads app.`; break; }
        out += line + "\n";
    }
    return out.trim();
}

/** Makes sure the month's list will be sent (once per month). */
async function ensureDigest(owner, key, now = Date.now()) {
    if (await Reminder.exists({ owner, digestMonth: key })) return null;
    const [first] = monthRange(key);
    const nine = first + 9 * 3600000;
    const c = reminders.contactOf("shineone");
    return Reminder.create({
        owner, status: "scheduled", step: "ready", contact: c.key, name: c.name, phone: c.phone, kind: "reminder",
        title: `Lead follow-ups: ${monthName(key)}`, text: "The list of this month's lead follow-ups (made when it is sent).",
        dueAt: new Date(nine > now ? nine : now + 2 * 60000), digestMonth: key, purpose: "lead-follow-up", createdBy: "Leads app", via: "leads-app"
    });
}

/**
 * Sets (or clears, with "") a lead's follow-up. `at` is "dd/mm/yyyy hh:mm" (India time). Replaces the old reminder.
 * Returns { error } or { lead } (the Lead document, not yet saved).
 */
async function setFollowUp(owner, lead, at, note, by, now = Date.now()) {
    const text = String(note || "").trim().slice(0, 300);
    if (lead.followUpReminderId) {
        const old = await Reminder.findById(lead.followUpReminderId).select("status").lean();
        if (old && ["scheduled", "failed"].includes(old.status)) await reminders.cancelReminder(owner, old._id);
    }
    if (!at) { Object.assign(lead, { followUpAt: null, followUpNote: "", followUpReminderId: null }); return { lead }; }
    const due = reminders.parseWhen(at, now, TZ);
    if (due.error) return { error: due.error };
    const name = lead.name || lead.phone;
    const r = await reminders.createScheduled(owner, {
        contact: "shineone", leadIds: [String(lead._id)], withLead: true, kind: "task", purpose: "lead-follow-up",
        title: `Follow up: ${name}`.slice(0, 120), text: text || `Call ${name} back today.`, when: asText(due.dueAt)
    }, `${by} (Leads app)`, "leads-app", now);
    if (r.error) return { error: r.error };
    Object.assign(lead, { followUpAt: new Date(due.dueAt), followUpNote: text, followUpReminderId: r.reminder._id });
    await ensureDigest(owner, monthKey(due.dueAt), now);
    return { lead };
}

module.exports = { setFollowUp, ensureDigest, digestText, monthKey };

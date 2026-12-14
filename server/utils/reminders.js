/**
 * WhatsApp reminders: one message to one of the fixed contacts, sent from NORMAL WhatsApp on the tablet at a set time.
 *
 * Telegram: /reminder walks through buttons (who, when, then the message text typed once). /reminders lists the upcoming
 * ones; tapping one opens it for changes. The website API (router/reminders.js) uses createScheduled / updateScheduled /
 * cancelReminder / listFor below.
 *
 * Sending reuses the WhatsApp sender's tablet queue (waSender.dispatch), so a reminder never goes out while another
 * WhatsApp message is still queued on the tablet, and never within a minute of the previous send. A reminder that is due
 * while the tablet is offline waits and goes out when the tablet is back.
 */
const Reminder = require("../models/reminder");
const { leadSourceType } = require("./leadSourceType");
const WaSend = require("../models/waSend");
const sender = require("./waSender");
const home = require("./home");

const DEFAULT_TZ = "Asia/Kolkata";
const MIN_GAP_MS = 60 * 1000;                // at least a minute between two sends from the tablet
const DRAFT_WINDOW_MS = 10 * 60 * 1000;      // a typed date or text is accepted for this long after its button
const MAX_AHEAD_MS = 366 * 24 * 3600 * 1000;
const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* The four people. Numbers are normalised the same way the WhatsApp sender normalises them (91 + 10 digits). */
const CONTACTS = [
    { key: "tanush", name: "Tanush", phone: sender.normalizePhone("8130483894"), channel: "telegram" },   // a Telegram message, not WhatsApp
    { key: "mom", name: "Mukta", phone: sender.normalizePhone("9811946056"), channel: "whatsapp" },
    { key: "dad", name: "Parveen", phone: sender.normalizePhone("9899334123"), channel: "whatsapp" },
    { key: "shineone", name: "ShineOne Estate", phone: sender.normalizePhone("9310994032"), channel: "whatsapp" },
    { key: "wethree", name: "We Three", phone: "", channel: "group" }       // the family WhatsApp group (sent by the tablet to the group, not a number)
];
const contactOf = (key) => CONTACTS.find((c) => c.key === key) || null;
const telegramKeys = () => CONTACTS.filter((c) => c.channel === "telegram").map((c) => c.key);
const channelLabel = (doc) => { const c = (contactOf(doc.contact) || {}).channel; return c === "telegram" ? "Telegram" : c === "group" ? "WhatsApp group" : "normal WhatsApp"; };

/* ---------- time: all wall-clock times are in the account's timezone (Asia/Kolkata unless changed in WhatsApp settings) ---------- */

/** Year, month, day, hour, minute, second of an instant in a timezone. */
function zonedParts(ms, tz) {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    const v = {};
    for (const p of f.formatToParts(new Date(ms))) if (p.type !== "literal") v[p.type] = Number(p.value);
    return { y: v.year, mo: v.month, d: v.day, h: v.hour, mi: v.minute, s: v.second };
}

/** The instant at which a wall-clock time (y, mo, d, h, mi) happens in a timezone. Overflowing days (d+1) are fine. */
function zonedToUtc(y, mo, d, h, mi, tz) {
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    let t = guess;
    for (let i = 0; i < 2; i++) {
        const p = zonedParts(t, tz);
        const wall = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
        t = guess - (wall - t);
    }
    return t;
}

const pad = (n) => String(n).padStart(2, "0");
const dateKey = (ms, tz) => { const p = zonedParts(ms, tz); return `${p.y}-${pad(p.mo)}-${pad(p.d)}`; };

/** How a moment reads for the family: "30 Nov 2026, 18:00". */
function fmtWhen(ms, tz) {
    try {
        return new Date(ms).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
    } catch { return new Date(ms).toISOString(); }
}

/**
 * What the person typed as a time. Accepted, and nothing else:
 *   "+10m", "+3h", "after 3 hr", "10 min"      -> that long from now
 *   "30/11/26 18:00", "30/11/2026 18:00"        -> that wall-clock time in the account's timezone
 * Returns { dueAt } or { error }.
 */
function parseWhen(input, now, tz = DEFAULT_TZ) {
    const t = String(input || "").trim().toLowerCase().replace(/\s+/g, " ");
    let m = /^(?:after\s*|\+)?(\d{1,4})\s*(m|min|mins|minutes?|h|hr|hrs|hours?)$/.exec(t);
    if (m) {
        const n = Number(m[1]);
        if (n < 1) return { error: "Pick a time in the future." };
        const ms = m[2][0] === "m" ? n * 60000 : n * 3600000;
        if (ms > MAX_AHEAD_MS) return { error: "That is too far ahead. Give a date instead." };
        return { dueAt: now + ms };
    }
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4}) (\d{1,2}):(\d{2})$/.exec(t);
    if (m) {
        const d = Number(m[1]), mo = Number(m[2]), y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        const h = Number(m[4]), mi = Number(m[5]);
        const check = new Date(Date.UTC(y, mo - 1, d));
        if (h > 23 || mi > 59 || check.getUTCDate() !== d || check.getUTCMonth() !== mo - 1) return { error: "That is not a real date." };
        const dueAt = zonedToUtc(y, mo, d, h, mi, tz);
        if (dueAt <= now) return { error: "That time has already passed." };
        if (dueAt - now > MAX_AHEAD_MS) return { error: "That is too far ahead." };
        return { dueAt };
    }
    return { error: "Type it like 30/11/26 18:00, or +3h, or +10m." };
}

/** The button presets: 10 min, 1 hour, 3 hours, tomorrow 09:00. "date" means: type a date. */
function presetDue(key, now, tz = DEFAULT_TZ) {
    const hours = { "10m": 10 / 60, "1h": 1, "3h": 3 };
    if (hours[key]) return now + hours[key] * 3600000;
    if (key === "tom") {
        const p = zonedParts(now, tz);
        return zonedToUtc(p.y, p.mo, p.d + 1, 9, 0, tz);
    }
    return null;
}

/* ---------- the draft: a reminder being made, one question at a time ---------- */

/** Which question comes next. A draft asks for the person, the time, then the text; a scheduled one needs nothing. */
function nextStep(doc) {
    if (doc.status !== "draft") return "ready";
    if (!doc.contact) return "to";
    if (!doc.dueAt) return "when";
    if (!doc.text) return "text";
    return "ready";
}

/** Why a draft cannot be scheduled yet ("" when it can). */
function missing(doc, now) {
    if (!doc.contact) return "Who should get it?";
    if (!doc.dueAt) return "When should it go?";
    if (new Date(doc.dueAt).getTime() <= now) return "That time has already passed. Pick a new time.";
    if (!doc.text) return "What should the message say?";
    return "";
}

const btn = (text, data) => ({ text, callback_data: data });
const rows = (list, size) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };
const cancelRow = (id) => [btn("✖ Cancel", `rm:x:${id}`)];

function summaryOf(doc, tz) {
    const when = doc.dueAt ? fmtWhen(doc.dueAt, tz) : "—";
    return `👤 To: <b>${esc(doc.name || "—")}</b> (${channelLabel(doc)})\n🕒 When: <b>${esc(when)}</b>\n💬 “${esc(doc.text || "—")}”`;
}

/** The question a draft is on right now, or "ready" (a scheduled reminder is always "ready": it is shown with its buttons). */
function currentStep(doc) {
    if (doc.status !== "draft") return "ready";
    if (doc.step && doc.step !== "ready") return doc.step;
    return nextStep(doc);
}

/** The message for a draft or scheduled reminder: the question it is on, or the summary with its buttons. */
function stepView(doc, note, tz, now = Date.now()) {
    const id = String(doc._id);
    const pre = note ? `⚠️ ${esc(note)}\n\n` : "";
    const step = currentStep(doc);
    if (step === "to") {
        return { text: `${pre}📨 <b>New WhatsApp reminder</b>\nWho should get it? Tanush's reminders come as Telegram messages.`, reply_markup: { inline_keyboard: [...rows(CONTACTS.map((c) => btn(c.name, `rm:to:${id}:${c.key}`)), 2), cancelRow(id)] } };
    }
    if (step === "when") {
        return { text: `${pre}🕒 <b>When should it go to ${esc(doc.name)}?</b>`, reply_markup: { inline_keyboard: [[btn("⏱ 10 min", `rm:when:${id}:10m`), btn("⏱ 1 hour", `rm:when:${id}:1h`), btn("⏱ 3 hours", `rm:when:${id}:3h`)], [btn("🌅 Tomorrow 9:00", `rm:when:${id}:tom`), btn("📅 Pick a date", `rm:when:${id}:date`)], cancelRow(id)] } };
    }
    if (step === "date") return calendarView(doc, tz, now, "", note);
    if (step === "text") {
        return { text: `${pre}💬 Type the message to send to <b>${esc(doc.name)}</b>.`, reply_markup: { inline_keyboard: [cancelRow(id)] } };
    }
    // ready: the summary with the buttons for this kind of reminder
    const head = doc.status === "draft" ? "📝 <b>Check it, then schedule</b>" : "✏️ <b>Scheduled reminder</b>";
    const keys = doc.status === "draft"
        ? [[btn("✅ Schedule it", `rm:ok:${id}`)], [btn("👤 Person", `rm:f:${id}:to`), btn("🕒 Time", `rm:f:${id}:when`), btn("💬 Message", `rm:f:${id}:text`)], cancelRow(id)]
        : [[btn("👤 Person", `rm:f:${id}:to`), btn("🕒 Time", `rm:f:${id}:when`), btn("💬 Message", `rm:f:${id}:text`)], [btn("📋 Reminders", "rm:list"), btn("🗑 Cancel reminder", `rm:x:${id}`)]];
    return { text: `${pre}${head}\n\n${summaryOf(doc, tz)}`, reply_markup: { inline_keyboard: keys } };
}

const viewOf = (doc, tz, now = Date.now()) => stepView(doc, "", tz, now);

const listKeyboard = (items) => [...items.map((r) => [btn(r.label, `rm:m:${String(r._id)}`)]), [btn("➕ New reminder", "rm:new")]];

/* ---------- the calendar: month, then the hour, then the minute, all as buttons ---------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const BLANK = "·";
const dayLabel = (key) => { const [y, m, d] = key.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };

/** The month grid (Monday first). Days before today are shown but cannot be picked. `ym` is "YYYY-MM"; default: this month. */
function calendarView(doc, tz, now = Date.now(), ym = "", note = "") {
    const id = String(doc._id);
    const today = zonedParts(now, tz);
    let y = today.y, m = today.mo;
    if (/^\d{4}-\d{2}$/.test(String(ym))) { y = Number(String(ym).slice(0, 4)); m = Number(String(ym).slice(5, 7)); }
    const todayKey = dateKey(now, tz);
    const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;     // 0 = Monday
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const prev = m === 1 ? [y - 1, 12] : [y, m - 1];
    const next = m === 12 ? [y + 1, 1] : [y, m + 1];
    const monthOf = ([yy, mm]) => `${yy}-${pad(mm)}`;
    const grid = [[btn("‹", `rm:cn:${id}:${monthOf(prev)}`), btn(`${MONTHS[m - 1]} ${y}`, `rm:nop:${id}`), btn("›", `rm:cn:${id}:${monthOf(next)}`)]];
    grid.push(["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => btn(d, `rm:nop:${id}`)));
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(btn(BLANK, `rm:nop:${id}`));
    for (let d = 1; d <= days; d++) {
        const key = `${y}-${pad(m)}-${pad(d)}`;
        cells.push(key < todayKey ? btn(BLANK, `rm:nop:${id}`) : btn(String(d), `rm:cd:${id}:${key}`));
    }
    while (cells.length % 7) cells.push(btn(BLANK, `rm:nop:${id}`));
    for (let i = 0; i < cells.length; i += 7) grid.push(cells.slice(i, i + 7));
    grid.push(cancelRow(id));
    const head = note ? `⚠️ ${esc(note)}\n\n` : "";
    return { text: `${head}📅 <b>Pick the day for ${esc(doc.name)}</b>\nOr type it, like <code>30/11/26 18:00</code>.`, reply_markup: { inline_keyboard: grid } };
}

/** The hours of one day. */
function hourView(doc, dateStr) {
    const id = String(doc._id);
    const hours = Array.from({ length: 24 }, (_, h) => btn(`${pad(h)}:00`, `rm:ch:${id}:${dateStr}:${pad(h)}`));
    return { text: `🕒 <b>${esc(dayLabel(dateStr))}</b>, ${esc(doc.name)}: pick the hour`, reply_markup: { inline_keyboard: [...rows(hours, 6), [btn("‹ Back to days", `rm:cn:${id}:${dateStr.slice(0, 7)}`)], cancelRow(id)] } };
}

/** The minutes of one hour. */
function minuteView(doc, dateStr, hour) {
    const id = String(doc._id);
    const mins = ["00", "15", "30", "45"].map((mm) => btn(`${hour}:${mm}`, `rm:cm:${id}:${dateStr}:${hour}:${mm}`));
    return { text: `🕒 <b>${esc(dayLabel(dateStr))}</b>, ${hour}:00: pick the minute`, reply_markup: { inline_keyboard: [mins, [btn("‹ Back to hours", `rm:cd:${id}:${dateStr}`)], cancelRow(id)] } };
}

/* ---------- the Telegram flow ---------- */

async function tzOf(owner) {
    try { return (await sender.settingsOf(owner)).timezone || DEFAULT_TZ; } catch { return DEFAULT_TZ; }
}

/** /reminder: starts a new draft (an older unfinished one is dropped). */
async function start(owner, who = "") {
    await Reminder.deleteMany({ owner, status: "draft" });
    const doc = await Reminder.create({ owner, status: "draft", step: "to", createdBy: String(who || "").slice(0, 80), via: "telegram" });
    return stepView(doc, "", await tzOf(owner));
}

/** /reminders: the upcoming ones and the last few results, one button per reminder. */
async function list(owner) {
    const tz = await tzOf(owner);
    const upcoming = await Reminder.find({ owner, status: { $in: ["scheduled", "sending"] } }).sort({ dueAt: 1 }).limit(10).lean();
    const recent = await Reminder.find({ owner, status: { $in: ["sent", "failed"] } }).sort({ updatedAt: -1 }).limit(3).lean();
    const line = (r) => `• ${esc(fmtWhen(r.dueAt, tz))} → <b>${esc(r.name)}</b>: ${esc(String(r.title || r.text).slice(0, 60))}${r.repeatDays ? ` 🔁 every ${r.repeatDays}d` : ""}`;
    const parts = ["🗓 <b>WhatsApp reminders</b>"];
    parts.push(upcoming.length ? upcoming.map(line).join("\n") : "No reminders are waiting.");
    if (recent.length) parts.push("<b>Recently</b>\n" + recent.map((r) => (r.status === "sent" ? "✅ " : "❌ ") + line(r) + (r.status === "failed" && r.error ? `\n   ${esc(r.error)}` : "")).join("\n"));
    parts.push("Tap one to change or cancel it.");
    const items = upcoming.map((r) => ({ _id: r._id, label: `✏️ ${fmtWhen(r.dueAt, tz)} · ${r.name}`.slice(0, 60) }));
    return { text: parts.join("\n\n"), reply_markup: { inline_keyboard: listKeyboard(items) } };
}

/** A typed date or message for the draft (or scheduled reminder) that is waiting for one. Null when nothing is waiting. */
async function textInput(owner, raw, now = Date.now()) {
    const doc = await Reminder.findOne({ owner, status: { $in: ["draft", "scheduled"] }, step: { $in: ["date", "text"] }, updatedAt: { $gte: new Date(now - DRAFT_WINDOW_MS) } }).sort({ updatedAt: -1 });
    if (!doc) return null;
    const tz = await tzOf(owner);
    if (doc.step === "date") {
        const r = parseWhen(raw, now, tz);
        if (r.error) return stepView(doc, r.error, tz, now);
        doc.dueAt = new Date(r.dueAt);
    } else {
        const text = String(raw || "").trim().slice(0, 900);
        if (!text) return stepView(doc, "Type the message.", tz, now);
        doc.text = text;
    }
    doc.step = nextStep(doc);
    await doc.save();
    return viewOf(doc, tz);
}

/** A tap on one of the buttons. Returns { toast, view } where view replaces the message. */
async function callback(owner, data, who = "", now = Date.now()) {
    const parts = String(data || "").split(":");
    const [, op, id] = parts;
    const arg = parts[3];
    if (op === "new") return { toast: "", view: await start(owner, who) };
    if (op === "list") return { toast: "", view: await list(owner) };
    if (!/^[a-f0-9]{24}$/.test(String(id || ""))) return { toast: "This is out of date." };
    const doc = await Reminder.findOne({ _id: id, owner });
    if (!doc) return { toast: "This reminder is gone." };
    const tz = await tzOf(owner);

    if (op === "nop") return { toast: "" };
    if (["cn", "cd", "ch", "cm"].includes(op)) {
        if (!/^[a-f0-9]{24}$/.test(String(id || ""))) return { toast: "This is out of date." };
        const draft = await Reminder.findOne({ _id: id, owner });
        if (!draft) return { toast: "This reminder is gone." };
        if (draft.status !== "draft" && draft.status !== "scheduled") return { toast: "It has already been sent." };
        const zone = await tzOf(owner);
        if (op === "cn") return { toast: "", view: calendarView(draft, zone, now, arg || "") };
        if (op === "cd") return { toast: "", view: hourView(draft, arg) };
        if (op === "ch") return { toast: "", view: minuteView(draft, arg, parts[4]) };
        // cm: a day, an hour and a minute are picked
        const [yy, mo, dd] = arg.split("-").map(Number), hh = Number(parts[4]), mi = Number(parts[5]);
        const at = zonedToUtc(yy, mo, dd, hh, mi, zone);
        if (at <= now) return { toast: "", view: calendarView(draft, zone, now, arg.slice(0, 7), "That time has already passed. Pick a later one.") };
        draft.dueAt = new Date(at);
        draft.step = nextStep(draft);
        await draft.save();
        return { toast: "", view: viewOf(draft, zone) };
    }
    if (op === "x") {
        if (doc.status === "sending") return { toast: "It is being sent now and cannot be cancelled." };
        if (doc.status !== "draft" && doc.status !== "scheduled") return { toast: "It has already been sent." };
        doc.status = "cancelled"; await doc.save();
        return { toast: "Cancelled.", view: { text: "🗑 <b>Cancelled.</b> It will not be sent.", reply_markup: { inline_keyboard: [[btn("📋 Reminders", "rm:list")]] } } };
    }
    if (op === "to") {
        const c = contactOf(arg);
        if (!c) return { toast: "Pick one of the four." };
        doc.contact = c.key; doc.name = c.name; doc.phone = c.phone;
        doc.step = nextStep(doc) === "ready" ? "ready" : nextStep(doc) === "when" ? "when" : "text";
        await doc.save();
        return { toast: "", view: viewOf(doc, tz, now) };
    }
    if (op === "when") {
        if (arg === "date") { doc.step = "date"; await doc.save(); return { toast: "", view: stepView(doc, "", tz, now) }; }
        const dueAt = presetDue(arg, now, tz);
        if (!dueAt) return { toast: "Pick one of the times." };
        doc.dueAt = new Date(dueAt);
        doc.step = nextStep(doc) === "text" ? "text" : "ready";
        await doc.save();
        return { toast: "", view: viewOf(doc, tz, now) };
    }
    if (op === "f") {
        if (!["to", "when", "text"].includes(arg)) return { toast: "Unknown field." };
        if (doc.status === "sending" || doc.status === "sent") return { toast: "It has already been sent." };
        doc.step = arg; await doc.save();
        return { toast: "", view: stepView(doc, "", tz, now) };
    }
    if (op === "m") {
        if (doc.status === "scheduled" || doc.status === "draft") return { toast: "", view: viewOf(doc, tz, now) };
        return { toast: "It has already been sent." };
    }
    if (op === "ok") {
        if (doc.status !== "draft") return { toast: "Already scheduled." };
        const why = missing(doc, now);
        if (why) {
            if (why.startsWith("That time")) { doc.dueAt = null; doc.step = "when"; await doc.save(); }
            return { toast: why, view: stepView(doc, why, tz, now) };
        }
        doc.status = "scheduled"; doc.step = "ready"; await doc.save();
        return { toast: "✅ Scheduled", view: { text: `✅ <b>Scheduled.</b>\n\n${summaryOf(doc, tz)}\n\nIt goes out from the tablet's normal WhatsApp at that time (or as soon as the tablet is free and online).`, reply_markup: { inline_keyboard: [[btn("📋 Reminders", "rm:list"), btn("➕ New reminder", "rm:new")]] } } };
    }
    return { toast: "Unknown button." };
}

/* ---------- used by the website API as well ---------- */

const KINDS = ["reminder", "task"];
const MAX_REPEAT = 365;
const HISTORY_KEEP = 30;
const intOf = (v) => (v === undefined || v === null || v === "" ? 0 : Number(v));

/**
 * Who gets it: one of the saved people, the linked lead ("lead"), or any number ("custom", with phone and name).
 * Returns { contact, name, phone } or { error }.
 */
function recipientOf({ contact, phone, name }, lead) {
    if (contact === "lead") {
        if (!lead) return { error: "Link a lead to send it to the lead." };
        const p = sender.normalizePhone(lead.phone);
        if (!p) return { error: "The lead has no valid phone number." };
        return { contact: "lead", name: lead.name || "+" + p, phone: p };
    }
    if (contact === "custom") {
        const p = sender.normalizePhone(phone);
        if (!p) return { error: "Give a valid 10-digit mobile number." };
        return { contact: "custom", name: String(name || "").trim().slice(0, 80) || "+" + p, phone: p };
    }
    const c = contactOf(contact);
    if (!c) return { error: "Pick who gets it." };
    return { contact: c.key, name: c.name, phone: c.phone };
}

/** Checks what a website request sent. Returns { error } or the fields to save. */
function checkFields(f, now = Date.now(), tz = DEFAULT_TZ, lead = null) {
    const who = recipientOf(f || {}, lead);
    if (who.error) return who;
    const title = String(f.title || "").trim().slice(0, 120);
    const body = String(f.text || "").trim().slice(0, 900);
    if (!body && !title) return { error: "Write the message." };
    const kind = f.kind === undefined ? "reminder" : f.kind;
    if (!KINDS.includes(kind)) return { error: "Pick reminder or task." };
    const repeatDays = intOf(f.repeatDays);
    if (!Number.isInteger(repeatDays) || repeatDays < 0 || repeatDays > MAX_REPEAT) return { error: `Repeat every 0 to ${MAX_REPEAT} days (0 = once).` };
    const r = parseWhen(f.when, now, tz);
    if (r.error) return { error: r.error };
    return { ...who, title, text: body || title, kind, repeatDays, withLead: f.withLead !== false, dueAt: new Date(r.dueAt) };
}

/** The lead a reminder is linked to (any lead in Stashr Leads / the Leads app). null when none or not found. */
async function leadOf(id) {
    if (!id || !/^[a-f0-9]{24}$/.test(String(id))) return null;
    try { return await require("../models/Lead").findById(id).lean(); } catch { return null; }
}
const MAX_LEADS = 10;
/** Leads to link from fields: leadIds (a list or "a,b") or, as before, leadId. undefined = not given. */
function leadIdsOf(f) {
    if (f.leadIds !== undefined) return (Array.isArray(f.leadIds) ? f.leadIds : String(f.leadIds || "").split(",")).map((x) => String(x || "").trim()).filter(Boolean);
    if (f.leadId !== undefined) return f.leadId ? [String(f.leadId)] : [];
    return undefined;
}
async function leadsOf(ids) {
    const uniq = [...new Set(ids)];
    if (uniq.length > MAX_LEADS) return { error: `Link at most ${MAX_LEADS} leads.` };
    const found = [];
    for (const id of uniq) { const l = await leadOf(id); if (!l) return { error: "That lead was not found." }; found.push(l); }
    return { leads: found };
}
/** The leads stored on a reminder (older ones have only leadId). */
const storedLeads = (r) => (r.leads && r.leads.length ? r.leads.map((l) => ({ _id: l.id, name: l.name, phone: l.phone, sourceType: l.sourceType || "" }))
    : r.leadId ? [{ _id: r.leadId, name: r.leadName, phone: r.leadPhone, sourceType: "" }] : []);
const leadFields = (leads) => {
    const first = leads[0];
    return {
        leadId: first ? first._id : null, leadName: first ? first.name || "" : "", leadPhone: first ? first.phone || "" : "",
        leads: leads.map((l) => ({ id: l._id, name: l.name || "", phone: l.phone || "", sourceType: leadSourceType(l.origin) }))
    };
};
const oneLeadForContact = (f, leads) => (f.contact === "lead" && leads.length > 1 ? { error: "To send it to the lead, link just one lead." } : null);

async function createScheduled(owner, fields, who = "", via = "web", now = Date.now()) {
    const tz = await tzOf(owner);
    const got = await leadsOf(leadIdsOf(fields) || []);
    if (got.error) return got;
    const bad = oneLeadForContact(fields, got.leads);
    if (bad) return bad;
    const ok = checkFields(fields, now, tz, got.leads[0] || null);
    if (ok.error) return ok;
    const purpose = fields.purpose === "lead-follow-up" ? "lead-follow-up" : "reminder";
    const doc = await Reminder.create({ owner, status: "scheduled", step: "ready", ...ok, purpose, ...leadFields(got.leads), createdBy: String(who).slice(0, 80), via });
    return { reminder: doc };
}

/** Changes a reminder that is waiting (or failed: it is put back in line). Any of the create fields. */
async function updateScheduled(owner, id, fields, now = Date.now()) {
    const doc = await Reminder.findOne({ _id: id, owner });
    if (!doc) return { error: "Reminder not found.", status: 404 };
    if (doc.status !== "scheduled" && doc.status !== "failed") return { error: "Only a reminder that is waiting (or failed) can be changed.", status: 409 };
    const tz = await tzOf(owner);
    const pick = (k) => (fields[k] !== undefined ? fields[k] : doc[k]);
    const ids = leadIdsOf(fields);
    let leads;
    if (ids !== undefined) { const got = await leadsOf(ids); if (got.error) return got; leads = got.leads; }
    else leads = await Promise.all(storedLeads(doc).map(async (l) => (await leadOf(l._id)) || l));
    const merged = {
        contact: pick("contact"), phone: fields.phone !== undefined ? fields.phone : doc.phone, name: fields.name !== undefined ? fields.name : doc.name,
        title: pick("title"), text: pick("text"), kind: pick("kind"), repeatDays: pick("repeatDays"), withLead: pick("withLead"),
        when: fields.when !== undefined ? fields.when : "+1m"
    };
    const bad = oneLeadForContact(merged, leads);
    if (bad) return bad;
    const ok = checkFields(merged, now, tz, leads[0] || null);
    if (ok.error) return ok;
    if (fields.when === undefined) ok.dueAt = doc.status === "failed" && doc.dueAt < new Date(now) ? new Date(now) : doc.dueAt;
    Object.assign(doc, ok, leadFields(leads), { status: "scheduled", error: doc.status === "failed" ? "" : doc.error, sendId: null });
    await doc.save();
    return { reminder: doc };
}

async function cancelReminder(owner, id) {
    const doc = await Reminder.findOne({ _id: id, owner });
    if (!doc) return { error: "Reminder not found.", status: 404 };
    if (!["scheduled", "draft", "failed"].includes(doc.status)) return { error: "It is already being sent, was sent or is done.", status: 409 };
    doc.status = "cancelled"; await doc.save();
    return { reminder: doc };
}

/** A task (or a repeating reminder) is finished: it stops repeating. */
async function markDone(owner, id, now = Date.now()) {
    const doc = await Reminder.findOne({ _id: id, owner });
    if (!doc) return { error: "Reminder not found.", status: 404 };
    if (doc.status === "sending") return { error: "It is being sent right now. Try again in a minute.", status: 409 };
    if (doc.status === "cancelled") return { error: "It was cancelled.", status: 409 };
    doc.status = "done"; doc.doneAt = new Date(now); await doc.save();
    return { reminder: doc };
}

/** Puts a reminder at the front of the line: it goes out within a minute (one WhatsApp at a time, a minute apart). */
async function sendNow(owner, id, now = Date.now()) {
    const doc = await Reminder.findOne({ _id: id, owner });
    if (!doc) return { error: "Reminder not found.", status: 404 };
    if (!["scheduled", "failed", "sent", "done"].includes(doc.status)) return { error: "It is being sent already or was cancelled.", status: 409 };
    Object.assign(doc, { status: "scheduled", dueAt: new Date(now), error: "", sendId: null, doneAt: null });
    await doc.save();
    return { reminder: doc };
}

async function listFor(owner, limit = 200) {
    return Reminder.find({ owner, status: { $ne: "draft" } }).sort({ dueAt: -1 }).limit(limit).lean();
}

/** The next day of a repeating reminder: its time moved on by repeatDays until it is in the future. */
function nextDue(dueAt, repeatDays, now) {
    const step = repeatDays * 24 * 3600 * 1000;
    let t = new Date(dueAt).getTime();
    if (!Number.isFinite(t)) t = now;
    do t += step; while (t <= now);
    return new Date(t);
}

/** After a send: counts it, keeps its history and, for a repeating one, sets the next day. */
async function settle(r, ok, error, now) {
    const at = new Date(now);
    const hist = [...(r.history || []), { at, status: ok ? "sent" : "failed", error: ok ? "" : String(error || "").slice(0, 200) }].slice(-HISTORY_KEEP);
    const set = { history: hist, sendId: null };
    const fresh = await Reminder.findById(r._id).select("status").lean();
    const stopped = fresh && (fresh.status === "done" || fresh.status === "cancelled");
    if (ok) Object.assign(set, { sentCount: (r.sentCount || 0) + 1, lastSentAt: at, sentAt: at, error: "" });
    else set.error = String(error || "Not sent").slice(0, 300);
    if (stopped) { /* finished while it was being sent: keep its status */ }
    else if (r.repeatDays > 0) Object.assign(set, { status: "scheduled", dueAt: nextDue(r.dueAt, r.repeatDays, now) });
    else set.status = ok ? "sent" : "failed";
    await Reminder.updateOne({ _id: r._id }, { $set: set });
}

/** The WhatsApp text: the title, the message and, for a linked lead sent to someone else, the lead's details. */
async function messageOf(r) {
    if (r.digestMonth) return require("./leadFollowUps").digestText(r.digestMonth);
    const head = r.title && r.title !== r.text ? `*${r.title}*\n` : "";
    let out = (r.kind === "task" ? "✅ Task: " : "") + head + r.text;
    const linked = storedLeads(r);
    if (linked.length && r.withLead !== false && r.contact !== "lead") {
        const { leadText, placeOf } = require("./leadWhatsApp");
        for (const [i, l] of linked.entries()) {
            const lead = (await leadOf(l._id)) || l;
            out += "\n\n" + (linked.length > 1 ? `*Lead ${i + 1} of ${linked.length}*\n` : "") + leadText(lead, "", await placeOf(lead));
        }
    }
    return out.slice(0, linked.length > 1 ? 3500 : 1800);
}

/* ---------- the sending side (run every minute by the home sweep) ---------- */

/** Updates reminders that were handed to the tablet, from what the tablet answered. */
async function reconcile(now = Date.now()) {
    const rows = await Reminder.find({ status: "sending", contact: { $nin: telegramKeys() } }).lean();
    for (const r of rows) {
        const send = r.sendId ? await WaSend.findById(r.sendId).lean() : null;
        if (!send) { await settle(r, false, "The send record was lost", now); continue; }
        if (send.status === "sent") await settle(r, true, "", send.doneAt ? new Date(send.doneAt).getTime() : now);
        else if (send.status === "failed") await settle(r, false, send.result || "WhatsApp did not send it", now);
    }
}

/** Sends the next due reminder of one account, if the tablet is free and online. Returns the send, or null. */
async function dispatchDue(owner, now = Date.now()) {
    if (await WaSend.exists({ owner, status: "queued", kind: "reminder" })) return null;
    const tablet = await sender.tabletOf(owner, now);
    if (!tablet) return null;
    const screenBusy = (tablet.commands || []).some((c) => home.HEAVY.has(c.type) && c.status === "sent"
        && now - new Date(c.sentAt || c.createdAt).getTime() < home.HEAVY_STUCK_MS);
    if (screenBusy) return null; // finish an active action, then the reminder gets first place
    const last = await WaSend.findOne({ owner, status: "sent" }).sort({ doneAt: -1 }).select("doneAt").lean();
    if (last && last.doneAt && now - new Date(last.doneAt).getTime() < MIN_GAP_MS) return null;
    const r = await Reminder.findOneAndUpdate({ owner, status: "scheduled", contact: { $nin: telegramKeys() }, dueAt: { $lte: new Date(now) } },
        { $set: { status: "sending" }, $inc: { attempts: 1 } }, { sort: { dueAt: 1 }, returnDocument: "after" });
    if (!r) return null;
    const tz = await tzOf(owner);
    const contact = contactOf(r.contact) || {};
    const send = await sender.dispatch({ owner, tablet, sheet: null, recipient: null, phone: r.phone, name: r.name, text: await messageOf(r), kind: "reminder", day: dateKey(now, tz), now, account: "normal", archiveAfter: false, group: contact.channel === "group" ? contact.name : "" });
    if (!send) { await Reminder.updateOne({ _id: r._id }, { $set: { status: "scheduled" } }); return null; }
    await Reminder.updateOne({ _id: r._id }, { $set: { sendId: send._id } });
    return send;
}

/** The Telegram card for a reminder: a box with a quote, not the WhatsApp text. */
function reminderCard(r, tz) {
    return ["🔔 <b>REMINDER</b>", "━━━━━━━━━━━━━━", `<i>For:</i> <b>${esc(r.name)}</b>`, `<i>When:</i> ${esc(fmtWhen(r.dueAt, tz))}`,
        ...(r.title && r.title !== r.text ? [`<b>${esc(r.title)}</b>`] : []), "", `<blockquote>${esc(r.text)}</blockquote>`,
        ...storedLeads(r).map((l, i, all) => `<i>Lead${all.length > 1 ? " " + (i + 1) : ""}:</i> ${esc(l.name || "")} ${esc(l.phone || "")}`), "━━━━━━━━━━━━━━", "<i>Stashr · Telegram reminder</i>"].join("\n");
}

/** Sends the next due Telegram reminder of one account to its linked chat. No tablet or WhatsApp queue involved. */
async function sendTelegramDue(owner, now = Date.now()) {
    const r = await Reminder.findOneAndUpdate({ owner, status: "scheduled", contact: { $in: telegramKeys() }, dueAt: { $lte: new Date(now) } },
        { $set: { status: "sending" }, $inc: { attempts: 1 } }, { sort: { dueAt: 1 }, returnDocument: "after" });
    if (!r) return false;
    let ok = false;
    try {
        const User = require("../models/schema");
        const bot = require("./telegramBot");
        const user = await User.findById(owner);
        ok = user ? await bot.sendReminderCard(user, reminderCard(r, await tzOf(owner))) : false;
    } catch (e) { console.log("[reminders] telegram send failed:", e.message); ok = false; }
    await settle(r, ok, "Telegram did not accept the reminder", now);
    return ok;
}

async function tickAll(now = Date.now()) {
    await reconcile(now);
    const owners = await Reminder.distinct("owner", { status: "scheduled", dueAt: { $lte: new Date(now) } });
    for (const owner of owners) {
        try { await sendTelegramDue(owner, now); } catch (e) { console.log("[reminders] telegram failed:", e.message); }
        try { await dispatchDue(owner, now); } catch (e) { console.log("[reminders] send failed:", e.message); }
    }
}

module.exports = {
    storedLeads, MAX_LEADS,
    CONTACTS, DEFAULT_TZ, zonedParts, zonedToUtc, parseWhen, presetDue, nextStep, missing, fmtWhen, checkFields,
    start, list, textInput, callback, createScheduled, updateScheduled, cancelReminder, listFor, markDone, sendNow,
    reconcile, dispatchDue, tickAll, viewOf, nextDue, messageOf, tzOf, contactOf, MAX_REPEAT
};

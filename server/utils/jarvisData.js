/**
 * What Jarvis can read from the rest of Stashr, as short plain sentences it can say out loud. Read-only, except reminders, which
 * Jarvis creates only after the owner's "yes" (utils/jarvis.js). Passwords and the vault are never read here.
 *
 *   money     this month's spending, income and top categories (Stashr Money)
 *   bills     bills due in the next 10 days
 *   reminders the WhatsApp/Telegram reminders waiting to go out
 *   linkedin  today's LinkedIn auto-apply
 *   whatsapp  today's WhatsApp sends from the tablet
 *   servers   the servers and websites Stashr watches
 */
const AREAS = ["money", "bills", "reminders", "linkedin", "whatsapp", "servers"];

const rupees = (n) => "₹" + Math.round(Number(n) || 0).toLocaleString("en-IN");
/** Telegram HTML and emoji bullets out, so the text reads well and can be spoken. */
const plain = (s) => String(s || "").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

/** Sentences from a month's money summary (expenses.summarize). Pure, for the tests. */
const monthName = (m) => { const [y, mo] = String(m).split("-").map(Number); return mo ? new Date(Date.UTC(y, mo - 1, 15)).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }) : String(m); };

function moneyLine(rawMonth, totals, uncategorized = 0) {
    const month = monthName(rawMonth);
    if (!totals || (!totals.debit && !totals.credit)) return `No spending is recorded for ${month} yet.`;
    const top = (totals.byCategory || []).filter((c) => c.category !== "Reversed").slice(0, 3).map((c) => `${c.category} ${rupees(c.amount)}`);
    return [`So far in ${month} you've spent ${rupees(totals.debit)}. Money in was ${rupees(totals.credit)}, money out ${rupees(totals.debit)}.`,
        top.length ? `Most went on ${top.join(", ")}.` : "",
        totals.flagged ? `${totals.flagged} entries need checking.` : "",
        uncategorized ? `${uncategorized} have no category yet.` : ""].filter(Boolean).join(" ");
}

/** Sentences from the bills due (bills.publicBill rows). Pure. */
function billsLine(due) {
    const open = (due || []).filter((b) => b.status === "unpaid");
    if (!open.length) return "No bills are due in the next 10 days.";
    const when = (b) => (b.daysLeft < 0 ? `${-b.daysLeft} days overdue` : b.daysLeft === 0 ? "due today" : b.daysLeft === 1 ? "due tomorrow" : `due in ${b.daysLeft} days`);
    return `${open.length} bill${open.length > 1 ? "s" : ""} to pay: ` + open.slice(0, 6).map((b) => `${b.name}${b.amount ? " " + rupees(b.amount) : ""}, ${when(b)}`).join("; ") + ".";
}

/**
 * The account with only the fields asked for: the whole account document is many MB (monitoring history, the vault) and took
 * ~48 s to load on the server; the data key alone is instant.
 */
async function userOf(owner, fields = "dataKey") {
    const User = require("../models/schema");
    const user = await User.findById(owner).select(fields);
    if (!user) throw new Error("account not found");
    return user;
}

/** This month's money in numbers: { month, totals: { debit, credit, byCategory, flagged }, uncategorized }. Kept 3 minutes. */
const moneyKept = new Map();
async function moneyTotals(owner) {
    const k = String(owner), hit = moneyKept.get(k);
    if (hit && Date.now() - hit.at < 3 * 60 * 1000) return hit.value;
    const ex = require("./expenses");
    const router = require("../router/expenses");
    const user = await userOf(owner);
    const s = await router.settingsOf(owner);
    const { st } = await router.storeFor({ rootUser: user }, s);
    const all = await st.list();
    const month = ex.ist(Date.now()).slice(0, 7);
    const { hidden } = ex.reversedPairs(all);
    const rows = all.filter((t) => t.month === month && !hidden.has(t.index));
    const value = { month, totals: ex.summarize(rows), uncategorized: rows.filter((t) => !ex.DOUBTFUL.includes(t.status) && t.category === "Uncategorized").length };
    moneyKept.set(k, { value, at: Date.now() });
    return value;
}

/** Answers that are slow to work out are kept a few minutes (money: ~5 s to decrypt the month; servers: asks Render). */
const cache = new Map();
const TTL = { money: 3 * 60 * 1000, servers: 5 * 60 * 1000, bills: 3 * 60 * 1000 };

const READERS = {
    async money(owner) {
        const t = await moneyTotals(owner);
        return moneyLine(t.month, t.totals, t.uncategorized);
    },
    async bills(owner) {
        const bills = require("./bills");
        const user = await userOf(owner);
        const key = await user.getDataKey(), today = bills.ist(Date.now());
        const docs = await bills.dueList(owner, today, 10);
        // Only the name, amount and date are used: never the account number or notes.
        return billsLine(docs.map((d) => { const b = bills.publicBill(d, key, today, 10); return { name: b.name, amount: b.amount, status: b.status, daysLeft: b.daysLeft }; }));
    },
    async reminders(owner) {
        const r = require("./reminders");
        const Reminder = require("../models/reminder");
        const upcoming = await Reminder.find({ owner, status: { $in: ["scheduled", "sending"] } }).sort({ dueAt: 1 }).limit(6).lean();
        if (!upcoming.length) return "No reminders are waiting.";
        return `${upcoming.length} reminder${upcoming.length > 1 ? "s" : ""} waiting: ` + upcoming.map((x) => `${r.fmtWhen(x.dueAt, r.DEFAULT_TZ)} to ${x.name}: ${String(x.text).slice(0, 60)}`).join("; ") + ".";
    },
    async linkedin(owner) { return plain(await require("./linkedin").statusText(owner)).split("\n").slice(0, 6).join(" "); },
    async whatsapp(owner) {
        const wa = require("./waSender");
        const automation = require("./homeAutomation");
        const s = await wa.settingsOf(owner);
        const local = automation.localParts(Date.now(), s.timezone || "Asia/Kolkata");
        return plain(await wa.buildReport(owner, s, local, Date.now())).split("\n").slice(0, 8).join(" ");
    },
    async servers(owner) {
        const bot = require("./telegramBot");
        const T = require("./telegramText");
        const snap = await bot.snapshot(await userOf(owner, "dataKey renderAccounts renderMetricHistory renderIncidents projects"));
        const sum = T.summarize(snap);
        if (!snap.services.length) return "No servers are connected to Stashr yet.";
        const bad = sum.problems.slice(0, 4).map((p) => `${p.name} ${p.text}`);
        return `${sum.healthy} of ${sum.checked} checked servers are healthy${sum.suspended ? `, ${sum.suspended} suspended` : ""}.` + (bad.length ? ` Problems: ${bad.join("; ")}.` : " No problems.") + (sum.openIncidents ? ` ${sum.openIncidents} open incidents.` : "");
    }
};

/** -> a short text about that area, or a plain sentence saying it could not be read. */
async function read(owner, area) {
    const a = String(area || "").toLowerCase().trim();
    const key = AREAS.find((x) => a === x || a.startsWith(x.slice(0, 4))) || (/(spend|expense|kharch|paisa|balance|salary)/.test(a) ? "money" : /(bill)/.test(a) ? "bills" : /(server|site|website|deploy|project)/.test(a) ? "servers" : /(job|apply)/.test(a) ? "linkedin" : /(remind|yaad)/.test(a) ? "reminders" : /(whatsapp|wa)/.test(a) ? "whatsapp" : null);
    if (!key) return { text: `I can read: ${AREAS.join(", ")}.` };
    const ck = String(owner) + "|" + key, hit = cache.get(ck);
    if (hit && Date.now() - hit.at < (TTL[key] || 0)) return { area: key, text: hit.text, cached: true };
    try {
        const text = await READERS[key](owner);
        if (TTL[key]) cache.set(ck, { text, at: Date.now() });
        return { area: key, text };
    }
    catch (e) { return { area: key, text: `I could not read ${key} right now${e && e.status === 400 ? ": " + e.message : ""}.` }; }
}

/** Who a reminder can go to, by a spoken name ("mummy", "papa", "family group"). -> contact key or null. Pure. */
function reminderContact(name) {
    const n = String(name || "").toLowerCase();
    if (/\b(me|mujhe|myself|tanush|self)\b/.test(n)) return "tanush";
    if (/\b(mom|mummy|mumma|maa|mukta|mother)\b/.test(n)) return "mom";
    if (/\b(dad|papa|father|parveen|pitaji)\b/.test(n)) return "dad";
    if (/\bshine/.test(n)) return "shineone";
    if (/\b(group|family|we three|wethree|sab)\b/.test(n)) return "wethree";
    return null;
}

/** "in 2 hours", "+30m", "kal 9 baje" -> the formats reminders.parseWhen takes. Pure. */
function whenText(raw, now = Date.now(), tz = "Asia/Kolkata") {
    const t = String(raw || "").toLowerCase().trim();
    let m = /(\d{1,4})\s*(m|min|mins|minute|minutes|minat|h|hr|hrs|hour|hours|ghante|ghanta)\b/.exec(t);
    if (m && !/\d{1,2}[:.]\d{2}|baje|am|pm/.test(t)) return `+${m[1]}${/^(m)/.test(m[2]) ? "m" : "h"}`;
    m = /(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|baje)?/.exec(t);
    if (!m) return t;
    let h = Number(m[1]); const mi = Number(m[2] || 0);
    if (m[3] === "pm" && h < 12) h += 12;
    if (m[3] === "am" && h === 12) h = 0;
    const tomorrow = /\b(tomorrow|kal)\b/.test(t);
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(now)).reduce((o, p) => ((o[p.type] = p.value), o), {});
    let day = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
    const nowMin = Number(parts.hour) * 60 + Number(parts.minute);
    if (tomorrow || h * 60 + mi <= nowMin) day = new Date(day.getTime() + 86400000);
    const pad = (x) => String(x).padStart(2, "0");
    return `${pad(day.getUTCDate())}/${pad(day.getUTCMonth() + 1)}/${day.getUTCFullYear()} ${pad(h)}:${pad(mi)}`;
}

module.exports = { cache, AREAS, read, moneyTotals, moneyLine, billsLine, plain, reminderContact, whenText };

/*
 * What reaches Telegram from Stashr Home, and how: one short human line per thing that matters, nothing that does not, and the quiet things gathered into one tidy note.
 * (The full report is only ever sent when asked for: /report, /week, and the morning brief and weekly report you switch on.)
 *
 *   urgent    sent at once, whatever the hour, never held: the camera saw someone, a message that did not go out, the TV on with nobody home, an unknown device on the Wi-Fi
 *   normal    sent at once as one line: someone is almost home / reached home / left, reached or left a place, a TV limit, the camera switched on or off, a device went offline
 *   low       the small stuff (a TV turned on or went to standby, a movie added, an upload, a phone paired): held and sent together as ONE note, at most once an hour
 *
 * Telegram detail (Smart home → Alerts):  quiet = urgent and arrivals / leaves only · balanced (the default) = the above · everything = low things at once too.
 * Never spam: the same line is sent once within 15 minutes, no more than 6 normal lines an hour (the rest join the next note), and low things wait through the night.
 */
const TelegramNotification = require("../models/TelegramNotification");

const URGENT = new Set(["camera", "place_failed", "empty_home", "lan_new", "night_device"]);
const PEOPLE = new Set(["arrived", "eta", "presence_home", "presence_away", "place_arrived", "place_left", "learned_arrived", "learned_left"]);
const NORMAL = new Set([...PEOPLE, "place", "tv_limit", "tv_late", "camera_auto", "offline", "wifi_test", "late", "automation", "map_zone"]);
const LOW = new Set(["online", "standby", "movie_added", "movie_removed", "upload", "paired", "unpaired", "tv_on", "camera_shot", "sync_paused", "sync_resumed"]);

const DEDUPE_MS = 15 * 60 * 1000;
const NORMAL_PER_HOUR = 6;
const DIGEST_EVERY_MS = 60 * 60 * 1000;
const DIGEST_AT_COUNT = 12;
const DIGEST_LINES = 8;

const esc = (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** "urgent" | "normal" | "low" | "timeline" (never on Telegram). An unknown kind that asked to notify is normal, one that did not is timeline only. */
function tierOf(kind, notifyAsked = false) {
    const { TIMELINE_ONLY } = require("./homeEvents");
    if (TIMELINE_ONLY.has(kind)) return "timeline";
    if (URGENT.has(kind)) return "urgent";
    if (NORMAL.has(kind)) return "normal";
    if (LOW.has(kind)) return "low";
    return notifyAsked ? "normal" : "low";
}

/** quiet | balanced | everything, from the settings (the old "every update" switch off means quiet). */
function detailOf(settings) {
    const a = (settings && settings.alerts) || {};
    if (a.detail === "quiet" || a.detail === "balanced" || a.detail === "everything") return a.detail;
    return a.everything === false ? "quiet" : "balanced";
}

/** Whether this tier goes out at once, waits for the note, or is dropped, at this level of detail. */
function plan(tier, kind, detail) {
    if (tier === "timeline") return "never";
    if (tier === "urgent") return "now";
    if (detail === "quiet") return PEOPLE.has(kind) ? "now" : "never";
    if (tier === "normal") return "now";
    return detail === "everything" ? "now" : "note";
}

/* ───────── the words ───────── */

/** 3:41 pm, in the household's time zone. */
function humanTime(ms, tz = "Asia/Kolkata") {
    try { return new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).replace(/\s?([ap])m/i, (m, x) => " " + x.toLowerCase() + "m"); }
    catch (e) { return ""; }
}

const clean = (text) => String(text || "").replace(/^[\s⚪🟢🟠🔴📣•\-–·]+/u, "").replace(/\s+/g, " ").trim();

/** The text as one friendly line, without the time: [emoji, sentence]. */
function sentence(kind, text, person = "") {
    const t = clean(text);
    let m;
    if ((m = /^Open the door:\s*(.+?)\s+arrived home$/i.exec(t))) return ["🔑", `${m[1]} has reached home. Open the door`];
    if ((m = /^(.+?) is arriving in (\d+) mins?$/i.exec(t))) return ["🚗", `${m[1]} will be home in about ${m[2]} min`];
    if ((m = /^(.+?) is about to arrive$/i.exec(t))) return ["🚗", `${m[1]} is almost home`];
    if ((m = /^(.+?) left home(?: \(([\d.]+) km away\))?$/i.exec(t))) return ["👋", `${m[1]} left home${m[2] ? ` (${m[2]} km away)` : ""}`];
    if ((m = /^(.+?) (?:is|reached|came) home$/i.exec(t)) || (m = /^(.+?) reached home$/i.exec(t))) return ["🏠", `${m[1]} is home`];
    if ((m = /^📍\s*(.+)$/u.exec(String(text || "")))) return ["📍", clean(m[1]).replace(/ · \d\d:\d\d(?= ·|$)/, "")];
    if ((m = /^🚪\s*(.+)$/u.exec(String(text || "")))) return ["🚪", clean(m[1]).replace(/ · \d\d:\d\d(?= ·|$)/, "")];
    if (kind === "camera") return ["📸", t.replace(/^📸\s*/u, "")];
    if (kind === "offline") return ["⚠️", t.replace(/^⚠️\s*/u, "").replace(/ \(no signal since [^)]*\)/, "")];
    if (kind === "place_failed") return ["❌", t];
    if (kind === "empty_home") return ["📺", t];
    if (kind === "camera_auto") return ["📷", t];
    if (kind === "tv_limit" || kind === "tv_late") return ["⏰", t];
    if (kind === "online" || kind === "standby") return ["📺", t];
    if (kind === "movie_added" || kind === "movie_removed" || kind === "upload") return ["🎬", t.replace(/^(Movie on the USB drive|Movie removed from the USB drive|Uploaded to the USB drive):\s*/i, (x, a) => (/removed/i.test(a) ? "Movie removed: " : /Uploaded/i.test(a) ? "Uploaded: " : "Movie added: "))];
    if (kind === "lan_new") return ["🆕", t];
    if (kind === "paired" || kind === "unpaired") return ["🔗", t];
    return ["🏠", t];
}

/** One Telegram message for one event: an emoji, the sentence in plain words, and the time. No title, no report. */
function line(kind, text, { at = Date.now(), tz = "Asia/Kolkata", person = "" } = {}) {
    const [emoji, said] = sentence(kind, text, person);
    const when = humanTime(at, tz);
    return `${emoji} ${esc(said)}${when ? ` · <i>${when}</i>` : ""}`;
}

/** The note of quiet things: one message, newest last, repeats folded, at most 8 lines. items: [{ at, kind, text }] */
function note(items, { tz = "Asia/Kolkata", now = Date.now() } = {}) {
    const seen = new Map();
    for (const it of items) {
        const [emoji, said] = sentence(it.kind, it.text);
        const key = said;
        const e = seen.get(key);
        if (e) { e.n++; e.at = it.at; } else seen.set(key, { emoji, said, at: it.at, n: 1 });
    }
    const rows = [...seen.values()].sort((a, b) => a.at - b.at);
    const shown = rows.slice(-DIGEST_LINES);
    const hidden = rows.length - shown.length;
    const span = items.length ? Math.max(0, now - Math.min(...items.map((x) => x.at))) : 0;
    const head = span >= 3600000 * 2 ? `last ${Math.round(span / 3600000)} hours` : "past hour";
    return `🗒 <b>Quietly noted</b> · ${head}\n` + shown.map((r) => `${r.emoji} ${esc(r.said)}${r.n > 1 ? ` ×${r.n}` : ""} · <i>${humanTime(r.at, tz)}</i>`).join("\n") + (hidden > 0 ? `\n…and ${hidden} more on the Home timeline.` : "");
}

/* ───────── delivering ───────── */

const sentTimes = new Map();      // owner -> [ms] of the normal lines sent in the last hour
const recent = new Map();         // "owner|text" -> ms: the same line within 15 minutes is not sent twice

const inNight = (settings, now) => {
    const a = (settings && settings.alerts) || {};
    const automation = require("./homeAutomation");
    if (!automation.okTime(a.nightFrom) || !automation.okTime(a.nightTo)) return false;
    const mins = automation.localParts(now, settings.timezone || "Asia/Kolkata").minutes;
    return require("./home").inWindow(mins, automation.toMinutes(a.nightFrom), automation.toMinutes(a.nightTo));
};

/** Holds a quiet thing for the next note (a row that is not sent, so it is neither retried nor shown as a failure). */
async function hold(owner, ev, tz) {
    try {
        await TelegramNotification.create({ owner, category: "home", title: ev.kind, body: String(ev.text).slice(0, 300), status: "held", dedupeKey: `held:${ev.kind}:${Math.floor(ev.at / 600000)}:${require("node:crypto").createHash("md5").update(String(ev.text)).digest("hex").slice(0, 10)}`, nextAttemptAt: new Date(ev.at), createdAt: new Date(ev.at) });
        return true;
    } catch (e) { return false; }                       // a duplicate key: the same thing was already held
}

/**
 * One event arrives. Decides what happens to it and does it. Returns "sent" | "held" | "dropped" | "timeline".
 * `ev` = { kind, text, at, person, notify }.
 */
async function deliver(owner, ev, { now = Date.now() } = {}) {
    try {
        const automation = require("./homeAutomation");
        const settings = await automation.settingsOf(owner);
        const tz = settings.timezone || "Asia/Kolkata", at = ev.at ? new Date(ev.at).getTime() : now;
        const tier = tierOf(ev.kind, ev.notify === true);
        const what = plan(tier, ev.kind, detailOf(settings));
        if (what === "never") return tier === "timeline" ? "timeline" : "dropped";
        const item = { kind: ev.kind, text: ev.text, at };
        if (what === "note") return (await hold(owner, item, tz)) ? "held" : "dropped";
        // Not the same line twice in a quarter of an hour.
        const key = owner + "|" + ev.kind + "|" + clean(ev.text);
        const last = recent.get(key);
        if (last && now - last < DEDUPE_MS) return "dropped";
        // At most 6 normal lines an hour; the rest wait for the note.
        if (tier === "normal") {
            const times = (sentTimes.get(String(owner)) || []).filter((t) => now - t < 3600000);
            if (times.length >= NORMAL_PER_HOUR) return (await hold(owner, item, tz)) ? "held" : "dropped";
            times.push(now); sentTimes.set(String(owner), times);
        }
        recent.set(key, now);
        if (recent.size > 2000) { for (const [k, t] of recent) if (now - t > DEDUPE_MS) recent.delete(k); }
        // The same line in the same quarter of an hour is stored once for every server (a unique key in the history), so a restart or a second
        // server copy cannot say it again. The memory check above only saves a database call.
        const dedupeKey = `feed:${ev.kind}:${Math.floor(at / DEDUPE_MS)}:${require("node:crypto").createHash("md5").update(clean(ev.text)).digest("hex").slice(0, 16)}`;
        const ok = await automation.sendTelegram(owner, line(ev.kind, ev.text, { at, tz, person: ev.person }), { dedupeKey });
        return ok ? "sent" : "dropped";
    } catch (e) { console.log("[home] feed failed:", e.message); return "dropped"; }
}

/** Sends the held things as one note when an hour has passed or enough gathered, never at night. Returns how many things it covered. */
async function flush(owner, { now = Date.now(), force = false } = {}) {
    const automation = require("./homeAutomation");
    const rows = await TelegramNotification.find({ owner, status: "held" }).sort({ createdAt: 1 }).limit(200).lean();
    if (!rows.length) return 0;
    const settings = await automation.settingsOf(owner);
    if (!force) {
        const oldest = new Date(rows[0].createdAt).getTime();
        if (now - oldest < DIGEST_EVERY_MS && rows.length < DIGEST_AT_COUNT) return 0;
        if (inNight(settings, now)) return 0;
    }
    const items = rows.map((r) => ({ at: new Date(r.createdAt).getTime(), kind: r.title, text: r.body }));
    // Every server runs the sweep: one note per account per minute, from whichever server claims it first.
    if (!force && !(await automation.claim(`feednote:${owner}:${Math.floor(now / 60000)}`).catch(() => false))) return 0;
    const ok = await automation.sendTelegram(owner, note(items, { tz: settings.timezone || "Asia/Kolkata", now }));
    if (!ok) { if (now - new Date(rows[0].createdAt).getTime() > 24 * 3600 * 1000) await TelegramNotification.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $set: { status: "failed", lastError: "not sent for a day" } }); return 0; }
    await TelegramNotification.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $set: { status: "sent", sentAt: new Date(now) } });
    return rows.length;
}

/** Every minute (from the home sweep): the owners with something held. */
async function tickAll(now = Date.now()) {
    const owners = await TelegramNotification.distinct("owner", { status: "held" });
    for (const owner of owners) { try { await flush(owner, { now }); } catch (e) { console.log("[home] note failed:", e.message); } }
}

module.exports = { tierOf, plan, detailOf, line, note, sentence, humanTime, deliver, flush, tickAll, hold, URGENT, NORMAL, LOW, _reset: () => { sentTimes.clear(); recent.clear(); } };

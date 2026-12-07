/**
 * Jarvis speaks first: the HUD's live numbers for the tablet, and short spoken alerts on the home tablet when something needs
 * attention. Runs every minute from the home sweep (utils/homeSweep.js), on the leader only (claim() keeps it once per event).
 *
 * Alerts (each at most once per event, never in quiet hours, which default to 22:30-07:30):
 *   a Stashr server or website goes down / comes back (checked every 5 minutes)
 *   the Oracle server stays above 90% CPU or 92% memory on two checks in a row
 *   bills due today or tomorrow (once a day, 10:00)
 *   a family phone below 15% battery, away from home and not charging (once a day per phone)
 *   the morning briefing (settings.jarvis.proactive.briefingAt, default 09:00)
 * Settings: settings.jarvis.proactive = { on: true, briefing: true, briefingAt: "09:00", quietFrom: "22:30", quietTo: "07:30" }.
 */
const HomeDevice = require("../models/homeDevice");

const DEFAULTS = { on: true, briefing: true, briefingAt: "09:00", quietFrom: "22:30", quietTo: "07:30" };
const settingsOf = (s) => ({ ...DEFAULTS, ...(((s || {}).jarvis || {}).proactive || {}) });
const mins = (hhmm) => { const [h, m] = String(hhmm || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); };

/** Is `minute` (0-1439) inside the quiet hours (they may cross midnight)? Pure. */
function quiet(minute, p) {
    const a = mins(p.quietFrom), b = mins(p.quietTo);
    return a === b ? false : a < b ? minute >= a && minute < b : minute >= a || minute < b;
}

/** What changed between two server checks: -> { down: [names], back: [names] }. Pure. */
function serverChanges(prev, now) {
    const names = (d) => new Set([...(d ? d.own.down : []), ...(d ? d.sites.down.map((x) => x.name) : [])]);
    const was = names(prev), is = names(now);
    return { down: [...is].filter((n) => !was.has(n)), back: prev ? [...was].filter((n) => !is.has(n)) : [] };
}

async function say(owner, text, { urgent = false } = {}) {
    const automation = require("./homeAutomation");
    const hub = (await HomeDevice.find({ owner, kind: "hub" }).sort({ lastSeen: -1 }).limit(1).lean())[0];
    if (!hub) return false;
    await automation.queue(hub, "announce", { text: String(text).slice(0, 200), speak: false, urgent }, { note: "Jarvis" }).catch(() => null);
    return true;
}

const memory = new Map();            // owner -> { hot: n, lastCheck: ms }

async function tickOwner(owner, now = Date.now()) {
    const automation = require("./homeAutomation");
    const live = require("./jarvisLive");
    const settings = await automation.settingsOf(owner);
    if ((settings.jarvis || {}).enabled === false) return;
    const p = settingsOf(settings);
    if (!p.on) return;
    const tz = settings.timezone || "Asia/Kolkata";
    const local = automation.localParts(now, tz);
    const hush = quiet(local.minutes, p);
    const m = memory.get(String(owner)) || { hot: 0, lastCheck: 0 };
    memory.set(String(owner), m);

    // Servers and sites, every 5 minutes (also keeps the HUD tile fresh).
    if (now - m.lastCheck >= 5 * 60 * 1000 && await automation.claim(`jp-srv:${owner}:${Math.floor(now / 300000)}`)) {
        m.lastCheck = now;
        const prev = live.lastServers.get(String(owner));
        const d = await live.serversData(owner).catch(() => null);
        if (d) {
            const ch = prev ? serverChanges(prev, d) : { down: [], back: [] };     // the first check after a restart is the baseline
            if (!hush && ch.down.length) await say(owner, `Heads up: ${ch.down.slice(0, 3).join(", ")} ${ch.down.length > 1 ? "are" : "is"} not answering.`, { urgent: true });
            if (!hush && ch.back.length) await say(owner, `${ch.back.slice(0, 3).join(", ")} ${ch.back.length > 1 ? "are" : "is"} back up.`);
            const hot = d.oracle && (d.oracle.cpu > 90 || d.oracle.mem > 92);
            m.hot = hot ? m.hot + 1 : 0;
            if (m.hot === 2 && !hush) await say(owner, `The Oracle server is under heavy load: ${d.oracle.cpu} percent CPU and ${d.oracle.mem} percent memory.`, { urgent: true });
        }
    }
    if (hush) return;

    // Bills due today or tomorrow, once a day at 10:00.
    if (local.minutes >= 600 && local.minutes < 610 && await automation.claim(`jp-bills:${owner}:${local.date}`)) {
        const r = await require("./jarvisData").read(owner, "bills").catch(() => null);
        if (r && /due (today|tomorrow)|overdue/.test(r.text)) await say(owner, r.text);
    }

    // Phones low on battery while away.
    const ph = await require("./dailyModelStore").phonesNow(owner, { settings, tz }).catch(() => []);
    for (const x of ph) {
        const pct = x.battery && x.battery.pct;
        if (x.state !== "home" && x.state !== "paused" && Number.isFinite(pct) && pct < 15 && !x.battery.charging && await automation.claim(`jp-bat:${owner}:${x.person}:${local.date}`))
            await say(owner, `${x.person}'s phone is at ${Math.round(pct)} percent battery and they're away from home.`);
    }

    // The morning briefing.
    const at = mins(p.briefingAt);
    if (p.briefing && local.minutes >= at && local.minutes < at + 10 && await automation.claim(`jp-brief:${owner}:${local.date}`)) {
        const text = await require("./jarvisActions").run(owner, { action: "briefing" }).then((o) => o.reply).catch(() => "");
        // The tablet shows up to 200 characters at a time: whole sentences grouped into screens of that size.
        const screens = [];
        for (const part of (text.match(/[^.!?]+[.!?]+/g) || [text]).map((x) => x.trim())) {
            if (screens.length && (screens[screens.length - 1] + " " + part).length <= 190) screens[screens.length - 1] += " " + part;
            else screens.push(part.slice(0, 190));
        }
        for (const sc of screens) await say(owner, sc);
    }
}

async function tickAll(now = Date.now()) {
    const owners = await HomeDevice.distinct("owner", { kind: "hub" });
    for (const owner of owners) await tickOwner(owner, now).catch((e) => console.log("[jarvis] proactive failed:", e.message));
}

/** The tablet HUD's live numbers (every tile is cheap: servers come from the last 5-minute check). */
async function hud(owner) {
    const automation = require("./homeAutomation");
    const settings = await automation.settingsOf(owner);
    const tz = settings.timezone || "Asia/Kolkata";
    const live = require("./jarvisLive");
    let srv = live.lastServers.get(String(owner));
    if (!srv) live.serversData(owner).catch(() => null);                         // first time: fill in the background
    const [phones, money, bills, rem] = await Promise.all([
        require("./dailyModelStore").phonesNow(owner, { settings, tz }).catch(() => []),
        require("./jarvisData").moneyTotals(owner).catch(() => null),
        require("./jarvisData").read(owner, "bills").catch(() => null),
        require("../models/reminder").findOne({ owner, status: { $in: ["scheduled", "sending"] } }).sort({ dueAt: 1 }).lean().catch(() => null)
    ]);
    return {
        at: Date.now(),
        servers: srv ? { up: srv.own.up + srv.sites.up, total: srv.own.total + srv.sites.total, down: [...srv.own.down, ...srv.sites.down.map((d) => d.name)].slice(0, 4), oracle: srv.oracle, oracleSpecs: srv.oracleSpecs || null, checkedAt: srv.at } : null,
        phones: phones.filter((x) => x.state !== "paused").map((x) => ({ person: x.person, state: x.state, place: x.place || "", km: x.distanceKm ?? null, battery: x.battery ? x.battery.pct : null, charging: Boolean(x.battery && x.battery.charging), doing: x.doingText || "" })),
        money: money ? { month: money.month, out: Math.round(money.totals.debit || 0), in: Math.round(money.totals.credit || 0) } : null,
        bills: bills ? bills.text : "",
        reminder: rem ? { text: String(rem.text || "").slice(0, 80), at: rem.dueAt, to: rem.name || "" } : null,
        proactive: settingsOf(settings)
    };
}

module.exports = { sayOnTablet: say, DEFAULTS, settingsOf, quiet, serverChanges, tickOwner, tickAll, hud };

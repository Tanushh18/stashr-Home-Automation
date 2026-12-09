/**
 * The Telegram bot's buttons, kept tidy: a short keyboard at the bottom, a "☰ More" panel with four groups (never more than six
 * buttons on one screen), and the "Family now" card (where each family phone is, what it is doing, and how far it is from yours).
 *
 *   mn:main            the four groups            mn:page:<key>   one group             mn:run:<cmd>   run that command
 *   mn:x               close the panel
 *   fm:r:<phoneId>     refresh the family card    fm:from:<id>    measure from that phone   fm:ask   ask the phones for a fresh fix
 */
const HomeDevice = require("../models/homeDevice");
const LearnedPlace = require("../models/learnedPlace");
const { phoneNow, distM } = require("./phoneNow");

const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const btn = (text, data) => ({ text, callback_data: data });
const rowsOf = (list, size) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };

/* The groups behind "☰ More". Each item is [label, command]. */
const PAGES = {
    servers: { label: "🖥 Servers", items: [["🖥 Servers", "servers"], ["🚨 Incidents", "incidents"], ["📁 Projects", "projects"], ["🚀 Deploys", "deploys"], ["🩺 Health", "health"], ["📈 Metrics", "metrics"]] },
    home: { label: "🏠 Home", items: [["👨‍👩‍👧 Family", "family"], ["📍 My places", "myplaces"], ["🧭 Coming", "coming"], ["📅 Today", "today"], ["🧠 Learned", "models"], ["💡 Insights", "insights"], ["📷 Camera on", "watch"], ["🛑 Camera off", "unwatch"]] },
    money: { label: "💰 Money & Photos", items: [["💸 Spending", "spending"], ["🗓 This month", "expensemonth"], ["🧾 Expenses", "expenses"], ["📷 Photos", "photos"], ["📥 Imports", "photoimports"]] },
    account: { label: "⚙️ Account", items: [["🔑 Passwords", "pass"], ["🔔 Updates", "updates"], ["🛡 Security", "security"], ["📖 All commands", "commands"], ["❓ Help", "help"]] }
};
const RUNNABLE = new Set(Object.values(PAGES).flatMap((p) => p.items.map((i) => i[1])));

function mainView() {
    return {
        text: "<b>☰ More</b>\nPick a group.",
        reply_markup: { inline_keyboard: [...rowsOf(Object.keys(PAGES).map((k) => btn(PAGES[k].label, `mn:page:${k}`)), 2), [btn("✖ Close", "mn:x")]] }
    };
}

function pageView(key) {
    const page = PAGES[key];
    if (!page) return mainView();
    return {
        text: `<b>${esc(page.label)}</b>`,
        reply_markup: { inline_keyboard: [...rowsOf(page.items.map(([label, cmd]) => btn(label, `mn:run:${cmd}`)), 2), [btn("‹ Back", "mn:main")]] }
    };
}

/* ---------- the family card ---------- */

const firstName = (s) => String(s || "").trim().split(/\s+/)[0] || "";
const clock = (ms, tz) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date(ms));
const ago = (min) => (min < 1 ? "just now" : min < 60 ? `${min} min ago` : min < 48 * 60 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`);
const fmtDist = (m) => (m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);

/**
 * Pure. phones: HomeDevice rows (kind "phone"). Returns { rows, me } where each row is { id, name, n (phoneNow), at: {lat, lon} | null }.
 * "Your phone" (the one distances are measured from): the one asked for, else the one named like the account owner, else the freshest fix.
 */
function buildFamily({ phones, homeSpot, places = [], tz = "Asia/Kolkata", now = Date.now(), fromId = "", userName = "" }) {
    const rows = (phones || []).map((p) => {
        const n = phoneNow({ phone: p, homeSpot, places, now, tz });
        const loc = p.status && p.status.location;
        const ok = loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon));
        return { id: String(p._id), name: n.person, n, at: ok ? { lat: Number(loc.lat), lon: Number(loc.lon) } : null };
    });
    let me = rows.find((r) => r.id === String(fromId)) || null;
    const owner = firstName(userName).toLowerCase();
    if (!me && owner) me = rows.find((r) => firstName(r.name).toLowerCase() === owner) || null;
    if (!me) me = rows.filter((r) => r.at).sort((a, b) => (a.n.fixAgeMin ?? 1e9) - (b.n.fixAgeMin ?? 1e9))[0] || rows[0] || null;
    return { rows, me };
}

function whereOf(n) {
    if (n.state === "paused") return "location sharing is off";
    if (n.state === "home") return "Home";
    if (n.state === "place") return n.place;
    if (n.state === "away") return n.distanceKm !== undefined ? `${n.distanceKm} km from home` : "away";
    return "no location yet";
}

/** The card as Telegram HTML plus its buttons. Short lines: the name and the place first, the details underneath. */
function familyCard({ rows, me }, { tz = "Asia/Kolkata", now = Date.now() } = {}) {
    if (!rows.length) return { text: "No family phones are paired yet.\nLink a phone in Stashr Location.", reply_markup: { inline_keyboard: [[btn("☰ More", "mn:main")]] } };
    const lines = [`👨‍👩‍👧 <b>Family now</b> · ${clock(now, tz)}`];
    if (me) lines.push(`<i>Distances are from ${esc(firstName(me.name))}'s phone</i>`);
    for (const r of rows) {
        const n = r.n;
        const icon = n.state === "paused" ? "⏸" : n.fresh ? "🟢" : n.state === "unknown" ? "⚪" : "🟡";
        const top = [`<b>${esc(firstName(r.name))}</b> · ${esc(whereOf(n))}`];
        if (n.doingText && n.fresh) top.push(esc(n.doingText));
        if (n.battery) top.push(`${n.battery.charging ? "⚡" : "🔋"}${n.battery.pct}%`);
        const sub = [];
        if (me && r.id === me.id) sub.push("your phone");
        else if (me && me.at && r.at) sub.push(`📏 ${fmtDist(distM(me.at, r.at))} from you`);
        if (n.fixAgeMin !== undefined) sub.push(n.fresh ? ago(n.fixAgeMin) : `⚠ last fix ${ago(n.fixAgeMin)}`);
        else if (n.silentMin) sub.push(`quiet for ${ago(n.silentMin).replace(" ago", "")}`);
        if (r.at) sub.push(`<a href="https://maps.google.com/?q=${r.at.lat},${r.at.lon}">Map</a>`);
        lines.push("", `${icon} ${top.join(" · ")}`);
        if (sub.length) lines.push(`      ${sub.join(" · ")}`);
    }
    const next = rows.length > 1 && me ? rows[(rows.findIndex((r) => r.id === me.id) + 1) % rows.length] : null;
    const kb = [[btn("🔄 Refresh", `fm:r:${me ? me.id : "x"}`), btn("📡 Fresh location", "fm:ask")]];
    if (next) kb.push([btn(`📏 Measure from ${firstName(next.name)}`, `fm:from:${next.id}`)]);
    kb.push([btn("☰ More", "mn:main")]);
    return { text: lines.join("\n"), reply_markup: { inline_keyboard: kb } };
}

/** Reads the phones and builds the card. */
async function familyView(owner, { fromId = "", userName = "", now = Date.now() } = {}) {
    const automation = require("./homeAutomation");
    const settings = await automation.settingsOf(owner);
    const tz = settings.timezone || "Asia/Kolkata";
    const phones = await HomeDevice.find({ owner, kind: "phone" }).lean();
    const learned = await LearnedPlace.findOne({ owner }).select("places").lean();
    const places = ((learned && learned.places) || []).map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, radiusM: p.radiusM }));
    return familyCard(buildFamily({ phones, homeSpot: settings.homeSpot, places, tz, now, fromId, userName }), { tz, now });
}

/**
 * A tap on a menu or family button. Returns { toast?, view?, run?, ask? }:
 * view replaces the message, run is a command the bot should now run (as if it was typed), ask means "ask the phones for a fresh fix".
 */
async function callback(owner, data, { userName = "", now = Date.now() } = {}) {
    const [kind, op, arg] = String(data || "").split(":");
    if (kind === "mn") {
        if (op === "main") return { view: mainView() };
        if (op === "page") return { view: pageView(arg) };
        if (op === "run") return RUNNABLE.has(arg) ? { run: arg } : { toast: "Unknown button." };
        if (op === "x") return { view: { text: "☰ Closed. The buttons below the chat box are still there.", reply_markup: { inline_keyboard: [] } } };
    }
    if (kind === "fm") {
        if (op === "ask") return { ask: true, toast: "Asked the phones. Tap Refresh in about 20 seconds." };
        if (op === "r" || op === "from") return { view: await familyView(owner, { fromId: arg === "x" ? "" : arg, userName, now }) };
    }
    return { toast: "This button is out of date." };
}

module.exports = { PAGES, RUNNABLE, mainView, pageView, buildFamily, familyCard, familyView, callback, fmtDist };

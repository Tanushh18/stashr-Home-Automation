/**
 * One place for every device Jarvis can reach (docs/JARVIS_UPGRADE.md): the home tablet and TV (Stashr Hub / TV apps), the family
 * phones (Stashr Location), the Mac (mac-agent, an open stream) and a laptop browser tab (the Stashr website). Each has an online
 * state, a battery where known and what it can do, so "play it on my laptop", "pause the tablet", "what's online" all resolve the
 * same way. Also here: the owner's permissions (which devices and data Jarvis may use) and Jarvis's activity log.
 *
 * Pairing stays where it was: tablet, TV and phones get a device token from a pairing code (only its hash is stored); the Mac gets
 * its own token from the Jarvis page (hash in HomeSettings.jarvis.mac), and can be unpaired from there.
 */
const CAN = {
    hub: ["music", "media", "volume", "announce", "camera", "screen", "whatsapp"],
    tv: ["youtube", "media", "volume", "apps", "movies", "message"],
    phone: ["locate", "ring", "lock", "message", "call", "open_link", "notifications"],
    mac: ["apps", "links", "search", "music", "media", "volume", "screen", "lock", "sleep", "say", "notify", "dark_mode", "brightness"],
    laptop: ["links", "youtube"]
};
const KIND_WORD = { hub: "tablet", tv: "TV", phone: "phone", mac: "Mac", laptop: "laptop" };

/* ───────── permissions ───────── */

/** What Jarvis may use (HomeSettings.jarvis.permissions). Everything is on unless the owner switched it off. */
const PERMISSIONS = [
    ["mac", "Control the Mac (apps, music, volume, lock, screen)"],
    ["tablet", "Control the home tablet (music, volume, camera, announcements)"],
    ["tv", "Control the TV"],
    ["phones", "Use the family phones (locate, ring, lock, message, call)"],
    ["messages", "Send WhatsApp, SMS and Telegram messages (always asks first)"],
    ["mail", "Read your e-mail (sender and subject only)"],
    ["notifications", "Read notifications your phones share"],
    ["web", "Search the web and read pages"]
];
function permissionsOf(settings) {
    const p = ((settings || {}).jarvis || {}).permissions || {};
    return Object.fromEntries(PERMISSIONS.map(([k]) => [k, p[k] !== false]));
}
/** The permission a tool or Stashr action needs, or "". Pure. */
function needs(tool, action = "", area = "") {
    if (tool === "stashr_do") {
        if (/^mac_/.test(action) || area === "Mac") return "mac";
        if (/^tablet_|^camera_|^announce$|^show_/.test(action) || area === "Tablet") return "tablet";
        if (/^tv_/.test(action) || area === "TV") return "tv";
        if (/^(send_whatsapp|whatsapp_report_now|telegram_test|sms_)/.test(action)) return "messages";
        if (action === "notifications") return "notifications";
        if (action === "read_page") return "web";
        return "";
    }
    if (["where_is", "refresh_location", "ring_phone", "lock_phone", "message_phone", "call_from_phone", "open_on_phone"].includes(tool)) return "phones";
    if (["media", "home", "play_youtube"].includes(tool)) return "tv";
    if (tool === "read_mail") return "mail";
    if (tool === "web_search") return "web";
    return "";
}
const DENIED = { mac: "the Mac", tablet: "the tablet", tv: "the TV", phones: "the family phones", messages: "sending messages", mail: "reading your mail", notifications: "reading notifications", web: "the web" };
const deniedReply = (perm) => `You've switched off Jarvis's access to ${DENIED[perm] || perm}. Turn it on in Jarvis → Permissions on the Stashr website.`;

/* ───────── the devices ───────── */

const batteryPct = (d) => { const b = (d.status || {}).battery; const v = b && typeof b === "object" ? b.pct : b; return Number.isFinite(Number(v)) && v !== null ? Math.round(Number(v)) : null; };

/** Every device of this owner, newest first, as one list. `deps` for the tests. */
async function list(owner, { now = Date.now(), deps = {} } = {}) {
    const HomeDevice = deps.HomeDevice || require("../models/homeDevice");
    const home = require("./home");
    const mac = deps.mac || require("./macLink");
    const laptop = deps.laptop || require("./laptopLink");
    const settings = deps.settings || await require("./homeAutomation").settingsOf(owner);
    const ticked = new Set(((settings.jarvis || {}).phones || []).map(String));
    const rows = await HomeDevice.find({ owner }).select("kind name person lastSeen online status.battery status.charging status.agent status.appVersion syncPaused fcmSet").lean();
    const out = rows.map((d) => ({
        id: String(d._id), kind: d.kind, type: KIND_WORD[d.kind] || d.kind, name: d.name || KIND_WORD[d.kind], person: d.person || "",
        online: Boolean(d.online !== false && home.isOnline(d, now)) && !d.syncPaused, lastSeen: d.lastSeen || null,
        battery: batteryPct(d), charging: Boolean(((d.status || {}).battery || {}).charging || (d.status || {}).charging),
        jarvis: d.kind !== "phone" || ticked.has(String(d._id)), paused: Boolean(d.syncPaused), push: d.kind === "phone" ? Boolean(d.fcmSet) : undefined,
        can: CAN[d.kind] || []
    }));
    const m = mac.streams && mac.streams.get(String(owner));
    const macPaired = Boolean(((settings.jarvis || {}).mac || {}).tokenHash);
    if (m || macPaired) {
        const st = (m && m.status) || {};
        out.push({ id: "mac", kind: "mac", type: "Mac", name: (m && m.name) || ((settings.jarvis || {}).mac || {}).name || "Mac", online: Boolean(m), lastSeen: m ? new Date(m.seen) : null,
            battery: Number.isFinite(st.battery) ? st.battery : null, charging: Boolean(st.charging), front: st.front || "", jarvis: true, can: CAN.mac });
    }
    const l = laptop.status(owner, now);
    if (l.online) out.push({ id: "laptop", kind: "laptop", type: "laptop", name: l.name || "Laptop", online: true, lastSeen: new Date(now - (l.seenSecAgo || 0) * 1000), battery: l.battery, charging: l.charging, jarvis: true, can: CAN.laptop });
    return out.sort((a, b) => Number(b.online) - Number(a.online) || new Date(b.lastSeen || 0) - new Date(a.lastSeen || 0));
}

const ago = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };
const said = (d) => (d.kind === "phone" ? `${d.person || d.name}'s phone` : d.kind === "hub" ? "the tablet" : d.kind === "tv" ? "the TV" : d.kind === "mac" ? "your Mac" : "your laptop tab");

/** "Online: the tablet, the TV, your Mac at 80 percent, Papa's phone. Offline: Mummy's phone for 2 h." Pure. */
function line(devices, now = Date.now()) {
    const on = devices.filter((d) => d.online), off = devices.filter((d) => !d.online && (d.kind !== "phone" || d.jarvis));
    if (!devices.length) return "No devices are connected to Stashr yet.";
    const one = (d) => `${said(d)}${d.battery !== null && d.battery !== undefined ? ` at ${d.battery} percent${d.charging ? ", charging" : ""}` : ""}`;
    const join = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
    const parts = [];
    if (on.length) parts.push(`Online: ${join(on.map(one))}.`);
    if (off.length) parts.push(`Offline: ${join(off.map((d) => `${said(d)}${d.lastSeen ? ` for ${ago(now - new Date(d.lastSeen).getTime())}` : ""}`))}.`);
    return parts.join(" ");
}

/** The device a sentence points at: "tablet", "tv", "laptop" (the Mac or a tab), "phone", or "". Pure. */
function wordOf(text) {
    const n = String(text || "").toLowerCase();
    if (/\b(laptop|mac|macbook|computer|pc)\b/.test(n)) return "laptop";
    if (/\b(tv|television|telly)\b/.test(n)) return "tv";
    if (/\b(tablet|tab|hub)\b/.test(n)) return "tablet";
    if (/\b(phone|mobile|fone)\b/.test(n)) return "phone";
    return "";
}

/* ───────── the activity log ───────── */

/** Saves one action Jarvis took. Never throws. */
async function logAction(owner, row) {
    if (!owner || !row || !row.action) return;
    try {
        await require("../models/jarvisAction").create({
            owner, action: String(row.action).slice(0, 60), area: String(row.area || "").slice(0, 30), detail: String(row.detail || "").slice(0, 200),
            source: String(row.source || "").slice(0, 20), confirmed: Boolean(row.confirmed), ok: row.ok !== false, result: String(row.result || "").slice(0, 200)
        });
    } catch { /* the log never blocks an action */ }
}

async function activity(owner, limit = 50) {
    const rows = await require("../models/jarvisAction").find({ owner }).sort({ at: -1 }).limit(Math.min(200, Math.max(1, limit))).lean();
    return rows.map((r) => ({ at: r.at, action: r.action, area: r.area, detail: r.detail, source: r.source, confirmed: r.confirmed, ok: r.ok, result: r.result }));
}

module.exports = { CAN, PERMISSIONS, permissionsOf, needs, deniedReply, list, line, wordOf, logAction, activity, said };

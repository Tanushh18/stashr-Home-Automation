/**
 * Every Stashr function Jarvis can run, in one catalog (docs/STASHR_FUNCTIONS.md lists them for people). Each action goes through
 * Stashr's own API as the owner (utils/stashrSelf.js), so it gets exactly the website's checks and limits; adding a function is
 * one entry here. `confirm`: Jarvis asks "yes?" first (anything that sends, calls, turns a sender on/off or changes who is
 * watched). The model sees ONE tool, `stashr_do`, with the action names and a short line each, so the prompt stays short.
 *
 * run(ctx) gets { owner, args, call(method, path, body), device(kind) } and returns the sentence Jarvis says.
 */
const errOf = (r, fallback) => (r && r.json && (r.json.error || r.json.message)) || fallback;
const ok = (r) => r && r.status >= 200 && r.status < 300;
const onOff = (b) => (b ? "on" : "off");

/** A home device command through POST /home/devices/:id/commands. */
async function deviceCommand(c, kind, type, args, said) {
    const d = await c.device(kind);
    if (!d) return kind === "hub" ? "The home tablet is not added to Stashr Home yet." : kind === "tv" ? "No TV is added to Stashr Home yet." : "That device is not added yet.";
    const r = await c.call("POST", `/home/devices/${d._id}/commands`, { type, args: args || {} });
    return ok(r) ? said : errOf(r, `The ${d.name} did not take that.`);
}

/** A WhatsApp number from a name the family uses, or digits. */
function phoneOf(to) {
    const t = String(to || "").toLowerCase().trim();
    const digits = t.replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 13) return { phone: digits, name: digits };
    const r = require("./reminders");
    const key = /\b(mummy|mumma|mom|maa|mukta)\b/.test(t) ? "mom" : /\b(papa|dad|daddy|parveen)\b/.test(t) ? "dad" : /\b(shine ?one|estate)\b/.test(t) ? "shineone" : /\b(family|group|we three|ghar)\b/.test(t) ? "wethree" : /\b(me|mujhe|mera|tanush|myself)\b/.test(t) ? "tanush" : "";
    const c = key && r.CONTACTS.find((x) => x.key === key);
    if (!c) return null;
    return c.channel === "group" ? { group: "We Three", name: "the family group" } : { phone: c.phone, name: c.name };
}

const A = [];
const add = (name, area, say, run, extra = {}) => A.push({ name, area, say, run, ...extra });

/* ── WhatsApp sender ── */
add("whatsapp_status", "WhatsApp", "WhatsApp sender: on or off, sent today, what is next", async (c) => {
    const r = await c.call("GET", "/wa/overview");
    if (!ok(r)) return errOf(r, "Could not read the WhatsApp sender.");
    const s = r.json.settings || {};
    const tablet = r.json.tablet ? "" : " The tablet is offline.";
    return `WhatsApp sender is ${onOff(s.enabled)}${s.testMode ? " (test mode)" : ""}. Today ${r.json.sentToday ?? 0} sent, limit ${s.dailyLimit ?? "?"}.${tablet}`;
});
for (const [name, set, say, done] of [
    ["whatsapp_on", { enabled: true }, "Turn the WhatsApp sender ON", "WhatsApp sending is on."],
    ["whatsapp_off", { enabled: false }, "Turn the WhatsApp sender OFF", "WhatsApp sending is off."],
    ["whatsapp_test_mode_on", { testMode: true }, "WhatsApp sender test mode ON", "WhatsApp test mode is on."],
    ["whatsapp_test_mode_off", { testMode: false }, "WhatsApp sender test mode OFF", "WhatsApp test mode is off."]
]) add(name, "WhatsApp", say, async (c) => { const r = await c.call("PUT", "/wa/settings", set); return ok(r) ? done : errOf(r, "Could not change the WhatsApp sender."); }, { confirm: true });
add("whatsapp_daily_limit", "WhatsApp", "Set how many WhatsApp messages go per day (value: a number 0-60)", async (c) => {
    const n = Math.round(Number(c.args.value));
    if (!Number.isFinite(n) || n < 0 || n > 60) return "Say a number from 0 to 60.";
    const r = await c.call("PUT", "/wa/settings", { dailyLimit: n });
    return ok(r) ? `WhatsApp daily limit is now ${n}.` : errOf(r, "Could not change the limit.");
}, { confirm: true });
add("whatsapp_report_now", "WhatsApp", "Send today's WhatsApp report again now", async (c) => {
    const r = await c.call("POST", "/wa/report/now", {});
    return ok(r) ? "Today's report is going out now." : errOf(r, "Could not send the report.");
}, { confirm: true });
add("send_whatsapp", "WhatsApp", "Send a WhatsApp message or a link from the home tablet (to: mummy, papa, me, the family group or a number; text: the message or URL)", async (c) => {
    const who = phoneOf(c.args.to), text = String(c.args.text || "").trim().slice(0, 900);
    if (!who) return "Whom should I send it to: mummy, papa, the family group or a number?";
    if (!text) return "What should the message say?";
    if (who.group) return deviceCommand(c, "hub", "send_whatsapp", { group: who.group, text }, `Sending it to ${who.name} from the tablet.`);
    const r = await c.call("POST", "/wa/test", { phone: who.phone, text });
    return ok(r) ? `Sending it to ${who.name} on WhatsApp from the tablet.` : errOf(r, "The tablet could not take the message.");
}, { confirm: true });

/* ── SMS sender (We Three's SMS console) ── */
add("sms_status", "SMS", "SMS sender: paused or running, limits, phones", async (c) => {
    const r = await c.call("GET", "/sms/overview");
    if (!ok(r)) return errOf(r, "Could not read the SMS sender.");
    const s = r.json.settings || r.json || {};
    return `SMS sending is ${s.paused ? "paused" : "running"}${s.dailyLimit ? `, up to ${s.dailyLimit} a day` : ""}.`;
});
add("sms_on", "SMS", "Start (unpause) SMS sending", async (c) => { const r = await c.call("PUT", "/sms/settings", { paused: false }); return ok(r) ? "SMS sending is on." : errOf(r, "Could not start SMS sending."); }, { confirm: true });
add("sms_off", "SMS", "Pause SMS sending", async (c) => { const r = await c.call("PUT", "/sms/settings", { paused: true }); return ok(r) ? "SMS sending is paused." : errOf(r, "Could not pause SMS sending."); }, { confirm: true });

/* ── Job auto-apply ── */
add("jobs_status", "Jobs", "LinkedIn and Naukri auto-apply: on/off, applied today, questions waiting", async (c) => {
    const r = await c.call("GET", "/linkedin");
    if (!ok(r)) return errOf(r, "Could not read job auto-apply.");
    const s = r.json.settings || {}, n = r.json.naukri || {};
    const pending = (r.json.questions || []).filter((q) => q.status === "pending").length;
    return `LinkedIn is ${onOff(s.enabled)}${s.enabled ? (s.submit ? " and really applying" : " (practice, not sending)") : ""}, ${r.json.today ?? 0} today; Naukri is ${onOff(n.enabled)}.${pending ? ` ${pending} question${pending > 1 ? "s" : ""} waiting for your answer.` : ""}`;
});
for (const [name, path, set, say, done] of [
    ["linkedin_on", "/linkedin/settings", { enabled: true }, "Turn LinkedIn auto-apply ON", "LinkedIn auto-apply is on."],
    ["linkedin_off", "/linkedin/settings", { enabled: false }, "Turn LinkedIn auto-apply OFF", "LinkedIn auto-apply is off."],
    ["linkedin_real_send_on", "/linkedin/settings", { submit: true }, "LinkedIn: really submit applications", "LinkedIn will really submit applications."],
    ["linkedin_real_send_off", "/linkedin/settings", { submit: false }, "LinkedIn: practice only, do not submit", "LinkedIn will only practise, nothing is submitted."],
    ["naukri_on", "/naukri/settings", { enabled: true }, "Turn Naukri auto-apply ON", "Naukri auto-apply is on."],
    ["naukri_off", "/naukri/settings", { enabled: false }, "Turn Naukri auto-apply OFF", "Naukri auto-apply is off."]
]) add(name, "Jobs", say, async (c) => { const r = await c.call("PUT", path, set); return ok(r) ? done : errOf(r, "Could not change job auto-apply."); }, { confirm: true });

/* ── Home tablet ── */
const hub = (name, type, args, say, done, extra) => add(name, "Tablet", say, (c) => deviceCommand(c, "hub", type, typeof args === "function" ? args(c) : args, done), extra);
hub("tablet_screen_off", "screen_off", {}, "Put the home tablet's screen to sleep", "Turning the tablet screen off.");
hub("tablet_speed_test", "speed_test", {}, "Run an internet speed test on the home Wi-Fi", "Running a speed test on the tablet; the result shows in Smart home.");
hub("wifi_scan", "scan_now", {}, "Scan the home Wi-Fi for devices now", "Scanning the home Wi-Fi now.");
hub("tablet_update", "check_update", {}, "Check for a new Stashr Hub version on the tablet", "The tablet is checking for an update.");
hub("show_today", "show_today", {}, "Show today's summary on the tablet", "Showing today on the tablet.");
hub("show_map", "show_map", {}, "Show the family map on the tablet", "Showing the map on the tablet.");
hub("show_room", "show_room", {}, "Show who is in which room on the tablet", "Showing the rooms on the tablet.");
hub("camera_snapshot", "camera", { action: "snapshot" }, "Take a photo with the tablet camera", "Taking a photo with the tablet camera.");
hub("camera_arm", "camera", { action: "arm" }, "Arm the tablet camera (motion alerts)", "The tablet camera is armed.", { confirm: true });
hub("camera_disarm", "camera", { action: "disarm" }, "Disarm the tablet camera", "The tablet camera is disarmed.", { confirm: true });
hub("announce", "announce", (c) => ({ text: String(c.args.text || "").slice(0, 200), speak: false }), "Show a message on the home tablet (text)", "Announcing it on the tablet.");

/* ── TV ── */
add("tv_message", "TV", "Show a short message on the TV screen (text)", (c) => deviceCommand(c, "tv", "notify", { text: String(c.args.text || "").slice(0, 200) }, "Showing it on the TV."));
add("tv_volume_level", "TV", "Set the TV volume to a level 0-100 (value)", (c) => deviceCommand(c, "tv", "volume", { level: Math.max(0, Math.min(100, Math.round(Number(c.args.value) || 0))) }, `TV volume set to ${Math.round(Number(c.args.value) || 0)}.`));
add("tv_live_map", "TV", "Show the live map of family members who are out, on the TV", (c) => deviceCommand(c, "tv", "live_location", {}, "Showing the live map on the TV."));
add("tv_home", "TV", "Go to the TV's home screen", (c) => deviceCommand(c, "tv", "key", { key: "HOME" }, "Going home on the TV."));

/* ── Phones (only ticked phones; through the phone push channel) ── */
add("phone_report_now", "Phones", "Ask every family phone to report now (fresh location and battery)", async (c) => {
    const r = await c.call("POST", "/home/locate-now", {});
    return ok(r) ? "Asked the family phones for a fresh report." : errOf(r, "Could not reach the phones.");
});

/* ── Read-only data: Jarvis gets the trimmed data and says the answer in its own words ── */
/** Big payloads cut down for the model: long lists shortened, pictures and raw logs dropped. Pure. */
function compact(v, depth = 0) {
    if (v === null || v === undefined) return v;
    if (typeof v === "string") return v.length > 200 ? v.slice(0, 200) + "…" : v;
    if (typeof v !== "object") return v;
    if (depth > 4) return Array.isArray(v) ? `[${v.length} items]` : "{…}";
    if (Array.isArray(v)) return [...v.slice(0, 12).map((x) => compact(x, depth + 1)), ...(v.length > 12 ? [`…and ${v.length - 12} more`] : [])];
    const out = {};
    for (const [k, x] of Object.entries(v)) {
        if (/^(image|images|data|photo|picture|steps|token|fcmToken|secret|password|key|hash|thumb|raw|html|svg|_id|__v)$/i.test(k)) continue;
        out[k] = compact(x, depth + 1);
    }
    return out;
}
const read = (name, area, say, path) => add(name, area, say, async (c) => {
    const r = await c.call("GET", path);
    if (!ok(r)) return errOf(r, `Could not read ${area}.`);
    return "DATA: " + JSON.stringify(compact(r.json)).slice(0, 3500);
}, { info: true });
read("bills_due", "Bills", "Bills due soon with amounts and dates", "/bills/due");
read("bills_all", "Bills", "Every bill: paid and unpaid", "/bills");
read("money_balance", "Money", "Does Stashr add up to the bank: last closing balance, today's balance", "/expenses/balance");
read("money_uncategorized", "Money", "Payments that still have no category", "/expenses/uncategorized");
read("reminders_list", "Reminders", "Scheduled WhatsApp/Telegram reminders and their status", "/api/reminders");
read("place_reminders_list", "Reminders", "Reminders that wait for a place (when X reaches home)", "/home/place-reminders");
read("home_devices", "Smart home", "Every Stashr Home device: tablet, TV, phones, online or not", "/home/devices");
read("home_dashboard", "Smart home", "The home dashboard: who is home, devices, today", "/home/dashboard");
read("home_insights", "Smart home", "Home insights: patterns, time away, trips", "/home/insights");
read("home_trail", "Location", "Every phone's last 24 hours: stays and trips", "/home/trail");
read("rooms_live", "Smart home", "Which room each phone is in right now (room location)", "/home/room/live");
read("learned_places", "Location", "Places Stashr learned the family goes to", "/home/learned-places/by-phone");
read("internet_speed", "Smart home", "Latest home internet speed tests", "/home/speed");
read("home_usage", "Smart home", "Home data and device usage", "/home/usage");
read("camera_media", "Smart home", "Photos and clips taken by the tablet camera", "/home/media");
read("eta_accuracy", "Location", "How right the arrival time guesses were", "/home/eta-accuracy");
read("model_accuracy", "Location", "How accurate Stashr's home models are", "/home/models/accuracy");
read("live_share_link", "Location", "The live-location share link: on/off and its address", "/home/share");
read("telegram_status", "Telegram", "Telegram bot: connected or not, settings", "/telegram");
read("telegram_diagnose", "Telegram", "Why Telegram updates may not be arriving", "/telegram/diagnose");
read("servers_overview", "Servers", "Stashr's servers: leader, health, CPU and memory", "/api/server-manager/overview");
read("servers_all", "Servers", "Every server and website address", "/render/all-servers");
read("server_incidents", "Servers", "Open server incidents and downtime", "/render/ops/incidents");
read("sms_log", "SMS", "Latest SMS messages sent", "/sms/log?limit=20");
read("ggnhome_sms_status", "SMS", "ggnHome SMS sender: settings, phones", "/sms/ggnhome/overview");
read("jarvis_voices", "Jarvis", "The voices Jarvis can speak in", "/home/jarvis/voices");
read("jarvis_memory", "Jarvis", "What Jarvis remembers about you", "/home/jarvis/memory");
read("photos_phones_now", "Location", "Every phone right now: place, battery, Wi-Fi", "/home/phones-now");
read("scenes_list", "Smart home", "Home scenes and schedules", "/home/settings");

/* ── Changes that need a name looked up first ── */
add("bill_paid", "Bills", "Mark a bill as paid (text: the bill's name; value: amount if different)", async (c) => {
    const r = await c.call("GET", "/bills");
    if (!ok(r)) return errOf(r, "Could not read the bills.");
    const want = String(c.args.text || "").toLowerCase().trim();
    const list = (r.json.bills || r.json || []).filter((b) => b && b.status !== "paid");
    const bill = list.find((b) => String(b.name || "").toLowerCase().includes(want)) || null;
    if (!want || !bill) return `Which bill? Unpaid: ${list.map((b) => b.name).slice(0, 8).join(", ") || "none"}.`;
    const p = await c.call("POST", `/bills/${bill.id || bill._id}/pay`, c.args.value ? { amount: Number(c.args.value) } : {});
    return ok(p) ? `${bill.name} is marked paid and added to Money.` : errOf(p, "Could not mark it paid.");
}, { confirm: true });
add("add_expense", "Money", "Add a payment by hand (value: amount; text: what it was for; to: 'in' for money received)", async (c) => {
    const amount = Number(String(c.args.value || "").replace(/[^\d.]/g, ""));
    if (!amount) return "How much was it?";
    const r = await c.call("POST", "/expenses/manual", { type: /\b(in|credit|received|mila|aaya)\b/i.test(String(c.args.to || "")) ? "Credit" : "Debit", amount, merchant: String(c.args.text || "").slice(0, 60) });
    return ok(r) ? `Added ₹${amount}${c.args.text ? ` for ${c.args.text}` : ""} to Money.` : errOf(r, "Could not add it.");
}, { confirm: true });
add("money_refresh", "Money", "Ask the phone to read new bank SMS now", async (c) => {
    const r = await c.call("POST", "/expenses/sync-request", {});
    return ok(r) ? "Asked the phone to look for new bank messages." : errOf(r, "Could not ask the phone.");
});
add("reminder_cancel", "Reminders", "Cancel a scheduled reminder (text: words from it)", async (c) => {
    const r = await c.call("GET", "/api/reminders");
    if (!ok(r)) return errOf(r, "Could not read the reminders.");
    const want = String(c.args.text || "").toLowerCase().trim();
    const list = (r.json.reminders || []).filter((x) => x.status === "scheduled" || x.status === "pending");
    const hit = want && list.find((x) => String(x.text || "").toLowerCase().includes(want));
    if (!hit) return `Which one? Waiting: ${list.map((x) => `“${String(x.text).slice(0, 40)}”`).slice(0, 6).join(", ") || "none"}.`;
    const d = await c.call("DELETE", `/api/reminders/${hit.id}`);
    return ok(d) ? `Cancelled the reminder “${String(hit.text).slice(0, 60)}”.` : errOf(d, "Could not cancel it.");
}, { confirm: true });
add("place_reminder_add", "Reminders", "Remind someone when they reach or leave a place (to: person; text: 'place | message'; value: arrive or leave)", async (c) => {
    const [place, msg] = String(c.args.text || "").split("|").map((x) => x.trim());
    if (!place || !msg) return "Tell me the place and the message, like: home | buy milk.";
    const r = await c.call("POST", "/home/place-reminders", { person: String(c.args.to || ""), place, text: msg, event: /leave|nikle|nikal/i.test(String(c.args.value || "")) ? "leave" : "arrive" });
    return ok(r) ? `Okay: when ${c.args.to || "they"} ${/leave/i.test(String(c.args.value || "")) ? "leave" : "reach"} ${place}, I'll remind: “${msg}”.` : errOf(r, "Could not set it.");
}, { confirm: true });
add("run_scene", "Smart home", "Run a home scene by name (text: scene name, e.g. movie night, good night)", async (c) => {
    const r = await c.call("GET", "/home/settings");
    if (!ok(r)) return errOf(r, "Could not read the scenes.");
    const scenes = (r.json.settings || r.json).scenes || r.json.scenes || [];
    const want = String(c.args.text || "").toLowerCase();
    const sc = scenes.find((x) => want && String(x.name || "").toLowerCase().includes(want)) || scenes.find((x) => want.includes(String(x.name || "").toLowerCase()));
    if (!sc) return `Which scene? ${scenes.map((x) => x.name).join(", ") || "None are set up."}`;
    const run = await c.call("POST", `/home/scenes/${sc.id}/run`, {});
    return ok(run) ? `Running “${sc.name}”.` : errOf(run, "Could not run the scene.");
});
for (const [name, paused, say] of [["phone_sync_pause", true, "Pause syncing (location) for one family phone (to: whose)"], ["phone_sync_resume", false, "Resume syncing for one family phone (to: whose)"]]) {
    add(name, "Phones", say, async (c) => {
        const r = await c.call("GET", "/home/devices");
        if (!ok(r)) return errOf(r, "Could not read the devices.");
        const want = String(c.args.to || "").toLowerCase();
        const phones = (r.json.devices || r.json || []).filter((d) => d.kind === "phone");
        const d = want && phones.find((x) => `${x.person || ""} ${x.name || ""}`.toLowerCase().includes(want));
        if (!d) return `Whose phone? ${phones.map((x) => x.person || x.name).join(", ")}.`;
        const u = await c.call("PUT", `/home/devices/${d.id || d._id}/sync`, { paused });
        return ok(u) ? `${paused ? "Paused" : "Resumed"} syncing for ${d.person || d.name}.` : errOf(u, "Could not change it.");
    }, { confirm: true });
}
for (const [name, enabled, say] of [["live_share_on", true, "Turn the live-location share link ON"], ["live_share_off", false, "Turn the live-location share link OFF"]]) {
    add(name, "Location", say, async (c) => {
        const r = await c.call("PUT", "/home/share", { enabled });
        if (!ok(r)) return errOf(r, "Could not change the live link.");
        const page = r.json.share && r.json.share.page;
        return enabled ? `The live-location link is on${page ? `: ${page}` : ""}.` : "The live-location link is off.";
    }, { confirm: true });
}
add("telegram_test", "Telegram", "Send a test message to your Telegram", async (c) => { const r = await c.call("POST", "/telegram/test", {}); return ok(r) ? "Sent a test message to your Telegram." : errOf(r, "Could not send to Telegram."); });
add("daily_brief_now", "Smart home", "Send the daily home brief now", async (c) => { const r = await c.call("POST", "/home/brief/test", {}); return ok(r) ? "Sending the daily brief now." : errOf(r, "Could not send the brief."); });
/** "Hinglish mein baat karo", "answer me in English": "match" (the language he speaks, Hinglish in English letters) or "en". Pure. */
function replyLangOf(text) {
    const t = String(text || "").toLowerCase();
    if (/\b(hinglish|hindi|same language|my language|meri bhasha|jis language mein|jaise main bolu)\b/.test(t)) return "match";
    if (/\benglish\b/.test(t)) return "en";
    return "";
}
add("jarvis_language", "Jarvis", "The language Jarvis answers in (value: english, or hinglish = the language he speaks)", async (c) => {
    const lang = replyLangOf(c.args.value || c.args.text);
    if (!lang) return "Should I answer in English, or in the language you speak?";
    const r = await c.call("PUT", "/home/jarvis/style", { replyLang: lang });
    if (!ok(r)) return errOf(r, "Could not change that.");
    return lang === "match" ? "Okay, I'll answer in the language you speak. Hinglish stays in English letters." : "Okay, I'll answer in English.";
});
add("jarvis_voice", "Jarvis", "Change Jarvis's voice (text: the voice name from jarvis_voices)", async (c) => {
    const v = String(c.args.text || "").trim();
    const list = await c.call("GET", "/home/jarvis/voices");
    const voices = (list.json && (list.json.voices || list.json)) || [];
    const hit = Array.isArray(voices) ? voices.find((x) => `${x.id} ${x.name || ""}`.toLowerCase().includes(v.toLowerCase())) : null;
    if (!v || !hit) return `Which voice? ${Array.isArray(voices) ? voices.map((x) => x.name || x.id).slice(0, 10).join(", ") : ""}`;
    const r = await c.call("PUT", "/home/jarvis/voice-choice", { voice: hit.id });
    return ok(r) ? `Okay, I'll speak in ${hit.name || hit.id}.` : errOf(r, "Could not change the voice.");
});
add("tv_play_movie", "TV", "Play a downloaded movie on the TV (text: movie name)", (c) => deviceCommand(c, "tv", "play_movie", { name: String(c.args.text || "").slice(0, 120) }, `Playing ${c.args.text} on the TV.`));
add("camera_live", "Tablet", "Start the tablet camera's live view", (c) => deviceCommand(c, "hub", "camera", { action: "live" }, "The tablet camera is live; open Smart home to watch."), { confirm: true });
add("camera_clip", "Tablet", "Record a short clip with the tablet camera", (c) => deviceCommand(c, "hub", "camera", { action: "clip" }, "Recording a short clip on the tablet."));

/* ── Live checks (utils/jarvisLive.js): checked this second, answered in finished sentences ── */
add("servers_check_now", "Servers", "Check every server and website live right now: up or down, response, CPU and memory load", (c) => require("./jarvisLive").servers(c.owner));
add("ping_server", "Servers", "Ping one server or website now and say its response code and time (text: its name or address)", (c) => require("./jarvisLive").ping(c.owner, c.args.text || c.args.to || ""));
add("automations_list", "Smart home", "The home automations: place arrive/leave messages (e.g. reaching office), schedules, scenes, place reminders", (c) => require("./jarvisLive").automations(c.owner));
add("briefing", "Smart home", "The overall view: deadlines, bills due, money this month, reminders, servers, family phones, jobs", async (c) => {
    const HomeDevice = require("../models/homeDevice");
    const settings = await require("./homeAutomation").settingsOf(c.owner);
    const ids = new Set(((settings.jarvis || {}).phones || []).map(String));
    const phones = ids.size ? (await HomeDevice.find({ owner: c.owner, kind: "phone" }).lean()).filter((p) => ids.has(String(p._id))) : [];
    const ph = await require("./dailyModelStore").phonesNow(c.owner, { settings, tz: settings.timezone || "Asia/Kolkata" }).catch(() => []);
    const line = ph.filter((p) => phones.some((x) => (x.person || x.name) === p.person) || !phones.length).filter((p) => p.state !== "paused").map((p) => p.sentence).join(" ");
    return require("./jarvisLive").briefing(c.owner, { phonesLine: async () => line });
});

/* ── The Mac (utils/macLink.js: an agent on the Mac with an open stream, so commands arrive instantly) ── */
async function macDo(c, type, args, done) {
    const mac = require("./macLink");
    if (!mac.online(c.owner)) return "Your Mac isn't connected. On the Mac, run the Stashr Mac agent (Jarvis page, Mac section).";
    const r = await mac.send(c.owner, type, args);
    if (!r.ok) return r.offline ? "Your Mac just went offline." : `The Mac couldn't do that${r.text ? `: ${r.text}` : ""}.`;
    return r.text || done;
}
const macWord = (v) => String(v || "").toLowerCase();
/* Sites people name like apps. "WhatsApp Web" is a page in the browser, not an app on the Mac (the live log: "I couldn't find an
   app called whatsapp web on your Mac"). */
const WEB_APPS = {
    whatsapp: "https://web.whatsapp.com", gmail: "https://mail.google.com", "google mail": "https://mail.google.com", youtube: "https://www.youtube.com",
    "youtube music": "https://music.youtube.com", linkedin: "https://www.linkedin.com", instagram: "https://www.instagram.com", facebook: "https://www.facebook.com",
    netflix: "https://www.netflix.com", chatgpt: "https://chatgpt.com", "google drive": "https://drive.google.com", drive: "https://drive.google.com",
    "google docs": "https://docs.google.com", "google sheets": "https://sheets.google.com", "google calendar": "https://calendar.google.com", github: "https://github.com",
    naukri: "https://www.naukri.com", amazon: "https://www.amazon.in", flipkart: "https://www.flipkart.com", irctc: "https://www.irctc.co.in", stashr: "https://stashr.tanush.qd.je"
};
const BROWSER_TAIL = /\s+(?:on|in|using|with|from)\s+(?:the\s+|my\s+)?(?:google\s+)?(chrome|safari|firefox|brave|edge|arc|browser)$/;
/**
 * "whatsapp web", "whatsapp web on chrome", "station website", "irctc.co.in", "youtube in safari": a site, not a Mac app.
 * -> the https address to open (a web search when the site is not known), or null for an app. Pure.
 */
function siteOf(name) {
    let t = String(name || "").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
    if (!t) return null;
    const inBrowser = BROWSER_TAIL.test(t);
    t = t.replace(BROWSER_TAIL, "").trim();
    if (/^https?:\/\/\S+$/.test(t)) return t.replace(/^http:/, "https:");
    if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/.test(t)) return "https://" + t;
    const web = t.match(/^(.+?)\s+(?:web|website|site|web ?app|online|dot com|\.com)$/);
    const base = web ? web[1].trim() : inBrowser ? t : "";
    if (!base || base === "chrome" || base === "safari" || base === "browser") return null;
    return WEB_APPS[base] || "https://www.google.com/search?q=" + encodeURIComponent(web ? `${base} website` : base);
}
const MAC_APP_MISSING = /couldn'?t find an app called/i;
add("mac_open_app", "Mac", "Open an app on the Mac (text: app name, e.g. Spotify, Safari, VS Code)", async (c) => {
    const app = String(c.args.text || "").trim();
    if (!app) return "Which app should I open on the Mac?";
    const site = siteOf(app);
    if (site) return macDo(c, "open_url", { url: site }, /google\.com\/search/.test(site) ? `Searching for ${app.replace(BROWSER_TAIL, "")} on your Mac.` : `Opening ${site.replace(/^https:\/\/(www\.)?/, "")} on your Mac.`);
    const out = await macDo(c, "open_app", { app }, `Opening ${app} on your Mac.`);
    // Not an app there, but a known site by that name: open the site instead of failing.
    if (MAC_APP_MISSING.test(out) && WEB_APPS[app.toLowerCase()]) return macDo(c, "open_url", { url: WEB_APPS[app.toLowerCase()] }, `${app} isn't an app on your Mac, so I opened its website.`);
    return out;
});
add("mac_quit_app", "Mac", "Quit an app on the Mac (text: app name)", (c) => { const app = String(c.args.text || "").trim(); return app ? macDo(c, "quit_app", { app }, `Closed ${app} on your Mac.`) : "Which app should I close?"; });
add("mac_open_url", "Mac", "Open a link or website on the Mac (text: the address)", (c) => { let url = String(c.args.text || "").trim(); if (url && !/^https?:\/\//.test(url)) url = "https://" + url.replace(/\s+/g, ""); return /^https:\/\/[^ ]+\.[a-z]{2,}/i.test(url) ? macDo(c, "open_url", { url }, `Opening ${url.replace(/^https:\/\//, "")} on your Mac.`) : "Which website should I open?"; });
add("mac_volume", "Mac", "Mac volume (value: 0-100, or up, down, mute, unmute)", (c) => {
    const v = macWord(c.args.value || c.args.text), n = Number(String(v).replace(/[^\d]/g, ""));
    const args = /\bunmute/.test(v) ? { action: "unmute" } : /\bmute|silent|chup/.test(v) ? { action: "mute" } : /\b(up|increase|louder|badhao|tez)\b/.test(v) ? { action: "up" } : /\b(down|decrease|lower|quieter|kam|dheere)\b/.test(v) ? { action: "down" } : Number.isFinite(n) && String(v).match(/\d/) ? { level: Math.max(0, Math.min(100, n)) } : null;
    return args ? macDo(c, "volume", args, "Done.") : "Volume up, down, mute, or a number from 0 to 100?";
});
/** What to play from "play guzarish on my macbook" ("guzarish"), or "" for plain "play". Pure. */
const songOf = (v) => macWord(v).replace(/\b(play|plays|playing|bajao|baja do|chalao|chala do|lagao|laga do|start|resume|please|a|the|some|song|songs|gaana|gana|music|track|on|in|my|mere|meri|mac|macbook|laptop|computer|pe|par|mein|me|jarvis|spotify|apple music)\b/g, " ").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
const NO_PLAYER = /neither spotify nor music is open/i;
add("mac_media", "Mac", "Music on the Mac (Spotify or Apple Music): play, pause, next, previous (value)", async (c) => {
    const v = macWord(c.args.value || c.args.text);
    const action = /\b(next|skip|agla)\b/.test(v) ? "next" : /\b(previous|prev|back|pichla)\b/.test(v) ? "previous" : /\b(pause|stop|ruko|band)\b/.test(v) ? "pause" : "play";
    const out = await macDo(c, "media", { action }, { next: "Next track.", previous: "Previous track.", pause: "Paused.", play: "Playing." }[action]);
    // A song asked for with no music app open (the live log: "play guzarish on macbook" failed): YouTube on the Mac instead.
    const song = action === "play" ? songOf(v) : "";
    if (song && NO_PLAYER.test(out)) {
        const url = "https://www.youtube.com/results?search_query=" + encodeURIComponent(song);
        const yt = await macDo(c, "open_url", { url }, "ok");
        return /^(the mac couldn'?t|your mac)/i.test(yt) ? yt : `Spotify and Music aren't open on your Mac, so I opened YouTube for “${song}” there.`;
    }
    if (action === "pause" && NO_PLAYER.test(out)) return "Nothing is playing in Spotify or Music on your Mac. If it's playing in the browser, pause it there.";
    return out;
});
add("mac_lock", "Mac", "Lock the Mac's screen", (c) => macDo(c, "lock", {}, "Your Mac is locked."));
add("mac_sleep", "Mac", "Put the Mac to sleep", (c) => macDo(c, "sleep", {}, "Putting your Mac to sleep."), { confirm: true });
add("mac_display_off", "Mac", "Turn the Mac's display off", (c) => macDo(c, "display_off", {}, "Mac display off."));
add("mac_screenshot", "Mac", "Take a screenshot on the Mac (saved to the Desktop)", (c) => macDo(c, "screenshot", {}, "Screenshot saved on your Mac's Desktop."));
add("mac_status", "Mac", "The Mac's battery, charging, volume and the app in front", (c) => macDo(c, "status", {}, require("./macLink").line(c.owner)));
add("mac_say", "Mac", "Say something out loud on the Mac (text)", (c) => { const text = String(c.args.text || "").trim().slice(0, 300); return text ? macDo(c, "say", { text }, "Said it on your Mac.") : "What should the Mac say?"; });
add("mac_notify", "Mac", "Show a notification on the Mac (text)", (c) => { const text = String(c.args.text || "").trim().slice(0, 200); return text ? macDo(c, "notify", { text }, "Shown on your Mac.") : "What should the notification say?"; });
add("mac_dark_mode", "Mac", "Mac dark mode on or off (value: on/off)", (c) => { const on = !/\b(off|light|band)\b/.test(macWord(c.args.value || c.args.text)); return macDo(c, "dark_mode", { on }, `Dark mode ${on ? "on" : "off"}.`); });
add("mac_brightness", "Mac", "Mac screen brightness up or down (value)", (c) => { const up = !/\b(down|lower|kam|dim)\b/.test(macWord(c.args.value || c.args.text)); return macDo(c, "brightness", { action: up ? "up" : "down" }, `Brightness ${up ? "up" : "down"}.`); });
add("mac_empty_trash", "Mac", "Empty the Mac's trash", (c) => macDo(c, "empty_trash", {}, "Trash emptied."), { confirm: true });
/** "Open Chrome and search for Azure tutorials", "search cheap flights on my laptop": a web search in a browser on the Mac. */
const BROWSERS = { chrome: "Google Chrome", "google chrome": "Google Chrome", safari: "Safari", firefox: "Firefox", arc: "Arc", edge: "Microsoft Edge", brave: "Brave Browser" };
add("mac_search", "Mac", "Search the web in a browser on the Mac (text: what to search; value: the browser, e.g. chrome, safari; to: youtube to search YouTube)", (c) => {
    const q = String(c.args.text || "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!q) return "What should I search for on the Mac?";
    const browser = BROWSERS[macWord(c.args.value).trim()] || "";
    const yt = /youtube/.test(macWord(c.args.to));
    const url = yt ? `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` : `https://www.google.com/search?q=${encodeURIComponent(q)}`;
    return macDo(c, "search", { url, browser }, `Searching ${yt ? "YouTube" : "Google"} for “${q}”${browser ? ` in ${browser}` : ""} on your Mac.`);
});
/** Anything to do on the Mac that the fixed commands don't cover: planned as safe steps (utils/screenAgent.js), run by the agent. */
async function macSteps(c) {
    const mac = require("./macLink");
    if (!mac.online(c.owner)) return "Your Mac isn't connected. On the Mac, run the Stashr Mac agent (Jarvis page, Mac section).";
    const cmd = String(c.args.text || "").replace(/\b(on|in|par|pe|mein)\s+(my\s+|the\s+|mere\s+)?(mac|macbook|laptop|computer)\b/gi, " ").replace(/\s+/g, " ").trim();
    if (!cmd) return "What should I do on the Mac?";
    const sa = require("./screenAgent");
    // After "yes": the very steps that were read out, not a new plan (checked again).
    if (c.confirmed && Array.isArray(c.args.steps)) {
        const again = sa.cleanMac({ steps: c.args.steps });
        if (again.steps.length) return macDo(c, "steps", { steps: again.steps }, "Done on your Mac.");
    }
    const s = mac.streams.get(String(c.owner));
    const plan = await sa.planMac(c.owner, { command: cmd, front: s && s.status && s.status.front }).catch(() => ({ say: "My brain didn't answer in time. Try again.", steps: [] }));
    if (plan.jarvis || !plan.steps.length) return plan.say || "I'm not sure how to do that on the Mac.";
    // A plan that sends or deletes asks first, whatever the words were ("write hi to Mukta" too).
    if (plan.confirm && !c.confirmed) {
        c.args.steps = plan.steps;
        const what = plan.steps.filter((x) => x.do === "whatsapp_send").map((x) => `“${x.text}” to ${x.name}`).join(", ");
        return { reply: `${what ? `Send ${what} from your Mac` : plan.say || "Do that on your Mac"}? Say “yes” to confirm.`, confirm: { tool: "stashr_do", action: "mac_do" } };
    }
    return macDo(c, "steps", { steps: plan.steps }, plan.say || "Done on your Mac.");
}
add("mac_do", "Mac", "Do anything on the Mac by steps: control the app in front, keyboard shortcuts, typing, open a WhatsApp desktop chat, media keys for YouTube/Spotify (text: the whole command)", macSteps);
add("mac_send", "Mac", "Send a message from the Mac (WhatsApp desktop) or anything else that sends or deletes on the Mac (text: the whole command)", macSteps, { confirm: true });
/** "Show my laptop screen": the Mac sends a picture of its screen; the tablet or the website shows it. */
add("mac_screen", "Mac", "Show the Mac's screen right now (a live picture, shown on the tablet or the website)", async (c) => {
    const mac = require("./macLink");
    if (!mac.online(c.owner)) return "Your Mac isn't connected. On the Mac, run the Stashr Mac agent (Jarvis page, Mac section).";
    const r = await mac.send(c.owner, "screen", {}, { waitMs: 12000 });
    const shot = mac.screen(c.owner);
    if (shot && Date.now() - shot.at < 20000) return { reply: "Here's your Mac's screen.", show: { kind: "mac_screen", at: shot.at } };
    return r.text ? `The Mac couldn't send its screen: ${r.text}.` : "The Mac didn't send its screen in time. Allow Screen Recording for node in System Settings → Privacy & Security on the Mac.";
});

/* ── The tablet's own music and volume (it plays YouTube Music) ── */
const TABLET_MEDIA = { pause: "pause", play: "play", resume: "play", next: "next", skip: "next", previous: "previous", back: "previous", stop: "pause", louder: "volume_up", up: "volume_up", quieter: "volume_down", down: "volume_down", mute: "mute", unmute: "unmute" };
function tabletMediaOf(v) {
    const s = macWord(v);
    if (/\b(unmute)\b/.test(s)) return "unmute";
    if (/\b(mute|chup)\b/.test(s)) return "mute";
    if (/\b(volume|awaaz|awaz|aawaz|sound)\b/.test(s) && /\b(up|badhao|badha|tez|zyada|increase|louder|high)\b/.test(s)) return "volume_up";
    if (/\b(volume|awaaz|awaz|aawaz|sound)\b/.test(s) && /\b(down|kam|dheere|decrease|lower|quieter|low)\b/.test(s)) return "volume_down";
    if (/\b(next|skip|agla|agli)\b/.test(s)) return "next";
    if (/\b(previous|prev|pichla|pichli|back)\b/.test(s)) return "previous";
    if (/\b(pause|stop|ruko|roko|band)\b/.test(s)) return "pause";
    if (/\b(play|resume|chalao|chala|continue|shuru)\b/.test(s)) return "play";
    return TABLET_MEDIA[s.trim()] || "";
}
add("tablet_media", "Tablet", "Music on the home tablet: pause, play, next, previous, volume up, volume down, mute (value)", async (c) => {
    const action = tabletMediaOf(c.args.value || c.args.text);
    if (!action) return "Pause, play, next, previous or volume on the tablet?";
    const said = { pause: "Paused on the tablet.", play: "Playing on the tablet.", next: "Next song.", previous: "Previous song.", volume_up: "Tablet volume up.", volume_down: "Tablet volume down.", mute: "Tablet muted.", unmute: "Tablet unmuted." }[action];
    // Asked on the tablet itself: it does it at once (no queue round trip).
    if (c.fromHub) return { reply: said, local: { type: "media", args: { action } } };
    return deviceCommand(c, "hub", "media", { action }, said);
});

/* ── Opening an app on the device you are talking to (tablet or Mac) ── */
/** "youtube", "the whatsapp app" -> "YouTube"-ish display name ("" when nothing is left). Pure. */
function appName(v) {
    const s = String(v || "").replace(/\b(the|my|app|application|please|jarvis)\b/gi, " ").replace(/\s+/g, " ").trim();
    return s ? s.replace(/\b\w/g, (ch) => ch.toUpperCase()) : "";
}
/**
 * Opens an app where it makes sense: `where` (tablet / mac) when said; else the device that asked (the tablet opens it on the
 * tablet, the website or Telegram on the Mac when its agent is connected, else on the tablet).
 */
add("open_app", "Devices", "Open an app on the tablet or the Mac (text: app name; where: tablet or mac when the user said which)", async (c) => {
    const app = appName(c.args.text || c.args.app);
    if (!app) return "Which app should I open?";
    const said = String(c.args.where || "").toLowerCase();
    const mac = require("./macLink");
    const where = /mac|laptop|computer/.test(said) ? "mac" : /tab/.test(said) ? "tablet" : c.fromHub ? "tablet" : mac.online(c.owner) ? "mac" : "tablet";
    if (where === "mac") return macDo(c, "open_app", { app }, `Opening ${app} on your Mac.`);
    if (c.fromHub) return { reply: `Opening ${app}.`, local: { type: "app", args: { action: app } } };
    return deviceCommand(c, "hub", "open_app", { app }, `Opening ${app} on the tablet.`);
});

/* ── The tablet's PIN (people must enter it; automations never stop) ── */
/** "pin off", "auto lock on", "lock the tablet", "remove the pin" -> off | on | auto | lock | remove | "". Pure. */
function pinModeOf(v) {
    const s = String(v || "").toLowerCase();
    if (/\b(pin (this|that|the|a|my|it|to)|pinned|unpin|pin (chat|message|msg|post))\b/.test(s) || /\b(chat|message|msg|post|note|tab)\b/.test(s)) return "";
    const auto = /\b(auto|automatic|automatically|follow|when i (leave|go out)|bahar)\b/.test(s);
    const off = /\b(off|band|disable|no pin|without pin|bina pin|unlock|hatao do)\b/.test(s) && !/\b(on|chalu|enable)\b\s*$/.test(s);
    if (/\b(remove|clear|delete|forgot|forget|reset)\b/.test(s) || /\bpin hatao\b/.test(s)) return "remove";
    if (auto && off) return "on";                 // "turn off auto lock": the PIN stays, auto is off
    if (off) return "off";
    if (auto) return "auto";
    if (/\b(on|chalu|enable|always)\b/.test(s) && /\bpin\b/.test(s)) return "on";
    if (/\block\b/.test(s)) return "lock";
    return "";
}
add("tablet_pin", "Tablet", "The home tablet's PIN: lock now, PIN on, PIN off, auto (locked only while the owner's phone is away from home), or remove a forgotten PIN (value)", async (c) => {
    const mode = pinModeOf(c.args.value || c.args.text) || "lock";
    // Said on the tablet itself: the tablet checks it is unlocked first (a stranger can't say "PIN off" to a locked tablet).
    if (c.fromHub) {
        if (mode === "remove") return "For safety, remove the tablet PIN from the Stashr website or Telegram, not from the tablet.";
        const said = { lock: "Tablet locked.", on: "Tablet PIN is on.", off: "Tablet PIN is off.", auto: "Auto lock is on: the tablet locks while your phone is away from home." }[mode];
        return { reply: said, local: { type: "pin", args: { action: mode } } };
    }
    if (mode === "remove") return deviceCommand(c, "hub", "pin_clear", {}, "The tablet PIN is removed.");
    if (mode === "lock") return deviceCommand(c, "hub", "pin_lock", {}, "The tablet is locked.");
    return deviceCommand(c, "hub", "pin_mode", { mode }, { on: "Tablet PIN is on.", off: "Tablet PIN is off.", auto: "Auto lock is on: the tablet locks while your phone is away." }[mode]);
});

/* ── Every device, the notifications, a web page ── */
add("devices_list", "Smart home", "Every connected device (tablet, TV, Mac, laptop, phones): online or offline, battery", async (c) => {
    const d = require("./jarvisDevices");
    return d.line(await d.list(c.owner));
});
add("notifications", "Phones", "What's new: notifications the phones shared, home alerts, bills due, today's reminders, servers down (a short summary; 'read full details' reads all)", async (c) => (await require("./jarvisNotices").summary(c.owner, { person: String(c.args.to || "").trim() })).reply);
add("read_page", "Jarvis", "Read a web page and summarise it (text: the https address)", async (c) => {
    let url = String(c.args.text || "").trim();
    if (url && !/^https?:\/\//.test(url)) url = "https://" + url;
    if (!/^https:\/\/[^\s/]+\.[a-z]{2,}/i.test(url)) return "Which page should I read? Say its address.";
    const host = new URL(url).hostname;
    const reading = require("./jarvisReading");
    let html;
    try { html = await reading.safeFetch(url); } catch (e) { const m = String(e.message || "I couldn't open that page"); return m.charAt(0).toUpperCase() + m.slice(1) + "."; }
    const page = reading.pageText(html);
    if (!page.text) return "I couldn't find readable text on that page.";
    const sum = await reading.summarizeText(page.text, { title: page.title, brain: c.brain || null });
    reading.keep(c.owner, page.title || host, page.text);
    return `${page.title ? `${page.title}. ` : ""}${sum} Say “read full details” to hear the whole page.`;
});

/* ── Rules made by talking (utils/jarvisRules.js) ── */
add("rule_add", "Smart home", "Make a rule: when someone reaches or leaves a place, do things (text: the whole sentence)", async (c) => {
    const R = require("./jarvisRules");
    const b = await R.build(c.owner, c.args.text);
    if (b.error) return b.error;
    await R.add(c.owner, b.rule);
    return `Done. From now on, ${R.describe(b.rule)}.`;
}, { confirm: true, ask: async (c) => {
    const R = require("./jarvisRules");
    const b = await R.build(c.owner, c.args.text);
    return b.error ? { reply: b.error } : { reply: `Shall I set this up: ${R.describe(b.rule)}? Say yes to confirm.`, confirm: true };
} });
add("rules_list", "Smart home", "The rules Jarvis runs when someone reaches or leaves a place", async (c) => {
    const R = require("./jarvisRules"), rules = await R.list(c.owner);
    return rules.length ? `You have ${rules.length} rule${rules.length > 1 ? "s" : ""}: ${rules.map((r) => R.describe(r)).join("; ")}.` : "No rules yet. Say something like: when Papa reaches Office, tell Mummy he reached.";
});
add("rule_remove", "Smart home", "Delete one of Jarvis's rules (text: words from it, e.g. the place)", async (c) => {
    const hit = await require("./jarvisRules").remove(c.owner, c.args.text);
    return hit ? `Removed the rule ${require("./jarvisRules").describe(hit)}.` : "Which rule? Say the place or the person.";
}, { confirm: true });

/* ── Instant answers that never need the model ── */
add("who_home", "Smart home", "Who is at home right now and who is out", async (c) => {
    const settings = await require("./homeAutomation").settingsOf(c.owner);
    const ph = (await require("./dailyModelStore").phonesNow(c.owner, { settings, tz: settings.timezone || "Asia/Kolkata" })).filter((p) => p.state !== "paused");
    const names = (xs) => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
    const home = ph.filter((p) => p.state === "home").map((p) => p.person.replace(/\s+[A-Z]\d+$/, ""));
    const out = ph.filter((p) => p.state !== "home");
    if (!ph.length) return "I can't see any family phone right now.";
    const away = out.map((p) => `${p.person.replace(/\s+[A-Z]\d+$/, "")} is ${p.state === "coming" ? "on the way home" : p.place ? `at ${p.place}` : Number.isFinite(p.distanceKm) ? `${p.distanceKm} kilometres away` : "out"}`);
    if (!out.length) return `Everyone is home: ${names(home)}.`;
    return `${home.length ? `${names(home)} ${home.length > 1 ? "are" : "is"} home. ` : "Nobody is home. "}${away.join(". ")}.`;
});

add("time_now", "Jarvis", "The time and date now", () => {
    const d = new Date();
    const time = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).format(d).replace(/\s?(am|pm)/i, (m) => " " + m.trim().toUpperCase());
    const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" }).format(d);
    return `It's ${time}, ${day}.`;
});

/* ── Jarvis itself ── */
add("jarvis_off", "Jarvis", "Turn Jarvis OFF on every device (the master switch)", async (c) => {
    const r = await c.call("PUT", "/home/jarvis/enabled", { enabled: false });
    return ok(r) ? "Jarvis is turning off on every device. Turn me on again from the Jarvis page." : errOf(r, "Could not switch Jarvis off.");
}, { confirm: true });

const ACTION = Object.fromEntries(A.map((a) => [a.name, a]));

/** Words (English, Hindi, Hinglish) that point to an area, so a question carries only its area's actions. */
const AREA_WORDS = {
    WhatsApp: /\b(whatsapp|wa|watsapp|message|msg|messages|bhejo|bhej|send|link|url|report|sender|daily limit)\b/,
    SMS: /\b(sms|text message|ggnhome)\b/,
    Jobs: /\b(jobs?|linkedin|naukri|apply|applying|applications?|recruiter|resume)\b/,
    Tablet: /\b(tablet|tab|screen|camera|photo|clip|speed|wifi|wi-fi|scan|announce|bolo|update|map|room|today|song|songs|gaana|gaane|music)\b/,
    TV: /\b(tv|television|movie|film|volume)\b/,
    Bills: /\b(bills?|bijli|electricity|due|pay|paid|recharge|emi)\b/,
    Money: /\b(money|kharch\w*|spend\w*|expenses?|paisa|paise|balance|bank|salary|payment|rupees?|rs)\b/,
    Reminders: /\b(remind\w*|yaad|reminders?|cancel)\b/,
    Location: /\b(where|kahan|kaha|location|live|share|trip|place|places|eta|pahunch\w*|reach\w*|trail)\b/,
    "Smart home": /\b(home|ghar|scenes?|devices?|rooms?|dashboard|insights?|usage|brief|briefing|overview|overall|automations?|movie night|good night)\b/,
    Servers: /\b(servers?|site|sites|website|websites|down|incidents?|cpu|memory|leader|deploy|ping|load|admin|panel)\b/,
    Telegram: /\b(telegram)\b/,
    Jarvis: /\b(jarvis|voice|awaaz|memory|page|article|website|https?)\b/,
    Phones: /\b(phones?|mobile|sync|syncing|notifications?|alerts?|updates?)\b/,
    Mac: /\b(mac|macbook|laptop|computer|chrome|safari|browser|google karo|search)\b/
};
/** The same areas in Devanagari (speech recognition often writes Hindi this way); \b does not work for Devanagari, so substrings. */
const AREA_HINDI = {
    WhatsApp: ["व्हाट्सएप", "व्हाट्सऐप", "वॉट्सऐप", "मैसेज", "संदेश", "भेजो", "भेज दो", "लिंक", "रिपोर्ट"],
    SMS: ["एसएमएस"],
    Jobs: ["नौकरी", "जॉब", "लिंक्डइन", "अप्लाई", "आवेदन"],
    Tablet: ["टैबलेट", "टेबलेट", "स्क्रीन", "कैमरा", "फोटो", "वाईफाई", "वाई-फाई", "स्पीड"],
    TV: ["टीवी", "फिल्म", "मूवी", "आवाज़", "आवाज"],
    Bills: ["बिल", "बिजली", "भुगतान", "रिचार्ज"],
    Money: ["पैसे", "पैसा", "खर्च", "बैलेंस", "बैंक", "सैलरी", "रुपये"],
    Reminders: ["याद", "रिमाइंडर"],
    Location: ["कहां", "कहाँ", "लोकेशन", "पहुंच", "पहुँच", "शेयर"],
    "Smart home": ["घर", "सीन", "डिवाइस", "कमरा", "कमरे"],
    Servers: ["सर्वर", "वेबसाइट", "साइट"],
    Telegram: ["टेलीग्राम"],
    Jarvis: ["जार्विस", "वॉइस"],
    Phones: ["फोन", "फ़ोन", "मोबाइल"],
    Mac: ["मैक", "लैपटॉप"]
};
const norm = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s-]/gu, " ");

/** The actions a sentence is about (its areas), at most `max`; none matched -> the most used ones. Pure. */
function actionsFor(text, max = 25) {
    const n = norm(text);
    const areas = Object.keys(AREA_WORDS).filter((a) => AREA_WORDS[a].test(n) || (AREA_HINDI[a] || []).some((w) => n.includes(w)));
    const picked = areas.length ? A.filter((a) => areas.includes(a.area)) : A.filter((a) => /_status$|^bills_due$|^reminders_list$|^home_dashboard$/.test(a.name));
    return picked.slice(0, max);
}

/** The one tool the model sees, for this sentence. */
function schemaFor(text) {
    const list = actionsFor(text);
    return {
        name: "stashr_do",
        use: "Run or check a Stashr function. Actions: " + list.map((a) => `${a.name} (${a.say})`).join("; ") + ".",
        params: {
            action: { type: "string", enum: list.map((a) => a.name) },
            value: { type: "string", description: "a number or choice when the action needs one" },
            to: { type: "string", description: "who (a person, a phone, a number)" },
            text: { type: "string", description: "the message, link, name or words" }
        }
    };
}
const TOOL = schemaFor("");

/** Runs one action as the owner. -> { reply, confirm? } (confirm: ask first; `confirmed` skips the question). */
async function run(owner, args, { confirmed = false, self = require("./stashrSelf"), fromHub = false, brain = null } = {}) {
    const a = ACTION[String((args && args.action) || "")];
    if (!a) return { reply: "I can't do that in Stashr yet." };
    if (a.confirm && !confirmed && a.ask) {
        const q = await a.ask({ owner, args: args || {} }).catch((e) => ({ reply: `That did not work: ${e.message}.` }));
        return q.confirm ? { reply: q.reply, confirm: { tool: "stashr_do", action: a.name } } : { reply: q.reply };
    }
    if (a.confirm && !confirmed) return { reply: `${a.say}${args.text ? `: “${String(args.text).slice(0, 120)}”` : ""}${args.to ? ` to ${args.to}` : ""}? Say “yes” to confirm.`, confirm: { tool: "stashr_do", action: a.name } };
    const HomeDevice = require("../models/homeDevice");
    const c = {
        owner, args: args || {}, fromHub, brain, confirmed,
        call: (method, path, body) => self.call(owner, method, path, body),
        device: async (kind) => (await HomeDevice.find({ owner, kind }).sort({ lastSeen: -1 }).limit(1).lean())[0] || null
    };
    try {
        // An action answers with a sentence, or with { reply, show?, local? } (a picture to show, a command the tablet runs itself).
        const out = await a.run(c);
        const o = out && typeof out === "object" ? out : { reply: out };
        return { ...o, reply: String(o.reply || ""), ...(a.info ? { info: true } : {}), area: a.area };
    } catch (e) { return { reply: `That did not work: ${e.message || "error"}.`, failed: true, area: a.area }; }
}

module.exports = { pinModeOf, ACTIONS: A, ACTION, TOOL, AREA_WORDS, run, phoneOf, compact, actionsFor, schemaFor, appName, siteOf, songOf, replyLangOf };

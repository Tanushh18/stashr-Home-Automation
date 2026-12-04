/**
 * The Mac as a Jarvis device, controlled instantly: a small agent on the Mac (mac-agent/stashr-mac.js, started by launchd) keeps
 * ONE open stream to the leader server (GET /home/mac/stream, Server-Sent Events). A command from Jarvis is written into that
 * stream at once (no polling: ~100 ms from "Hey Jarvis, mute my Mac" to the Mac), the agent runs it from a fixed list (never
 * arbitrary shell) and posts the result back, which Jarvis then says ("Your Mac is at 80 percent battery").
 *
 * Pairing: the Jarvis page (or the installer) asks POST /home/mac/pair for a token; only its hash is kept, in
 * HomeSettings.jarvis.mac. Kept in memory: the open streams and the commands waiting for a result.
 */
const crypto = require("crypto");

const streams = new Map();          // owner -> { res, name, since, status, seen }
const waiting = new Map();          // command id -> { resolve, timer }

/** What the Mac can do (the agent has the same list). `wait`: Jarvis waits for the Mac's own answer. */
const COMMANDS = {
    open_app: { say: "Open an app on the Mac (app: its name, e.g. Spotify, Safari, VS Code)", wait: true },
    quit_app: { say: "Quit an app on the Mac (app)", wait: true },
    open_url: { say: "Open a link on the Mac (url)" },
    volume: { say: "Mac volume: set 0-100 (level), up, down, mute, unmute (action)", wait: true },
    media: { say: "Music on the Mac (Spotify or Music): play, pause, next, previous (action)", wait: true },
    lock: { say: "Lock the Mac's screen" },
    sleep: { say: "Put the Mac to sleep" },
    display_off: { say: "Turn the Mac's display off" },
    screenshot: { say: "Take a screenshot on the Mac (saved to the Desktop)", wait: true },
    battery: { say: "The Mac's battery and charging", wait: true },
    status: { say: "The Mac's battery, volume, the app in front, Wi-Fi", wait: true },
    say: { say: "Say something out loud on the Mac (text)" },
    dark_mode: { say: "Mac dark mode on or off (on: true/false)", wait: true },
    notify: { say: "Show a notification on the Mac (text)" },
    empty_trash: { say: "Empty the Mac's trash", confirm: true },
    brightness: { say: "Mac screen brightness up or down (action)" },
    search: { say: "Search the web in a browser on the Mac (url: the search address, browser: e.g. Google Chrome)", wait: true },
    steps: { say: "Run a short list of safe steps on the Mac (steps: open_app, open_url, search, keys, type, media, menu, wait, whatsapp_chat, whatsapp_send)", wait: true },
    keys: { say: "Press a keyboard shortcut on the Mac (keys: e.g. cmd+t)", wait: true },
    screen: { say: "Send a picture of the Mac's screen now (POST /home/mac/screen), so the tablet or website can show it", wait: true }
};
const screens = new Map();          // owner -> { buf, at, type } the last picture of the Mac's screen (kept 10 minutes)
const SCREEN_MS = 10 * 60 * 1000;
const MAX_SCREEN = 4 * 1024 * 1024;

const hash = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const newToken = () => "mac_" + crypto.randomBytes(24).toString("hex");

/** The owner a Mac token belongs to, or null. */
async function ownerOfToken(token) {
    if (!/^mac_[a-f0-9]{48}$/.test(String(token || ""))) return null;
    const HomeSettings = require("../models/homeSettings");
    const s = await HomeSettings.findOne({ "jarvis.mac.tokenHash": hash(token) }).select("owner jarvis.mac").lean();
    return s ? { owner: String(s.owner), name: (s.jarvis.mac && s.jarvis.mac.name) || "Mac" } : null;
}

/** A new token for this owner (the old one stops working). */
async function pair(owner, name = "Mac") {
    const HomeSettings = require("../models/homeSettings");
    await require("./homeAutomation").settingsOf(owner);
    const token = newToken();
    await HomeSettings.updateOne({ owner }, { $set: { "jarvis.mac": { tokenHash: hash(token), name: String(name).slice(0, 40), pairedAt: new Date() } } });
    const s = streams.get(String(owner));
    if (s) try { s.res.end(); } catch (e) { /* gone */ }
    return token;
}

/** The agent's stream opened: keep it, ping it every 20 s so proxies keep it open. */
function attach(owner, name, res, now = Date.now()) {
    const k = String(owner);
    const old = streams.get(k);
    if (old && old.res !== res) try { old.res.end(); } catch (e) { /* gone */ }
    const s = { res, name, since: now, seen: now, status: (old && old.status) || null };
    streams.set(k, s);
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch (e) { /* closed */ } }, 20000);
    res.on("close", () => { clearInterval(ping); if (streams.get(k) === s) streams.delete(k); });
    return s;
}

function online(owner) { return streams.has(String(owner)); }

/** Sends one command now. -> { ok, text } (text: the Mac's answer for `wait` commands), or { ok: false } when the Mac is offline. */
function send(owner, type, args = {}, { waitMs = 5000 } = {}) {
    const s = streams.get(String(owner));
    if (!s || !COMMANDS[type]) return Promise.resolve({ ok: false, offline: !s });
    const id = crypto.randomBytes(6).toString("hex");
    try { s.res.write(`event: command\ndata: ${JSON.stringify({ id, type, args })}\n\n`); } catch (e) { return Promise.resolve({ ok: false, offline: true }); }
    if (!COMMANDS[type].wait) return Promise.resolve({ ok: true, sent: true, id });
    return new Promise((resolve) => {
        const timer = setTimeout(() => { waiting.delete(id); resolve({ ok: true, sent: true, id, late: true }); }, waitMs);
        waiting.set(id, { resolve, timer });
    });
}

/** The agent's answer to a command. */
function result(owner, { id, ok, text, status } = {}) {
    const s = streams.get(String(owner));
    if (s) { s.seen = Date.now(); if (status && typeof status === "object") s.status = status; }
    const w = waiting.get(String(id || ""));
    if (!w) return false;
    clearTimeout(w.timer); waiting.delete(String(id));
    w.resolve({ ok: ok !== false, text: String(text || "").slice(0, 300) });
    return true;
}

function report(owner, status) { const s = streams.get(String(owner)); if (s && status && typeof status === "object") { s.status = status; s.seen = Date.now(); } }

/** The Mac sent a picture of its screen (JPEG or PNG). -> true when kept. */
function saveScreen(owner, buf, type = "image/jpeg", now = Date.now()) {
    if (!Buffer.isBuffer(buf) || buf.length < 100 || buf.length > MAX_SCREEN) return false;
    const jpeg = buf[0] === 0xff && buf[1] === 0xd8, png = buf[0] === 0x89 && buf[1] === 0x50;
    if (!jpeg && !png) return false;
    screens.set(String(owner), { buf, at: now, type: png ? "image/png" : "image/jpeg" });
    return true;
}
/** The last screen picture of this Mac (10 minutes at most), or null. */
function screen(owner, now = Date.now()) {
    const s = screens.get(String(owner));
    if (!s || now - s.at > SCREEN_MS) { screens.delete(String(owner)); return null; }
    return s;
}

/** Forgets this owner's Mac: the token stops working and the open stream is closed. */
async function unpair(owner) {
    const HomeSettings = require("../models/homeSettings");
    await HomeSettings.updateOne({ owner }, { $unset: { "jarvis.mac": "" } });
    const s = streams.get(String(owner));
    if (s) try { s.res.end(); } catch (e) { /* gone */ }
    streams.delete(String(owner));
    screens.delete(String(owner));
    return true;
}

function line(owner) {
    const s = streams.get(String(owner));
    if (!s) return "The Mac is not connected (its Stashr agent is not running).";
    const st = s.status || {};
    return `${s.name} is online${Number.isFinite(st.battery) ? `, battery ${st.battery} percent${st.charging ? ", charging" : ""}` : ""}${st.front ? `, ${st.front} in front` : ""}.`;
}

module.exports = { COMMANDS, hash, ownerOfToken, pair, unpair, attach, online, send, result, report, line, streams, saveScreen, screen };

#!/usr/bin/env node
/*
 * Stashr Mac agent: lets Jarvis (the home tablet, the website, Telegram) control this Mac instantly.
 *
 * It keeps ONE open stream to the Stashr server (GET /home/mac/stream). A command arrives the moment Jarvis sends it, is run
 * from the fixed list below (never arbitrary shell commands: every program and argument is fixed or checked), and the answer
 * goes back (POST /home/mac/result) so Jarvis can say it. Battery, volume and the app in front are reported every minute.
 *
 * Config: ~/.stashr-mac.json { "server": "https://…", "token": "mac_…" } (mac-agent/install.sh writes it and starts this
 * with launchd, so it runs at login and restarts if it stops). No npm packages: Node 18+ only.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const CONFIG = path.join(os.homedir(), ".stashr-mac.json");
const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
const SERVER = String(cfg.server || "").replace(/\/+$/, "");
const AUTH = { Authorization: `Bearer ${cfg.token}` };
const log = (...a) => console.log(new Date().toISOString(), ...a);

const run = (cmd, args = [], timeout = 8000) => new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || "").trim(), err: String(stderr || (err && err.message) || "").trim() }));
});
const osa = (script) => run("/usr/bin/osascript", ["-e", script]);
const q = (s) => String(s).replace(/[\\"]/g, "\\$&");                    // safe inside an AppleScript string

/* ───────── apps by spoken name ───────── */
const ALIAS = {
    "vs code": "Visual Studio Code", vscode: "Visual Studio Code", code: "Visual Studio Code", chrome: "Google Chrome", "google chrome": "Google Chrome",
    whatsapp: "WhatsApp", terminal: "Terminal", notes: "Notes", music: "Music", "apple music": "Music", mail: "Mail", messages: "Messages",
    calendar: "Calendar", finder: "Finder", settings: "System Settings", "system settings": "System Settings", "system preferences": "System Settings",
    xcode: "Xcode", "android studio": "Android Studio", teams: "Microsoft Teams", word: "Microsoft Word", excel: "Microsoft Excel", powerpoint: "Microsoft PowerPoint",
    photos: "Photos", safari: "Safari", spotify: "Spotify", slack: "Slack", zoom: "zoom.us", claude: "Claude", telegram: "Telegram", arc: "Arc", firefox: "Firefox"
};
function installedApps() {
    const out = [];
    for (const dir of ["/Applications", "/System/Applications", "/System/Applications/Utilities", path.join(os.homedir(), "Applications")]) {
        try { for (const f of fs.readdirSync(dir)) if (f.endsWith(".app")) out.push(f.slice(0, -4)); } catch (e) { /* missing */ }
    }
    return out;
}
/** "vs code" -> "Visual Studio Code"; "spotfy" -> "Spotify" (closest installed name). */
function appName(said) {
    const s = String(said || "").toLowerCase().replace(/\b(the|app|application|please)\b/g, " ").replace(/\s+/g, " ").trim();
    if (!s) return "";
    if (ALIAS[s]) return ALIAS[s];
    const apps = installedApps(), key = s.replace(/[^a-z0-9]/g, "");
    const exact = apps.find((a) => a.toLowerCase().replace(/[^a-z0-9]/g, "") === key);
    if (exact) return exact;
    const part = apps.filter((a) => a.toLowerCase().replace(/[^a-z0-9]/g, "").includes(key)).sort((a, b) => a.length - b.length)[0];
    return part || "";
}

/* ───────── readings ───────── */
async function battery() {
    const r = await run("/usr/bin/pmset", ["-g", "batt"]);
    const m = /(\d+)%;\s*([a-z ]+);/i.exec(r.out);
    return m ? { pct: Number(m[1]), charging: /charging|charged|finishing/i.test(m[2]) && !/discharging/i.test(m[2]), state: m[2].trim() } : null;
}
async function volume() {
    const r = await osa("set v to get volume settings\nreturn (output volume of v as text) & \",\" & (output muted of v as text)");
    const [v, muted] = r.out.split(",");
    return { level: Number(v), muted: muted === "true" };
}
async function frontApp() {
    const asn = await run("/usr/bin/lsappinfo", ["front"]);
    if (!asn.out) return "";
    const r = await run("/usr/bin/lsappinfo", ["info", "-only", "name", asn.out]);
    const m = /"name"="([^"]+)"/i.exec(r.out) || /=\s*"([^"]+)"/.exec(r.out);
    return m ? m[1] : "";
}
async function status() {
    const [b, v, front] = await Promise.all([battery(), volume().catch(() => null), frontApp().catch(() => "")]);
    return { battery: b ? b.pct : null, charging: b ? b.charging : null, volume: v ? v.level : null, muted: v ? v.muted : null, front, host: os.hostname() };
}


/* ───────── keyboard, typing, media keys (need Accessibility for node: System Settings → Privacy & Security → Accessibility) ───────── */
const KEY_CODES = { return: 36, enter: 36, tab: 48, space: 49, delete: 51, backspace: 51, escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126,
    home: 115, end: 119, pageup: 116, pagedown: 121, f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111 };
const MODS = { cmd: "command down", command: "command down", shift: "shift down", option: "option down", alt: "option down", ctrl: "control down", control: "control down" };
/** "cmd+shift+t" -> the System Events line that presses it, or "" when it is not a plain shortcut. Pure. */
function keyScript(keys) {
    const parts = String(keys || "").toLowerCase().replace(/\s+/g, "").split("+").filter(Boolean);
    if (!parts.length || parts.length > 4) return "";
    const key = parts.pop();
    const mods = parts.map((m) => MODS[m]);
    if (mods.some((m) => !m)) return "";
    const using = mods.length ? ` using {${mods.join(", ")}}` : "";
    if (KEY_CODES[key] !== undefined) return `tell application "System Events" to key code ${KEY_CODES[key]}${using}`;
    if (/^[a-z0-9\-=[\];',./`]$/.test(key)) return `tell application "System Events" to keystroke "${q(key)}"${using}`;
    return "";
}
async function pressKeys(keys) {
    const script = keyScript(keys);
    if (!script) return { ok: false, text: `I can't press ${keys}` };
    const r = await osa(script);
    return r.ok ? {} : { ok: false, text: "macOS needs permission: allow node under Privacy & Security → Accessibility" };
}
/** Types any text (Hindi too) by pasting it, then puts the clipboard back. */
async function typeText(text) {
    const old = await run("/usr/bin/pbpaste", []);
    await new Promise((resolve) => { const p = require("child_process").spawn("/usr/bin/pbcopy"); p.on("close", resolve); p.stdin.end(String(text)); });
    const r = await osa(`tell application "System Events" to keystroke "v" using {command down}`);
    setTimeout(() => { const p = require("child_process").spawn("/usr/bin/pbcopy"); p.stdin.end(old.out || ""); }, 1500);
    return r.ok ? {} : { ok: false, text: "macOS needs permission: allow node under Privacy & Security → Accessibility" };
}
/** The keyboard's own media keys: whatever is playing answers (Spotify, Music, YouTube in Chrome or Safari). */
async function mediaKey(action) {
    const code = { play_pause: 16, play: 16, pause: 16, next: 17, previous: 18 }[action] ?? 16;
    const js = `ObjC.import("Cocoa"); ObjC.import("CoreGraphics");
function post(down) {
  const ev = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(14, {x: 0, y: 0}, down ? 0xa00 : 0xb00, 0, 0, $(), 8, (${code} << 16) | ((down ? 0xa : 0xb) << 8), -1);
  $.CGEventPost(0, ev.CGEvent);
}
post(true); post(false);`;
    const r = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", js]);
    return r.ok ? {} : { ok: false, text: "macOS needs permission: allow node under Privacy & Security → Accessibility" };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** WhatsApp desktop: search the chat list for a name and open the first match. */
async function whatsappChat(name) {
    const r = await run("/usr/bin/open", ["-a", "WhatsApp"]);
    if (!r.ok) return { ok: false, text: "WhatsApp isn't installed on the Mac" };
    await sleep(1500);
    await osa(`tell application "WhatsApp" to activate`);
    await sleep(300);
    let k = await pressKeys("cmd+f");
    if (k.ok === false) return k;
    await sleep(500);
    await pressKeys("cmd+a");
    await typeText(name);
    await sleep(1600);
    await pressKeys("down");
    await sleep(250);
    await pressKeys("return");
    await sleep(900);
    return { text: `Opened ${name}'s chat.` };
}

/* ───────── the commands (the same list as server/utils/macLink.js) ───────── */
async function runningApp(names) {
    for (const n of names) { const r = await osa(`application "${q(n)}" is running`); if (r.out === "true") return n; }
    return "";
}
const COMMANDS = {
    async open_app({ app }) {
        const name = appName(app);
        if (!name) return { ok: false, text: `I couldn't find an app called ${app} on your Mac` };
        const r = await run("/usr/bin/open", ["-a", name]);
        return r.ok ? { text: `Opening ${name}.` } : { ok: false, text: `${name} didn't open` };
    },
    async quit_app({ app }) {
        const name = appName(app) || String(app || "");
        const r = await osa(`tell application "${q(name)}" to quit`);
        return r.ok ? { text: `Closed ${name}.` } : { ok: false, text: `I couldn't close ${name}` };
    },
    async open_url({ url }) {
        if (!/^https:\/\/[^\s"]+$/i.test(String(url || ""))) return { ok: false, text: "only https links can be opened" };
        const r = await run("/usr/bin/open", [url]);
        return { ok: r.ok };
    },
    async volume({ level, action }) {
        if (action === "mute") await osa("set volume with output muted");
        else if (action === "unmute") await osa("set volume without output muted");
        else if (action === "up" || action === "down") { const v = await volume(); await osa(`set volume output volume ${Math.max(0, Math.min(100, v.level + (action === "up" ? 12 : -12)))} without output muted`); }
        else if (Number.isFinite(Number(level))) await osa(`set volume output volume ${Math.max(0, Math.min(100, Math.round(Number(level))))} without output muted`);
        const v = await volume();
        return { text: v.muted ? "Your Mac is muted." : `Mac volume is at ${v.level} percent.` };
    },
    async media({ action }) {
        // YouTube (or anything else) playing in a browser: the keyboard's media keys reach it.
        const front = await frontApp().catch(() => "");
        if (/chrome|safari|arc|firefox|edge|brave|youtube/i.test(front) || (action !== "play" && action && !(await runningApp(["Spotify", "Music"])))) {
            const k = await mediaKey(action === "pause" || action === "play" ? "play_pause" : action);
            if (k.ok !== false) return { text: { next: "Next.", previous: "Previous.", pause: "Paused.", play: "Playing." }[action] || "Done." };
        }
        let app = await runningApp(["Spotify", "Music"]);
        // "Play some music on my laptop" with no player open: open Spotify (or Apple Music) and start it.
        if (!app && (action === "play" || !action)) {
            app = installedApps().includes("Spotify") ? "Spotify" : "Music";
            await run("/usr/bin/open", ["-a", app]);
            await new Promise((r) => setTimeout(r, 2500));
        }
        if (!app) return { ok: false, text: "neither Spotify nor Music is open on the Mac" };
        const verb = { next: "next track", previous: "previous track", pause: "pause", play: "play" }[action] || "playpause";
        await osa(`tell application "${app}" to ${verb}`);
        if (action === "pause") return { text: `Paused ${app}.` };
        const now = await osa(`tell application "${app}" to (name of current track as text) & " by " & (artist of current track as text)`);
        return { text: now.ok && now.out ? `Now playing ${now.out}.` : `${app} is playing.` };
    },
    async lock() { await run("/usr/bin/pmset", ["displaysleepnow"]); return {}; },
    async display_off() { await run("/usr/bin/pmset", ["displaysleepnow"]); return {}; },
    async sleep() { setTimeout(() => run("/usr/bin/pmset", ["sleepnow"]), 1500); return {}; },
    async screenshot() {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
        const file = path.join(os.homedir(), "Desktop", `Jarvis screenshot ${stamp}.png`);
        const r = await run("/usr/sbin/screencapture", ["-x", file]);
        return r.ok ? { text: "Screenshot saved on your Mac's Desktop." } : { ok: false, text: "the screenshot failed (allow Screen Recording for node in System Settings)" };
    },
    async battery() {
        const b = await battery();
        return b ? { text: `Your Mac is at ${b.pct} percent${b.charging ? ", charging" : ""}.` } : { ok: false, text: "I couldn't read the battery" };
    },
    async status() {
        const s = await status();
        return { text: `Your Mac is at ${s.battery} percent battery${s.charging ? ", charging" : ""}, volume ${s.muted ? "muted" : `${s.volume} percent`}${s.front ? `, with ${s.front} in front` : ""}.`, status: s };
    },
    async say({ text }) { run("/usr/bin/say", ["-v", "Daniel", String(text || "").slice(0, 300)], 60000); return {}; },
    async notify({ text }) { await osa(`display notification "${q(String(text || "").slice(0, 200))}" with title "Jarvis"`); return {}; },
    async dark_mode({ on }) {
        const r = await osa(`tell application "System Events" to tell appearance preferences to set dark mode to ${on ? "true" : "false"}`);
        return r.ok ? { text: `Dark mode is ${on ? "on" : "off"}.` } : { ok: false, text: "macOS needs permission: allow node to control System Events" };
    },
    async empty_trash() { const r = await osa(`tell application "Finder" to empty trash`); return { ok: r.ok }; },
    /** "Open Chrome and search for Azure tutorials": a Google (or YouTube) search address, in the browser asked for. */
    async search({ url, browser }) {
        if (!/^https:\/\/(www\.google\.com\/search\?q=|www\.youtube\.com\/results\?search_query=)[^\s"]+$/.test(String(url || ""))) return { ok: false, text: "that is not a search address" };
        const app = browser ? appName(browser) : "";
        const r = await run("/usr/bin/open", app ? ["-a", app, url] : [url]);
        return r.ok ? { text: "" } : { ok: false, text: app ? `${app} didn't open` : "the browser didn't open" };
    },
    /** "Show my laptop screen": a picture of the screen, made smaller, sent to Stashr (POST /home/mac/screen). */
    async screen() {
        const file = path.join(os.tmpdir(), `stashr-screen-${process.pid}.jpg`);
        const shot = await run("/usr/sbin/screencapture", ["-x", "-t", "jpg", file], 15000);
        if (!shot.ok) return { ok: false, text: "macOS needs permission: allow Screen Recording for node in System Settings, Privacy and Security" };
        await run("/usr/bin/sips", ["-Z", "1600", "-s", "formatOptions", "60", file], 15000);
        try {
            const buf = fs.readFileSync(file);
            const r = await fetch(SERVER + "/home/mac/screen", { method: "POST", headers: { ...AUTH, "Content-Type": "image/jpeg" }, body: buf, signal: AbortSignal.timeout(20000) });
            return r.ok ? { text: "" } : { ok: false, text: `the upload failed (HTTP ${r.status})` };
        } catch (e) { return { ok: false, text: `the upload failed: ${e.message}` }; }
        finally { try { fs.unlinkSync(file); } catch (e) { /* gone */ } }
    },
    async keys({ keys }) { return pressKeys(keys); },
    /** A short plan from Jarvis (server/utils/screenAgent.js): only these steps, each checked here again. */
    async steps({ steps }) {
        const said = [];
        for (const st of (Array.isArray(steps) ? steps : []).slice(0, 12)) {
            let r = {};
            if (st.do === "open_app") r = await COMMANDS.open_app({ app: st.app });
            else if (st.do === "open_url") r = await COMMANDS.open_url({ url: st.url });
            else if (st.do === "search") {
                const url = st.site === "youtube" ? `https://www.youtube.com/results?search_query=${encodeURIComponent(st.text)}` : `https://www.google.com/search?q=${encodeURIComponent(st.text)}`;
                r = await COMMANDS.search({ url });
            }
            else if (st.do === "keys") r = await pressKeys(st.keys);
            else if (st.do === "type") r = await typeText(String(st.text || "").slice(0, 1000));
            else if (st.do === "media") r = await mediaKey(st.action);
            else if (st.do === "wait") await sleep(Math.max(100, Math.min(5000, Number(st.ms) || 800)));
            else if (st.do === "menu") {
                const app = appName(st.app) || st.app || await frontApp();
                const m = await osa(`tell application "${q(app)}" to activate\ndelay 0.3\ntell application "System Events" to tell process "${q(app)}" to click menu item "${q(st.item)}" of menu "${q(st.menu)}" of menu bar 1`);
                r = m.ok ? {} : { ok: false, text: `no menu item ${st.item} in ${st.menu}` };
            }
            else if (st.do === "whatsapp_chat") r = await whatsappChat(st.name);
            else if (st.do === "whatsapp_send") {
                r = await whatsappChat(st.name);
                if (r.ok !== false) { await typeText(String(st.text || "").slice(0, 1000)); await sleep(400); await pressKeys("return"); r = { text: `Sent to ${st.name}.` }; }
            }
            else continue;
            if (r && r.ok === false) return { ok: false, text: r.text || `step ${st.do} failed` };
            if (r && r.text) said.push(r.text);
            if (st.do === "open_app" || st.do === "open_url" || st.do === "search") await sleep(1200);
        }
        return { text: said.length ? said[said.length - 1] : "" };
    },
    async brightness({ action }) {
        const r = await osa(`tell application "System Events" to key code ${action === "down" ? 145 : 144}`);
        return r.ok ? {} : { ok: false, text: "macOS needs permission: allow node under Accessibility" };
    }
};

/* ───────── talking to the server ───────── */
async function post(p, body) {
    try { await fetch(SERVER + p, { method: "POST", headers: { ...AUTH, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) }); }
    catch (e) { log("post failed", p, e.message); }
}

async function handle(cmd) {
    const t0 = Date.now();
    const fn = COMMANDS[cmd.type];
    let out;
    try { out = fn ? await fn(cmd.args || {}) : { ok: false, text: "this Mac agent doesn't know that command yet" }; }
    catch (e) { out = { ok: false, text: e.message }; }
    log(cmd.type, JSON.stringify(cmd.args || {}), `${Date.now() - t0} ms`, out.ok === false ? "FAILED " + out.text : "ok");
    await post("/home/mac/result", { id: cmd.id, ok: out.ok !== false, text: out.text || "", status: out.status });
}

let backoff = 1000;
async function connect() {
    for (;;) {
        try {
            const res = await fetch(SERVER + "/home/mac/stream", { headers: { ...AUTH, Accept: "text/event-stream" } });
            if (res.status === 401) { log("token refused: pair the Mac again from the Jarvis page"); await new Promise((r) => setTimeout(r, 60000)); continue; }
            if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
            log("connected to", SERVER);
            backoff = 1000;
            post("/home/mac/status", { status: await status() });
            const dec = new TextDecoder();
            let buf = "";
            for await (const chunk of res.body) {
                buf += dec.decode(chunk, { stream: true });
                let i;
                while ((i = buf.indexOf("\n\n")) >= 0) {
                    const block = buf.slice(0, i); buf = buf.slice(i + 2);
                    const ev = /^event: (.+)$/m.exec(block), data = /^data: (.+)$/m.exec(block);
                    if (ev && ev[1] === "command" && data) { try { handle(JSON.parse(data[1])); } catch (e) { log("bad command", e.message); } }
                }
            }
            throw new Error("stream closed");
        } catch (e) {
            log("disconnected:", e.message, `retrying in ${backoff / 1000} s`);
            await new Promise((r) => setTimeout(r, backoff));
            backoff = Math.min(backoff * 2, 15000);
        }
    }
}

setInterval(async () => post("/home/mac/status", { status: await status() }), 60000).unref();
module.exports = { appName, COMMANDS, status, keyScript };
if (require.main === module) connect();

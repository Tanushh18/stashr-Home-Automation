/*
 * The leader server. One Stashr server is chosen on the Server Manager page; every other server becomes a standby and
 * answers the apps' requests with 503 ("not me, ask the leader"). Every Stashr app, the website and the extension already
 * move on to the next server on a 502/503/504, so they all end up on the leader whatever order their server list is in.
 *
 * Left open on every server so it can always be managed and nothing goes silent: health checks, the Server Manager, the
 * server-list registry, the Telegram webhook and the monitoring tick (see OPEN).
 *
 * Safety: the choice is kept in the shared database and read every 10 seconds. A standby checks the leader's /health every 15 seconds;
 * after 3 misses in a row the leader counts as down and the standbys serve again (unless "fail open" is switched off on the page),
 * until the leader answers again. No leader chosen = nothing changes.
 */
const ServerLeader = require("../models/serverLeader");

const REFRESH_MS = 10000;
const PROBE_MS = 15000;
const MISSES_TO_DOWN = 3;
const HISTORY_KEEP = 25;

/** Paths that every server answers, leader or not. */
const OPEN = [
    /^\/(health|healthz|livez|readyz|ping|api\/health)?$/,
    /^\/api\/server-manager(\/|$)/,
    /^\/leader$/,
    /^\/registry(\/|$)/,
    /^\/telegram\/webhook\//,
    /^\/render\/ops\/tick$/
];

const state = { url: "", failOpen: true, setAt: null, setBy: "", history: [], loadedAt: 0, misses: 0, down: false, probedAt: 0 };

const originOf = (u) => { try { return new URL(String(u || "").trim()).origin; } catch (e) { return ""; } };
const hostOf = (u) => { try { return new URL(String(u || "").trim()).host.toLowerCase(); } catch (e) { return ""; } };

/** The public addresses this process knows for itself from its environment (Render sets RENDER_EXTERNAL_URL; SELF_URL is for any other host). */
function ownHosts(env = process.env) {
    return [env.SELF_URL, env.RENDER_EXTERNAL_URL].map((v) => { const s = String(v || "").trim(); return hostOf(/^https?:\/\//.test(s) ? s : s ? "https://" + s : ""); }).filter(Boolean);
}

/** The address this request came to: what the proxy forwarded, else the Host header. */
function requestHost(req) {
    const h = (req.headers && (req.headers["x-forwarded-host"] || req.headers.host)) || "";
    return String(h).split(",")[0].trim().toLowerCase();
}

/** "none" (no leader chosen), "leader" or "standby" for a request. */
function roleFor(req, env = process.env) {
    // LOCAL_LEADER=true: a developer's local server (sharing the database for a test) always serves its own requests,
    // without changing the leader every other server follows.
    if (String(env.LOCAL_LEADER || "") === "true") return "leader";
    if (!state.url) return "none";
    const lead = hostOf(state.url);
    if (requestHost(req) === lead || ownHosts(env).includes(lead)) return "leader";
    return "standby";
}

const isOpen = (p) => OPEN.some((re) => re.test(String(p || "/").split("?")[0]));

function middleware(req, res, next) {
    if (!state.url || isOpen(req.path) || req.method === "OPTIONS") return next();
    // Jarvis acting inside this same server (utils/stashrSelf.js) is already on the server that answered the person.
    if (require("./stashrSelf").ownerOf(req)) return next();
    const role = roleFor(req);
    if (role !== "standby") return next();
    if (state.down && state.failOpen) { res.set("X-Stashr-Leader-Down", "1"); return next(); }
    res.set({ "X-Stashr-Standby": "1", "X-Stashr-Leader": state.url, "Cache-Control": "no-store" });
    return res.status(503).json({ error: "This server is on standby. Use the leader server.", standby: true, leader: state.url });
}

const publicState = () => ({ leader: state.url || null, failOpen: state.failOpen, setAt: state.setAt, setBy: state.setBy, leaderDown: Boolean(state.url && state.down) });

function apply(doc) {
    const d = doc || {};
    state.url = originOf(d.url) || "";
    state.failOpen = d.failOpen !== false;
    state.setAt = d.setAt || null;
    state.setBy = d.setBy || "";
    state.history = Array.isArray(d.history) ? d.history.slice(-HISTORY_KEEP).reverse() : [];
    state.loadedAt = Date.now();
    if (!state.url) { state.misses = 0; state.down = false; }
}

async function refresh() {
    try { apply(await ServerLeader.findById("leader").lean()); return true; }
    catch (e) { return false; }                            // the database is not reachable: keep what we know
}

/** Is the leader answering? Counts consecutive misses; a standby serves again once it is down (when fail-open is on). */
async function probeLeader(fetchImpl = fetch) {
    if (!state.url) return;
    state.probedAt = Date.now();
    let ok = false;
    try {
        const r = await fetchImpl(state.url + "/health", { signal: AbortSignal.timeout(6000), headers: { Accept: "application/json" } });
        const body = r.ok ? await r.json().catch(() => null) : null;
        ok = Boolean(body && body.status === "ok" && (!body.database || body.database.connected !== false));
    } catch (e) { ok = false; }
    if (ok) { state.misses = 0; state.down = false; }
    else { state.misses++; if (state.misses >= MISSES_TO_DOWN) state.down = true; }
}

/** Saves a new leader ("" = none). Returns the new public state. `by` is the administrator's email. */
async function setLeader({ url, failOpen, by }) {
    const next = url === "" || url === null ? "" : originOf(url);
    const doc = (await ServerLeader.findById("leader")) || new ServerLeader({ _id: "leader" });
    const from = doc.url || "";
    if (typeof failOpen === "boolean") doc.failOpen = failOpen;
    if (next !== from) {
        doc.history.push({ at: new Date(), by: String(by || ""), from, to: next, note: next ? "leader changed" : "leader mode switched off" });
        if (doc.history.length > HISTORY_KEEP) doc.history = doc.history.slice(-HISTORY_KEEP);
        doc.url = next; doc.setAt = new Date(); doc.setBy = String(by || "");
    } else if (typeof failOpen === "boolean") {
        doc.history.push({ at: new Date(), by: String(by || ""), from, to: next, note: "fail-open " + (failOpen ? "on" : "off") });
    }
    await doc.save();
    apply(doc.toObject());
    state.misses = 0; state.down = false;
    return publicState();
}

let timers = [];
function start() {
    if (timers.length) return;
    const t1 = setInterval(() => { void refresh(); }, REFRESH_MS), t2 = setInterval(() => { void probeLeader(); }, PROBE_MS);
    t1.unref(); t2.unref(); timers = [t1, t2];
    void refresh();
}
function stop() { timers.forEach(clearInterval); timers = []; }

/** The address Telegram should call: the leader's when there is one, else this server's own (utils/telegramBot.js). */
const leaderBase = () => state.url || "";

module.exports = { middleware, roleFor, publicState, setLeader, refresh, probeLeader, start, stop, leaderBase, history: () => state.history.slice(), apply, originOf, hostOf, ownHosts, requestHost, isOpen, OPEN, _state: state, MISSES_TO_DOWN };

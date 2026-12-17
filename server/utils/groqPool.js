/*
 * One pool for every Groq user in Stashr. The keys come from the server's environment, however many there are; the admin decides on
 * the Groq page which service may use which key, and sets limits per service. Nothing else in the server picks a Groq key by itself.
 *
 *   keys     every GROQ_API_KEY, GROQ_API_KEY_2 … GROQ_API_KEY_<n> and every key of GROQ_API_KEYS=a,b,c, read from the environment at
 *            the moment they are needed: a key added to the environment shows up (restart) as "shared" and is used at once
 *   services dealradar (Deal Radar labelling and live corrections), linkedin (form answers), jarvis, assistant (Ask AI), chat (Stashr Chat fallback), diagnosis (Render logs)
 *   assign   per key: "shared" (anyone, the default) | "dealradar" | "stashr" (any Stashr task: LinkedIn, Jarvis, Assistant, diagnosis) | one service
 *   limits   per service: on/off, requests per day, tokens per day (0 = no cap); counted by this server, per UTC day
 *
 * keysFor(service) is synchronous (it reads a snapshot refreshed from the database every 15 s and after every change). A service that
 * is off, over its limit or without keys gets [], and falls back as it always did (Deal Radar: the in-house model; Jarvis: the local
 * model; Assistant: the next provider).
 */
const SERVICES = [
    { id: "dealradar", group: "dealradar", label: "Deal Radar", hint: "labelling and live corrections" },
    { id: "linkedin", group: "stashr", label: "LinkedIn", hint: "auto-apply form answers" },
    { id: "jobs", group: "stashr", label: "Jobs Autopilot", hint: "company-site applications: job analysis, screening answers, cover letters" },
    { id: "jarvis", group: "stashr", label: "Jarvis", hint: "voice and chat brain" },
    { id: "assistant", group: "stashr", label: "Assistant", hint: "Ask AI in the launcher" },
    { id: "chat", group: "stashr", label: "Stashr Chat", hint: "answers the local model could not give, and teaches it" },
    { id: "diagnosis", group: "stashr", label: "AI diagnosis", hint: "Render log diagnosis" }
];
const GROUPS = new Set(["shared", "dealradar", "stashr"]);
const ID_OK = new Set([...GROUPS, ...SERVICES.map((s) => s.id)]);

/** Every Groq key in the environment, in a stable order: GROQ_API_KEY, then GROQ_API_KEY_2, _3 … (any number), then GROQ_API_KEYS=a,b,c. */
function envKeys(env = process.env) {
    const numbered = [];
    let list = "";
    for (const [name, value] of Object.entries(env)) {
        const m = /^GROQ_API_KEY(?:_(\d+))?$/i.exec(name);
        if (m) numbered.push([m[1] ? Number(m[1]) : 1, String(value || "").trim()]);
        else if (/^GROQ_API_KEYS$/i.test(name)) list = String(value || "");
    }
    numbered.sort((a, b) => a[0] - b[0]);
    const raw = [...numbered.map((x) => x[1]), ...list.split(",").map((k) => k.trim())].filter(Boolean);
    return [...new Set(raw)];
}
const keyId = (key) => `…${String(key).slice(-4)}`;

let cfg = { assign: {}, limits: {}, friendPercent: 30 };
const usage = new Map();                        // "date|service" -> { requests, tokens, blocked }
const today = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const bucket = (service, date = today()) => { const k = `${date}|${service}`; if (!usage.has(k)) usage.set(k, { requests: 0, tokens: 0, blocked: 0 }); return usage.get(k); };
const limitsOf = (service) => ({ enabled: true, requestsPerDay: 0, tokensPerDay: 0, ...((cfg.limits || {})[service] || {}) });
const serviceOf = (id) => SERVICES.find((s) => s.id === id);

/** May `service` use the key with this id, given the assignment (a key nobody assigned is shared). */
function allowedFor(id, service) {
    const v = (cfg.assign || {})[id];
    if (!v || v === "shared") return true;
    if (v === service) return true;
    const s = serviceOf(service);
    return v === "stashr" && Boolean(s) && s.group === "stashr";
}

/** Why the service cannot use Groq right now ("" = it can). */
function blockedReason(service) {
    const l = limitsOf(service);
    if (l.enabled === false) return "off";
    const u = bucket(service);
    if (l.requestsPerDay > 0 && u.requests >= l.requestsPerDay) return "requests limit reached";
    if (l.tokensPerDay > 0 && u.tokens >= l.tokensPerDay) return "tokens limit reached";
    return "";
}

/** The friend's share of the keys a service may use (percent, set on the Groq page; 30 = 3 keys in every 10): the last ones are the friend's,
 *  the rest yours; with fewer than 6 keys both share them. */
const friendPercent = () => { const v = Number(cfg.friendPercent); return Number.isFinite(v) ? Math.min(90, Math.max(5, v)) : 30; };
function friendCount(total, percent = friendPercent()) { return Math.min(total - 1, Math.max(1, Math.round(total * percent / 100))); }
function shareOf(keys, friend = require("./tenant").isFriend()) {
    if (keys.length < 6) return keys;
    const n = friendCount(keys.length);
    return friend ? keys.slice(-n) : keys.slice(0, -n);
}

/** The keys this service may use now: [] when it is off or over its limit. */
function keysFor(service, env = process.env) {
    if (blockedReason(service)) return [];
    return shareOf(envKeys(env)).filter((k) => allowedFor(keyId(k), service));
}

/** The keys outside this service's share that it may fall back on when its own fail. */
function spillFor(service, env = process.env) {
    if (blockedReason(service)) return [];
    const all = envKeys(env), own = new Set(shareOf(all));
    return all.filter((k) => !own.has(k) && allowedFor(keyId(k), service));
}

/** A service wanted Groq and found nothing it may use (off, over its limit, no key): shown as "blocked" on the page. */
function noteBlocked(service) { bucket(service).blocked++; persist(service, { blocked: 1 }); }

/** Count a Groq call (requests, tokens) against a service. Never throws. */
function record(service, { requests = 1, tokens = 0 } = {}) {
    const u = bucket(service);
    u.requests += requests; u.tokens += tokens;
    let friend = false;
    try { friend = require("./tenant").isFriend(); } catch { /* no tenant: yours */ }
    if (friend) { u.friendRequests = (u.friendRequests || 0) + requests; u.friendTokens = (u.friendTokens || 0) + tokens; }
    persist(service, { requests, tokens, friendRequests: friend ? requests : 0, friendTokens: friend ? tokens : 0 });
}

// ---- persistence (all best effort: the pool keeps working from memory when the database is away)
const pending = new Map();
let flushing = null;
function persist(service, inc) {
    const k = `${today()}|${service}`;
    const p = pending.get(k) || { requests: 0, tokens: 0, blocked: 0, friendRequests: 0, friendTokens: 0 };
    p.requests += inc.requests || 0; p.tokens += inc.tokens || 0; p.blocked += inc.blocked || 0;
    p.friendRequests += inc.friendRequests || 0; p.friendTokens += inc.friendTokens || 0;
    pending.set(k, p);
    if (!flushing) flushing = setTimeout(flush, 2000);
    if (flushing && flushing.unref) flushing.unref();
}
async function flush() {
    flushing = null;
    const rows = [...pending.entries()];
    pending.clear();
    if (!rows.length) return;
    try {
        const { GroqPoolUsage } = require("../models/groqPool");
        for (const [k, p] of rows) {
            const [date, service] = k.split("|");
            await GroqPoolUsage.updateOne({ _id: k }, { $inc: p, $setOnInsert: { date, service, expiresAt: new Date(Date.now() + 40 * 86400e3) } }, { upsert: true });
        }
    } catch { /* memory still has the numbers */ }
}

/** Read the allocation, the limits and today's usage from the database. */
async function load() {
    try {
        const { GroqPoolConfig, GroqPoolUsage } = require("../models/groqPool");
        const doc = await GroqPoolConfig.findById("main").lean();
        cfg = { assign: (doc && doc.assign) || {}, limits: (doc && doc.limits) || {}, friendPercent: doc && Number.isFinite(doc.friendPercent) ? doc.friendPercent : 30 };
        const d = today();
        for (const row of await GroqPoolUsage.find({ date: d }).lean()) {
            const u = bucket(row.service, d);
            u.requests = Math.max(u.requests, row.requests || 0); u.tokens = Math.max(u.tokens, row.tokens || 0); u.blocked = Math.max(u.blocked, row.blocked || 0);
            u.friendRequests = Math.max(u.friendRequests || 0, row.friendRequests || 0); u.friendTokens = Math.max(u.friendTokens || 0, row.friendTokens || 0);
        }
    } catch { /* keep what is in memory */ }
}

const num = (v, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; };

/** Validate and save a change: { assign: { keyId: value }, limits: { service: { enabled, requestsPerDay, tokensPerDay } } }. Throws a 400-style error on bad input. */
async function update({ assign, limits, friendPercent: fp } = {}, env = process.env) {
    const known = new Set(envKeys(env).map(keyId));
    const next = { assign: { ...(cfg.assign || {}) }, limits: { ...(cfg.limits || {}) }, friendPercent: friendPercent() };
    if (fp !== undefined) {
        const v = Number(fp);
        if (!Number.isFinite(v) || v < 5 || v > 90) throw Object.assign(new Error("The friend's share must be between 5 and 90 percent."), { status: 400 });
        next.friendPercent = Math.round(v);
    }
    if (assign) {
        for (const [id, v] of Object.entries(assign)) {
            if (!known.has(id)) throw Object.assign(new Error(`Unknown key ${id}.`), { status: 400 });
            if (!ID_OK.has(v)) throw Object.assign(new Error(`Unknown service "${v}".`), { status: 400 });
            if (v === "shared") delete next.assign[id]; else next.assign[id] = v;
        }
    }
    if (limits) {
        for (const [s, l] of Object.entries(limits)) {
            if (!serviceOf(s)) throw Object.assign(new Error(`Unknown service "${s}".`), { status: 400 });
            const cur = limitsOf(s);
            next.limits[s] = {
                enabled: l.enabled === undefined ? cur.enabled : Boolean(l.enabled),
                requestsPerDay: l.requestsPerDay === undefined ? cur.requestsPerDay : num(l.requestsPerDay, 10_000_000),
                tokensPerDay: l.tokensPerDay === undefined ? cur.tokensPerDay : num(l.tokensPerDay, 1_000_000_000)
            };
        }
    }
    cfg = next;
    try {
        const { GroqPoolConfig } = require("../models/groqPool");
        await GroqPoolConfig.updateOne({ _id: "main" }, { $set: { assign: next.assign, limits: next.limits, friendPercent: next.friendPercent, updatedAt: new Date() } }, { upsert: true });
    } catch { /* kept in memory; the next save retries */ }
    return snapshot(env);
}

/** What the page shows right now (no history). */
function snapshot(env = process.env) {
    const keys = envKeys(env).map((k) => ({ id: keyId(k), assign: (cfg.assign || {})[keyId(k)] || "shared" }));
    return {
        envKeyCount: keys.length,
        friendPercent: friendPercent(),
        keys,
        services: SERVICES.map((s) => {
            const l = limitsOf(s.id), u = bucket(s.id), allowed = keys.filter((k) => allowedFor(k.id, s.id)).map((k) => k.id);
            const reason = blockedReason(s.id);
            return { id: s.id, label: s.label, hint: s.hint, group: s.group, keys: allowed, limits: l, today: { ...u }, status: reason || (allowed.length ? "ok" : "no keys") };
        })
    };
}

/** Usage per service for the last `days` days, oldest first (needs the database). */
async function history(days = 7) {
    const out = {};
    for (const s of SERVICES) out[s.id] = [];
    const dates = Array.from({ length: days }, (_, i) => today(Date.now() - (days - 1 - i) * 86400e3));
    let rows = [];
    try { const { GroqPoolUsage } = require("../models/groqPool"); rows = await GroqPoolUsage.find({ date: { $in: dates } }).lean(); } catch { /* memory only */ }
    for (const s of SERVICES) {
        for (const d of dates) {
            const r = rows.find((x) => x.date === d && x.service === s.id);
            const m = usage.get(`${d}|${s.id}`);
            out[s.id].push({ date: d, requests: Math.max((r && r.requests) || 0, (m && m.requests) || 0), tokens: Math.max((r && r.tokens) || 0, (m && m.tokens) || 0) });
        }
    }
    return out;
}

let timer = null;
function start() {
    if (timer) return timer;
    void load();
    timer = setInterval(() => { void load(); }, 15000);
    if (timer.unref) timer.unref();
    return timer;
}
const reset = () => { cfg = { assign: {}, limits: {} }; usage.clear(); pending.clear(); };
const setConfig = (c) => { cfg = { assign: (c && c.assign) || {}, limits: (c && c.limits) || {} }; };

module.exports = { shareOf, SERVICES, envKeys, keyId, keysFor, spillFor, noteBlocked, allowedFor, blockedReason, record, load, update, snapshot, history, start, flush, reset, setConfig };

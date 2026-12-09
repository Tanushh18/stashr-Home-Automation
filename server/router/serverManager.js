/*
 * Stashr Server Manager (website page /server-manager, administrators only).
 *
 *   GET /api/server-manager/overview    every known server (live health + what it is serving) and every app (version,
 *                                       built-in server list, devices by version, registry visitors)
 *   GET /api/server-manager/leader      which server is the leader, the fail-open setting and the last changes
 *   PUT /api/server-manager/leader       choose the leader ({ url }, "" or null = no leader) and/or { failOpen }; only a healthy server can be chosen
 *   GET /api/server-manager/training-stats   how much training data the accounts that opted in to sharing hold
 *   GET /api/server-manager/training-export  that data, de-identified, as newline-separated JSON (only accounts that switched sharing on)
 *   GET /api/server-manager/peer-stats  this one server's counters; read by the other servers with a signature made from
 *                                       the shared SECRET_KEY (so the page sees all servers through whichever it reached)
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const { isAdminEmail } = require("../utils/features");
const stats = require("../utils/requestStats");
const liveSpecs = require("../utils/liveSpecs");
const vmServices = require("../utils/vmServices");
const trainingExport = require("../utils/trainingExport");
const leader = require("../utils/leader");
const telegramBot = require("../utils/telegramBot");
const catalog = require("../utils/appServerCatalog");
const HomeDevice = require("../models/homeDevice");
const RegistryVisit = require("../models/registryVisit");
const Registry = require("../models/registry");
const pkg = require("../package.json");

const adminOnly = (req, res, next) => (isAdminEmail(req.rootUser && req.rootUser.email) ? next() : res.status(403).json({ error: "Not allowed." }));
const SKEW_MS = 5 * 60 * 1000;
const secret = () => process.env.SECRET_KEY || "";
const sign = (ts) => crypto.createHmac("sha256", secret()).update("server-manager|" + ts).digest("hex");
const peerHeader = () => { const ts = String(Date.now()); return `${ts}.${sign(ts)}`; };
const peerOk = (value) => {
    const [ts, sig] = String(value || "").split(".");
    if (!ts || !sig || !secret() || Math.abs(Date.now() - Number(ts)) > SKEW_MS) return false;
    const want = Buffer.from(sign(ts)), got = Buffer.from(sig);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
};

const selfInfo = () => ({
    serverVersion: pkg.version,
    uptimeSeconds: Math.round(process.uptime()),
    node: process.version,
    host: process.env.RENDER ? "render" : (process.env.SELF_URL || ""),
    ...stats.snapshot(),
    system: liveSpecs.snapshot()
});

const timed = async (url, headers = {}, ms = 9000) => {
    const started = Date.now();
    try {
        const r = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(ms) });
        let body = null;
        try { body = await r.json(); } catch (e) { /* not JSON */ }
        return { ok: r.ok, status: r.status, ms: Date.now() - started, body, routing: r.headers.get("x-render-routing") || "" };
    } catch (e) { return { ok: false, status: 0, ms: Date.now() - started, body: null, error: e && e.name === "TimeoutError" ? "timed out (asleep?)" : "unreachable" }; }
};

async function probeServer(url) {
    const [health, peer] = await Promise.all([timed(url + "/health"), timed(url + "/api/server-manager/peer-stats", { "x-stashr-peer": peerHeader() })]);
    const h = health.body || {};
    return {
        url,
        provider: /onrender\.com/.test(url) ? "Render" : /sslip\.io|oraclecloud|130\.210/.test(url) ? "Oracle Cloud" : "Other",
        up: Boolean(health.ok && h.status === "ok"),
        suspended: /suspend/i.test(health.routing || ""),
        status: health.status, ms: health.ms, error: health.error || "",
        database: h.database ? Boolean(h.database.connected) : null,
        uptimeSeconds: Number.isFinite(h.uptime) ? Math.round(h.uptime) : null,
        deploy: h.update || null,
        role: peer.ok && peer.body ? peer.body.role || "none" : null,
        stats: peer.ok && peer.body && peer.body.apps ? { ...peer.body, system: peer.body.system ? { ...peer.body.system, history: undefined } : undefined } : null,
        statsNote: peer.ok ? "" : peer.status === 404 ? "This server has not been updated with the Server Manager yet." : "Request counts unavailable."
    };
}

const semverCmp = (a, b) => { const x = String(a || "").split(".").map(Number), y = String(b || "").split(".").map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };

const latestKept = new Map();
/** Newest release of an app. When GitHub cannot be read right now (its limit for servers without a token), the last good answer is shown, marked stale. */
async function latestOf(key) {
    try {
        const updates = require("./mobileUpdates");
        const r = key === "android" ? await updates._latest.main() : await updates._latest.side(key);
        const value = { version: r.version, versionCode: r.versionCode, publishedAt: r.publishedAt || null };
        latestKept.set(key, value);
        return value;
    } catch (e) {
        const kept = latestKept.get(key);
        return kept ? { ...kept, stale: true } : { error: "Could not read the release from GitHub just now (its request limit). It will fill in on the next refresh." };
    }
}

router.get("/peer-stats", (req, res) => {
    if (!peerOk(req.headers["x-stashr-peer"])) return res.status(403).json({ error: "Not allowed." });
    res.set("Cache-Control", "no-store");
    return res.json({ ...selfInfo(), role: leader.roleFor(req), leader: leader.publicState() });
});

router.get("/overview", authenticate, adminOnly, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        let registryUrls = [];
        try { const row = await Registry.findOne({ app: "stashr" }).lean(); registryUrls = (row && row.urls) || []; } catch (e) { /* none */ }
        const urls = catalog.knownServers(registryUrls);
        const servers = await Promise.all(urls.map(probeServer));
        const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
        const visits = await RegistryVisit.find({ day: { $gte: since } }).lean().catch(() => []);
        const visitors = {};
        for (const v of visits) (visitors[v.app] = visitors[v.app] || new Set()).add(v.visitor);
        const devices = await HomeDevice.find({ owner: req.rootUser._id }).lean().catch(() => []);
        const apps = [];
        for (const a of catalog.APPS) {
            const latest = a.release ? await latestOf(a.release) : null;
            const mine = devices.filter((d) => (a.key === "hub" && d.kind === "hub") || (a.key === "tv" && d.kind === "tv" && !d.parent) || (a.key === "where" && d.kind === "phone" && ((d.status || {}).agent === "stashr-where")));
            const byVersion = {};
            for (const d of mine) { const s = d.status || {}, h = s.health || {}; const v = String(s.version || h.appVersion || "unknown"); byVersion[v] = (byVersion[v] || 0) + 1; }
            const deviceList = mine.map((d) => { const s = d.status || {}, h = s.health || {}; const v = String(s.version || h.appVersion || "unknown"); return { name: d.name, version: v, online: d.online === true, lastSeen: d.lastSeen || null, current: Boolean(latest && latest.version && v === latest.version) }; })
                .sort((x, y) => semverCmp(y.version, x.version) || String(x.name).localeCompare(String(y.name)));
            const perServer = servers.map((s) => {
                const row = s.stats && s.stats.apps ? s.stats.apps[a.kind] : null;
                return { url: s.url, configured: a.urls.map((u) => u.replace(/\/+$/, "")).includes(s.url), lastHour: row ? row.lastHour : null, last24h: row ? row.last24h : null, lastAt: row ? row.lastAt : null };
            });
            const seen = {};
            if (a.key === "stashr") for (const s of servers) for (const [v, n] of Object.entries((s.stats && s.stats.stashrVersions) || {})) seen[v] = (seen[v] || 0) + n;
            const stashrSeen = Object.entries(seen).sort((x, y) => semverCmp(y[0], x[0])).map(([version, requests]) => ({ version, requests }));
            apps.push({
                key: a.key, label: a.label, kind: a.kind, note: a.note || "",
                builtInUrls: a.urls, latest,
                devicesByVersion: byVersion, deviceCount: mine.length, devices: deviceList,
                versionsSeenOnServers: stashrSeen,
                registryVisitors7d: visitors[a.key] ? visitors[a.key].size : 0,
                perServer,
                sharedKind: a.kind === "native" ? "Hub, TV, Cast and Location share one traffic count (they look the same to the server)." : ""
            });
        }
        return res.json({ generatedAt: new Date().toISOString(), servers, apps });
    } catch (e) { return res.status(500).json({ error: "Could not build the server overview." }); }
});

/* ── Leader server ────────────────────────────────────────────────────────────────────────────────────────────
 * One server is the leader; the others answer the apps with 503 and the apps move on to the leader (utils/leader.js). */
const knownUrls = async () => {
    let registryUrls = [];
    try { const row = await Registry.findOne({ app: "stashr" }).lean(); registryUrls = (row && row.urls) || []; } catch (e) { /* none */ }
    return catalog.knownServers(registryUrls);
};

router.get("/leader", authenticate, adminOnly, async (req, res) => {
    res.set("Cache-Control", "no-store");
    await leader.refresh();
    return res.json({ ...leader.publicState(), history: leader.history(), role: leader.roleFor(req) });
});

router.put("/leader", authenticate, adminOnly, async (req, res) => {
    try {
        const body = req.body || {};
        const by = (req.rootUser && req.rootUser.email) || "";
        const wantsUrl = Object.prototype.hasOwnProperty.call(body, "url");
        let url;
        if (wantsUrl) {
            url = body.url === null || body.url === "" ? "" : leader.originOf(body.url);
            if (body.url !== null && body.url !== "" && !url) return res.status(400).json({ error: "That is not a server address." });
            if (url) {
                if (!(await knownUrls()).includes(url)) return res.status(400).json({ error: "That server is not in the list of Stashr servers." });
                // Never hand the apps to a server that cannot serve them: it must answer and have its database.
                const health = await timed(url + "/health", {}, 12000);
                const h = health.body || {};
                if (!(health.ok && h.status === "ok" && (!h.database || h.database.connected))) {
                    return res.status(409).json({ error: "That server is not healthy right now (" + (health.error || "HTTP " + health.status) + "), so it cannot become the leader." });
                }
            }
        }
        if (typeof body.failOpen !== "boolean" && !wantsUrl) return res.status(400).json({ error: "Send { url } and/or { failOpen }." });
        const before = leader.publicState().leader || "";
        const state = await leader.setLeader({ url: wantsUrl ? url : leader.publicState().leader || "", failOpen: typeof body.failOpen === "boolean" ? body.failOpen : undefined, by });
        // Telegram must call the new leader, not whichever server started last.
        let bots = 0;
        if (wantsUrl && (state.leader || "") !== before && state.leader) bots = await telegramBot.repointWebhooks();
        return res.json({ ...state, history: leader.history(), botsMoved: bots });
    } catch (e) { return res.status(500).json({ error: "Could not save the leader." }); }
});

/* ── Pooled training data ─────────────────────────────────────────────────────────────────────────────────────
 * Movement and home-device history, to train a detailed model after a week or a month. ONLY accounts that switched on "Help improve Stashr" are included (off by
 * default), and it is de-identified (utils/trainingExport.js). Each account can always export its own data (router/homeTraining.js). */
router.get("/training-stats", authenticate, adminOnly, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const owners = await trainingExport.optedIn();
        const total = { samples: 0, lan: 0, train: 0, events: 0, places: 0 };
        let from = null;
        for (const o of owners) { const s = await trainingExport.stats(o); for (const k of Object.keys(total)) total[k] += (s[k] && s[k].rows) || 0; const f = [s.samples.from, s.train.from, s.lan.from].filter(Boolean); if (f.length) from = Math.min(from === null ? Infinity : from, ...f); }
        return res.json({ accountsSharing: owners.length, rows: total, from });
    } catch (e) { return res.status(500).json({ error: "Could not read the training data." }); }
});

router.get("/training-export", authenticate, adminOnly, async (req, res) => {
    try {
        const t = (v) => { if (v === undefined || v === "") return undefined; const n = Number(v); const x = Number.isFinite(n) ? n : Date.parse(String(v)); return Number.isFinite(x) ? x : undefined; };
        const types = req.query.types ? String(req.query.types).split(",").map((x) => x.trim()).filter((x) => trainingExport.TYPES.includes(x)) : undefined;
        const owners = await trainingExport.optedIn();
        res.set({ "Cache-Control": "no-store", "Content-Type": "application/x-ndjson; charset=utf-8", "Content-Disposition": `attachment; filename="stashr-training-${new Date().toISOString().slice(0, 10)}.ndjson"` });
        await trainingExport.stream(res, owners, { since: t(req.query.since), until: t(req.query.until), types, anon: true, label: "pooled, accounts that opted in, de-identified" });
        return res.end();
    } catch (e) { if (!res.headersSent) return res.status(500).json({ error: "Could not export the training data." }); return res.end(); }
});

function readOsRelease() {
    try {
        const raw = fs.readFileSync("/etc/os-release", "utf8");
        const get = (key) => {
            const line = raw.split(/\r?\n/).find((x) => x.startsWith(key + "="));
            return line ? line.slice(key.length + 1).replace(/^["']|["']$/g, "") : "";
        };
        return { name: get("PRETTY_NAME") || get("NAME") || os.platform(), version: get("VERSION_ID") || "" };
    } catch (e) { return { name: os.platform(), version: "" }; }
}
function vmMachine(system) {
    const release = readOsRelease();
    let uptimeSeconds = null;
    try { uptimeSeconds = Number(fs.readFileSync("/proc/uptime", "utf8").trim().split(/\s+/)[0]); } catch (e) { /* unsupported host */ }
    const isRender = Boolean(process.env.RENDER);
    return {
        ...system.machine,
        hostname: os.hostname(),
        osName: release.name,
        osVersion: release.version,
        kernel: os.release(),
        uptimeSeconds: Number.isFinite(uptimeSeconds) ? Math.round(uptimeSeconds) : null,
        provider: isRender ? "Render host" : "Oracle Cloud",
        instanceShape: process.env.OCI_SHAPE || (isRender ? "" : "VM.Standard.A1.Flex"),
        region: process.env.OCI_REGION || (isRender ? "" : "ap-mumbai-1"),
        publicIp: process.env.SERVER_PUBLIC_IP || ""
    };
}

/* ── Single VM inventory ─────────────────────────────────────────────────────────────────────────────────────
 * One local machine only. CPU/RAM/disk/network are sampled at VM level; service counters are supporting detail,
 * never added to those machine-wide readings (which would double-count shared resources). */
router.get("/model-training", authenticate, adminOnly, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const owner = req.rootUser._id;
        const [places, jarvis] = await Promise.all([require("../utils/placeLearn").trainingStatus(owner), require("../utils/jarvisTraining").status(owner)]);
        let dealRadar = { running: false, step: "idle", lastTickAt: null, lastError: "" };
        try {
            const r = require("../utils/dealml/runner").runtime();
            dealRadar = { running: Boolean(r.training), step: r.training ? "training" : (r.running ? r.step : "idle"), training: r.training || null, lastTickAt: r.lastTickAt ? new Date(r.lastTickAt).toISOString() : null, lastError: r.lastError || "" };
        } catch (e) { dealRadar.lastError = "Deal Radar training worker is unavailable on this server."; }
        return res.json({ generatedAt: new Date().toISOString(), models: { placesByPhone: places, dealRadar,
            jarvis: { running: false, step: "scheduled", steps: jarvis.nightly && jarvis.nightly.steps || 0, lastCheckpoint: jarvis.nightly && jarvis.nightly.live && jarvis.nightly.live.at || null, monthlyDue: Boolean(jarvis.overdue), dueAt: jarvis.dueAt || null }
        } });
    } catch (e) { return res.status(500).json({ error: "Could not read model training status." }); }
});

router.get("/live", authenticate, adminOnly, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const system = liveSpecs.snapshot();
        const services = await vmServices.snapshot();
        return res.json({
            generatedAt: new Date().toISOString(),
            vm: { machine: vmMachine(system), now: system.now, history: system.history },
            services
        });
    } catch (e) {
        return res.status(500).json({ error: "Could not read the VM and its services." });
    }
});

/* ── APK builds (GitHub Actions) ─────────────────────────────────────────────────────────────────────────────
 * Newest run of each app's release workflow, and for a running one how far through its steps it is. GitHub is asked
 * with ETag, so an unchanged answer (HTTP 304) costs nothing against its rate limit; STASHR_UPDATE_GITHUB_TOKEN raises it. */
const REPO = process.env.STASHR_UPDATE_REPOSITORY || "Tanushh18/stashr-Home-Automation";
const WORKFLOWS = {
    "Stashr Android Release (server-managed updates)": "stashr", "Stashr Hub Android Release": "hub", "Stashr TV Android Release": "tv",
    "Stashr Cast Android Release": "cast", "Stashr Location Android Release": "where", "Stashr Launcher Android Release": "launcher", "CI": "ci"
};
const etagCache = new Map();
async function ghCached(path, ttlMs) {
    const hit = etagCache.get(path);
    if (hit && Date.now() - hit.at < ttlMs) return hit.body;
    const headers = { Accept: "application/vnd.github+json", "User-Agent": "Stashr-Server-Manager", ...(hit && hit.etag ? { "If-None-Match": hit.etag } : {}), ...(process.env.STASHR_UPDATE_GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.STASHR_UPDATE_GITHUB_TOKEN}` } : {}) };
    const r = await fetch("https://api.github.com" + path, { headers, signal: AbortSignal.timeout(12000) });
    if (r.status === 304 && hit) { hit.at = Date.now(); return hit.body; }
    if (!r.ok) { const e = new Error("GitHub answered " + r.status); e.status = r.status; throw e; }
    const body = await r.json();
    etagCache.set(path, { at: Date.now(), etag: r.headers.get("etag"), body });
    return body;
}
const shortMsg = (m) => String(m || "").split("\n")[0].slice(0, 110);

async function buildsSnapshot() {
    const data = await ghCached(`/repos/${REPO}/actions/runs?per_page=60`, 8000);
    const runs = (data.workflow_runs || []).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const out = [];
    for (const [name, key] of Object.entries(WORKFLOWS)) {
        const mine = runs.filter((r) => r.name === name);
        const run = mine[0];
        if (!run) { out.push({ key, workflow: name, status: "none" }); continue; }
        const done = run.status === "completed";
        let step = null;
        if (!done) {
            try {
                const jobs = await ghCached(`/repos/${REPO}/actions/runs/${run.id}/jobs?per_page=20`, 8000);
                const steps = (jobs.jobs || []).flatMap((j) => j.steps || []);
                const finished = steps.filter((s) => s.status === "completed").length;
                const current = steps.find((s) => s.status === "in_progress") || steps.find((s) => s.status === "queued");
                step = { done: finished, total: steps.length, current: current ? current.name : "" };
            } catch (e) { /* progress is a bonus */ }
        }
        const ok = mine.find((r) => r.conclusion === "success");
        out.push({
            key, workflow: name, status: run.status, conclusion: run.conclusion || null, runNumber: run.run_number,
            url: run.html_url, sha: String(run.head_sha || "").slice(0, 7), message: shortMsg(run.head_commit && run.head_commit.message),
            startedAt: run.run_started_at || run.created_at, updatedAt: run.updated_at, step,
            lastSuccess: ok ? { runNumber: ok.run_number, at: ok.updated_at, sha: String(ok.head_sha || "").slice(0, 7) } : null
        });
    }
    return out;
}

router.get("/builds", authenticate, adminOnly, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        return res.json({ generatedAt: new Date().toISOString(), repo: REPO, builds: await buildsSnapshot() });
    } catch (e) {
        return res.status(502).json({ error: e && e.status === 403 ? "GitHub is limiting requests right now. Set STASHR_UPDATE_GITHUB_TOKEN on the server." : "Could not read the builds from GitHub." });
    }
});

module.exports = router;
module.exports._sign = sign;
module.exports._peerOk = peerOk;
module.exports.probeServer = probeServer;

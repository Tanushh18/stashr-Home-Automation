/**
 * Jarvis's live checks: answers made from what is true THIS second, never from a saved copy, and already in finished spoken
 * sentences (no second model round, so they are instant to speak and never ramble).
 *
 *   servers(owner)          every Stashr server's /health now (with its CPU and memory) and every website/server Stashr knows
 *   ping(owner, target)     one site or server by name or address: status code and time
 *   where(ctx, deps, who)   asks the phones for a fresh fix, waits a few seconds for it, then says the area (e.g. "Sector 9")
 *   together(...)           whether two phones are at the same spot right now
 *   automations(owner)      the place automations (arrive / leave messages), schedules, scenes and place reminders
 *   briefing(owner, ...)    the overall view: deadlines, bills, money, servers, phones, jobs, in a few sentences
 */
const HomeDevice = require("../models/homeDevice");

const rupees = (n) => `${Math.round(Number(n) || 0).toLocaleString("en-IN")} rupees`;
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const listSay = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const nice = (name) => String(name || "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
const hostOf = (u) => { try { return new URL(u).host; } catch (e) { return String(u); } };

/** GET a URL now. -> { ok, status, ms, error } (never throws). */
async function hit(url, { ms = 6000, fetchImpl = fetch } = {}) {
    const t0 = Date.now();
    try {
        const r = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(ms), headers: { "User-Agent": "Stashr-Jarvis-Check/1.0", "Cache-Control": "no-cache" } });
        try { await r.arrayBuffer(); } catch (e) { /* body not needed */ }
        return { ok: r.status < 500, status: r.status, ms: Date.now() - t0, suspended: /suspend/i.test(r.headers.get("x-render-routing") || "") };
    } catch (e) { return { ok: false, status: 0, ms: Date.now() - t0, error: e && e.name === "TimeoutError" ? "no answer in 6 seconds" : "unreachable" }; }
}

/**
 * Every site and server address Stashr knows for this owner: hosted services that are not suspended, and projects' live URLs
 * (not those of suspended services). The LIST is kept 10 minutes (reading it asks Render, ~10 s); every check is live.
 */
const siteCache = new Map();
async function sitesOf(owner) {
    const hitc = siteCache.get(String(owner));
    if (hitc && Date.now() - hitc.at < 10 * 60 * 1000) return hitc.list;
    // An older list answers at once and a new one is read in the background, so only the very first question waits.
    if (hitc) { if (!hitc.busy) { hitc.busy = true; readSites(owner).then((list) => siteCache.set(String(owner), { list, at: Date.now() })).catch(() => { hitc.busy = false; }); } return hitc.list; }
    const list = await readSites(owner);
    siteCache.set(String(owner), { list, at: Date.now() });
    return list;
}
async function readSites(owner) {
    const User = require("../models/schema");
    const user = await User.findById(owner).select("dataKey renderAccounts renderMetricHistory renderIncidents projects");
    if (!user) return [];
    const snap = await require("./telegramBot").snapshot(user).catch(() => ({ services: [], projects: [] }));
    const out = new Map(), asleep = new Set((snap.services || []).filter((s) => s.suspended && s.url).map((s) => hostOf(s.url)));
    for (const s of snap.services || []) if (s.url && !s.suspended && /^https:/.test(s.url)) out.set(hostOf(s.url), { name: nice(s.name), url: s.url });
    for (const p of snap.projects || []) {
        if (/archiv/i.test(String(p.status || ""))) continue;
        for (const u of [p.customDomain && `https://${String(p.customDomain).replace(/^https?:\/\//, "")}`, p.liveUrl]) {
            if (!u || !/^https?:\/\/[^ ]+\.[a-z]{2,}/i.test(u)) continue;
            const h = hostOf(u);
            if (!out.has(h) && !asleep.has(h)) out.set(h, { name: nice(p.name), url: u.replace(/^http:/, "https:") });
        }
    }
    return [...out.values()];
}

/** Stashr's own servers (the same list as the Server Manager) checked now, with load. */
async function stashrServers() {
    const Registry = require("../models/registry");
    const row = await Registry.findOne({ app: "stashr" }).lean().catch(() => null);
    const urls = require("./appServerCatalog").knownServers((row && row.urls) || []);
    const probe = require("../router/serverManager").probeServer;
    return Promise.all(urls.map((u) => probe(u).catch(() => ({ url: u, up: false, error: "unreachable" }))));
}

const serverName = (s) => (/sslip\.io|130\.210/.test(s.url) ? "the Oracle server" : nice(hostOf(s.url).split(".")[0]).replace(/ [a-z0-9]{4}$/i, ""));

/** Every server and site checked now, as numbers (the HUD tiles, proactive alerts and the spoken report all use this). */
const lastServers = new Map();
async function serversData(owner, { deps = {} } = {}) {
    const [own, sites] = await Promise.all([(deps.stashrServers || stashrServers)(), (deps.sitesOf || sitesOf)(owner)]);
    const checks = await Promise.all(sites.map(async (s) => ({ ...s, ...(await (deps.hit || hit)(s.url)) })));
    const live = own.filter((s) => !s.suspended);
    const loads = own.map((s) => ({ s, sys: s.stats && s.stats.system && s.stats.system.now })).filter((x) => x.sys);
    const oracle = loads.find((x) => /sslip\.io|130\.210/.test(x.s.url));
    const data = {
        at: Date.now(),
        own: { up: live.filter((s) => s.up).length, total: live.length, parked: own.length - live.length, down: live.filter((s) => !s.up).map(serverName) },
        oracle: oracle ? { cpu: Math.round(oracle.sys.cpu || 0), mem: Math.round((oracle.sys.mem && oracle.sys.mem.pct) || 0) } : null,
        oracleSpecs: oracle ? {
            server: serverName(oracle.s), status: oracle.s.up ? "UP" : "DOWN",
            cpuPercent: oracle.sys.cpu ?? null,
            memory: oracle.sys.mem || null,
            disk: oracle.sys.disk || null,
            uptimeSeconds: oracle.s.uptimeSeconds ?? null,
            cores: oracle.s.stats && oracle.s.stats.system && oracle.s.stats.system.machine ? oracle.s.stats.system.machine.cores : null,
            cpuModel: oracle.s.stats && oracle.s.stats.system && oracle.s.stats.system.machine ? oracle.s.stats.system.machine.cpuModel : "",
            platform: oracle.s.stats && oracle.s.stats.system && oracle.s.stats.system.machine ? oracle.s.stats.system.machine.platform : "",
            architecture: oracle.s.stats && oracle.s.stats.system && oracle.s.stats.system.machine ? oracle.s.stats.system.machine.arch : "",
            requestsPerMinute: oracle.sys.reqPerMin ?? null
        } : null,
        hot: loads.filter((x) => x !== oracle && ((x.sys.cpu || 0) > 85 || ((x.sys.mem || {}).pct || 0) > 90)).map((x) => serverName(x.s)),
        sites: {
            up: checks.filter((c) => c.ok).length, total: checks.length,
            down: checks.filter((c) => !c.ok).map((c) => ({ name: c.name, why: c.status ? `error ${c.status}` : c.error })),
            slow: checks.filter((c) => c.ok && c.ms > 4000).map((c) => c.name)
        }
    };
    lastServers.set(String(owner), data);
    return data;
}

/** The spoken report from serversData. Pure. */
function sayServers(d) {
    const parts = [`I just checked everything. Stashr servers: ${d.own.up} of ${d.own.total} answered OK${d.own.parked ? ` (${d.own.parked} more are suspended on Render)` : ""}.`];
    if (d.own.down.length) parts.push(`Not answering: ${listSay(d.own.down)}.`);
    if (d.oracle) parts.push(`The Oracle server is at ${d.oracle.cpu} percent CPU and ${d.oracle.mem} percent memory${d.oracle.cpu > 85 || d.oracle.mem > 90 ? ", which is high" : ", comfortable"}.`);
    if (d.hot.length) parts.push(`Under heavy load: ${listSay(d.hot)}.`);
    if (d.sites.total) {
        parts.push(d.sites.down.length ? `Websites: ${d.sites.up} of ${d.sites.total} are up.` : `All ${d.sites.total} websites are up.`);
        if (d.sites.down.length) parts.push(`Down: ${listSay(d.sites.down.slice(0, 5).map((b) => `${b.name} (${b.why})`))}.`);
        if (d.sites.slow.length) parts.push(`Slow but up: ${listSay(d.sites.slow.slice(0, 3))}.`);
    }
    return parts.join(" ");
}

/** One spoken report of every server and site, all checked just now. */
async function servers(owner, opts = {}) { return sayServers(await serversData(owner, opts)); }

/** "ping ggnhome", "check we three api", "ping example.com" -> one live check. */
async function ping(owner, target, { deps = {} } = {}) {
    const t = String(target || "").toLowerCase().replace(/^(ping|check|test)\s+/, "").replace(/\b(the|server|site|website|please|jarvis|on|kar|karo|response)\b/g, " ").replace(/\s+/g, " ").trim();
    if (!t) return "Which server or website should I ping?";
    let url = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/.test(t.replace(/^https?:\/\//, "")) ? (t.startsWith("http") ? t : `https://${t}`) : "";
    let name = url ? hostOf(url) : "";
    if (!url) {
        const all = [...(await (deps.sitesOf || sitesOf)(owner)), ...(await (deps.stashrServers || stashrServers)()).map((s) => ({ name: serverName(s), url: s.url + "/health" }))];
        const key = t.replace(/[^a-z0-9]/g, "");
        const score = (s) => { const n = s.name.toLowerCase().replace(/[^a-z0-9]/g, ""), h = hostOf(s.url).replace(/[^a-z0-9]/g, ""); return n === key ? 3 : n.includes(key) || h.includes(key) ? 2 : key.includes(n) && n.length > 3 ? 1 : 0; };
        const best = all.map((s) => ({ s, v: score(s) })).filter((x) => x.v).sort((a, b) => b.v - a.v)[0];
        if (!best) return `I couldn't find a server or site called ${t}. Say its address, like ggnhome.com.`;
        url = best.s.url; name = best.s.name;
    }
    const r = await (deps.hit || hit)(url);
    if (r.status) return `${name} answered ${r.status}${r.ok ? " OK" : ""} in ${r.ms} milliseconds${r.suspended ? ", but the service is suspended" : ""}.`;
    return `${name} did not answer: ${r.error}.`;
}

/* ───────── phones, right now ───────── */

const R = 6371000, rad = (d) => (d * Math.PI) / 180;
function metres(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
}

/** "Sector 9, Gurugram" for a spot (OpenStreetMap, ~110 m cells cached for a day). */
const areaCache = new Map();
async function areaName(lat, lon, { fetchImpl = fetch } = {}) {
    const key = `${lat.toFixed(3)},${lon.toFixed(3)}`, c = areaCache.get(key);
    if (c && Date.now() - c.at < 86400000) return c.name;
    try {
        const r = await fetchImpl(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&addressdetails=1&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, { headers: { "User-Agent": "Stashr-Home/1.0", "Accept-Language": "en" }, signal: AbortSignal.timeout(4000) });
        const a = ((await r.json()) || {}).address || {};
        const local = a.neighbourhood || a.suburb || a.quarter || a.residential || a.road || "";
        const town = a.city_district || a.city || a.town || a.village || "";
        const name = [local, town].filter(Boolean).filter((x, i, xs) => xs.indexOf(x) === i).join(", ");
        if (areaCache.size > 2000) areaCache.clear();
        areaCache.set(key, { name, at: Date.now() });
        return name;
    } catch (e) { return ""; }
}

const fixOf = (p) => { const l = (p.status || {}).location; return l && Number.isFinite(l.lat) ? l : null; };

/**
 * Asks the phones for a fresh location and waits (up to `waitMs`) for them to answer, then says where each one is now.
 * `phones`: the HomeDevice rows to ask; `deps.push(phone, data)` sends the wake-up (utils/jarvis.js realDeps).
 */
async function where(owner, phones, deps, { waitMs = 6000, now = Date.now(), aliasOf = (p) => p.person || p.name } = {}) {
    if (!phones.length) return "No family phone is ticked for Jarvis yet.";
    const asked = await Promise.all(phones.map((p) => deps.push(p, { type: "now" }).catch(() => false)));
    const ids = phones.map((p) => p._id);
    let rows = phones;
    const fresh = (p) => { const f = fixOf(p); return f && f.at >= now - 2000; };
    for (let t = 0; t < waitMs && asked.some(Boolean); t += 1000) {
        rows = await HomeDevice.find({ _id: { $in: ids } }).lean();
        if (rows.every((p, i) => fresh(p) || !asked[phones.findIndex((x) => String(x._id) === String(p._id))])) break;
        await new Promise((r) => setTimeout(r, 1000));
    }
    const settings = await require("./homeAutomation").settingsOf(owner);
    const learned = await require("../models/learnedPlace").findOne({ owner }).select("places").lean().catch(() => null);
    const places = [...((settings.places || []).map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, r: p.radius || 80 }))), ...(((learned && learned.places) || []).map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, r: p.radiusM || 80 })))];
    const home = settings.homeSpot && Number.isFinite(settings.homeSpot.lat) ? settings.homeSpot : null;
    const lines = await Promise.all(rows.map(async (p) => {
        const who = aliasOf(p), f = fixOf(p), st = p.status || {};
        if (p.syncPaused) return `${who}'s phone has location switched off.`;
        if (!f) return `${who}'s phone has not shared a location yet.`;
        const age = Math.max(0, Math.round((Date.now() - f.at) / 1000));
        const atHome = home && metres(home, f) <= Math.max(120, (home.radius || 0));
        const known = places.find((x) => metres(x, f) <= Math.max(60, x.r || 80));
        const area = atHome ? "at home" : known ? `at ${known.name}` : `in ${(await areaName(f.lat, f.lon)) || "an unnamed area"}`;
        const moving = f.act === "drive" || (f.speed || 0) > 4 ? ", driving" : f.act === "walk" ? ", walking" : "";
        const km = !atHome && home ? `, ${(metres(home, f) / 1000).toFixed(1)} kilometres from home` : "";
        const bat = Number.isFinite(Number(st.battery)) ? `, battery ${Math.round(st.battery)} percent` : "";
        const when = fresh(p) ? "just now" : age < 120 ? `${age} seconds ago` : `${Math.round(age / 60)} minutes ago (the phone didn't answer just now)`;
        return `${who} is ${area}${moving}${km}${bat}. Located ${when}.`;
    }));
    return lines.join(" ");
}

/** Are two phones at the same spot right now? Uses where() first so both fixes are fresh. */
async function together(owner, a, b, deps, opts = {}) {
    const said = await where(owner, [a, b], deps, opts);
    const [x, y] = await HomeDevice.find({ _id: { $in: [a._id, b._id] } }).lean();
    const fx = x && fixOf(x), fy = y && fixOf(y);
    if (!fx || !fy) return said;
    const d = metres(fx, fy);
    const name = opts.aliasOf || ((p) => p.person || p.name);
    const verdict = d <= 150 ? `${name(a)} and ${name(b)} are together, about ${Math.round(d)} metres apart.` : `${name(a)} and ${name(b)} are not together: they are ${d >= 1000 ? `${(d / 1000).toFixed(1)} kilometres` : `${Math.round(d)} metres`} apart.`;
    return `${verdict} ${said}`;
}

/* ───────── automations and the overall view ───────── */

const ampm = (hhmm) => { const [h, m] = String(hhmm || "").split(":").map(Number); if (!Number.isFinite(h)) return ""; const hh = h % 12 || 12; return `${hh}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`; };

async function automations(owner) {
    const settings = await require("./homeAutomation").settingsOf(owner);
    const phones = await HomeDevice.find({ owner, kind: "phone" }).select("name person").lean();
    const whose = (id) => { const p = phones.find((x) => String(x._id) === String(id)); return p ? `${p.person || p.name}'s phone` : "the phone"; };
    const out = [];
    const places = (settings.places || []).filter((p) => p.enabled !== false);
    for (const p of places) {
        const bits = [];
        const to = p.group ? `the ${String(p.group).replace(/\b\w/g, (c) => c.toUpperCase())} group gets` : "you get";
        if (p.arriveText) bits.push(`when ${whose(p.phone)} reaches ${p.name}${p.arriveFrom ? ` between ${ampm(p.arriveFrom)} and ${ampm(p.arriveTo)}` : ""}, ${to} the message: ${p.arriveText}`);
        if (p.leaveText) bits.push(`when it leaves${p.leaveFrom ? ` between ${ampm(p.leaveFrom)} and ${ampm(p.leaveTo)}` : ""}, the message: ${p.leaveText}`);
        if (bits.length) out.push(`${p.name}: ${bits.join(". And ")}.${p.state ? ` Right now the phone is ${p.state === "in" ? "there" : "not there"}.` : ""}`);
    }
    for (const s of settings.schedules || []) if (s && s.enabled !== false) out.push(`Schedule "${s.name || s.action || "unnamed"}" at ${ampm(s.at || s.time)}.`);
    if ((settings.scenes || []).length) out.push(`Scenes: ${listSay(settings.scenes.map((s) => s.name))}.`);
    const PlaceReminder = require("../models/placeReminder");
    const prs = await PlaceReminder.find({ owner, status: { $nin: ["done", "cancelled"] } }).limit(5).lean().catch(() => []);
    for (const r of prs) out.push(`Place reminder: when ${r.person || "someone"} ${r.event === "leave" ? "leaves" : "reaches"} ${r.place}, "${String(r.text || "").slice(0, 60)}".`);
    if (!out.length) return "There are no home automations set up yet. You can add place automations in Smart home, under Places.";
    return `You have ${plural(out.length, "automation")}. ${out.join(" ")}`;
}

/** The overall view, newest and most urgent first. `read(area)` is jarvisData.read. */
async function briefing(owner, { read = (a) => require("./jarvisData").read(owner, a), phonesLine = async () => "", now = Date.now() } = {}) {
    const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "numeric", hour12: false }).format(new Date(now)));
    const hello = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
    const time = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(now)).replace(/\s?(am|pm)/i, (m) => " " + m.trim().toUpperCase());
    const [bills, money, reminders, jobs, srv, phones] = await Promise.all([
        read("bills").then((r) => r.text).catch(() => ""), read("money").then((r) => r.text).catch(() => ""),
        read("reminders").then((r) => r.text).catch(() => ""), read("linkedin").then((r) => r.text).catch(() => ""),
        servers(owner).catch(() => ""), phonesLine().catch(() => "")
    ]);
    const short = (s, n = 2) => String(s || "").split(/(?<=[.!?])\s+/).slice(0, n).join(" ");
    return [`${hello}. It's ${time}.`, short(bills, 2), short(money, 2), short(reminders, 1), short(srv, 3), short(phones, 3), short(jobs, 1)].filter(Boolean).join(" ");
}

module.exports = { lastServers, serversData, sayServers, hit, sitesOf, stashrServers, servers, ping, where, together, automations, briefing, metres, areaName, ampm };

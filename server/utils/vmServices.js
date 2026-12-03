/*
 * Read-only inventory of the applications and infrastructure services that belong to this VM.
 * Uses fixed systemctl arguments (never a shell) and only exposes an allowlisted service set.
 */
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const PROPERTIES = [
    "Id", "Description", "LoadState", "ActiveState", "SubState", "MainPID",
    "MemoryCurrent", "CPUUsageNSec", "NRestarts", "ActiveEnterTimestamp",
    "UnitFileState", "FragmentPath", "TasksCurrent"
];
const EXPECTED = ["stashr.service", "deal-radar.service", "caddy.service"];
const MATCH = /^(?:stashr(?:[-_.@].*)?|deal[-_]?radar(?:[-_.@].*)?|caddy|nginx|docker|containerd|mongod|mongodb|redis(?:-server)?|ollama|qwen)(?:@[^.]*)?\.service$/i;
const LABELS = {
    "stashr.service": { label: "Stashr API", kind: "Application", bind: "0.0.0.0:8000", publicUrl: "https://api.130-210-11-74.sslip.io" },
    "deal-radar.service": { label: "Deal Radar", kind: "Application", bind: "127.0.0.1:8100" },
    "caddy.service": { label: "Caddy reverse proxy", kind: "Gateway", bind: "80 / 443" },
    "nginx.service": { label: "Nginx reverse proxy", kind: "Gateway" },
    "docker.service": { label: "Docker engine", kind: "Infrastructure" },
    "containerd.service": { label: "containerd", kind: "Infrastructure" },
    "mongod.service": { label: "MongoDB", kind: "Database" },
    "mongodb.service": { label: "MongoDB", kind: "Database" },
    "redis-server.service": { label: "Redis", kind: "Database" },
    "redis.service": { label: "Redis", kind: "Database" },
    "ollama.service": { label: "Ollama", kind: "AI runtime" }
};
const round = (n, places = 1) => Number.isFinite(n) ? Math.round(n * (10 ** places)) / (10 ** places) : null;

function parseUnitList(output) {
    return String(output || "").split(/\r?\n/).map((line) => {
        const m = /^\s*(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
        return m ? { unit: m[1], load: m[2], active: m[3], sub: m[4], description: m[5] } : null;
    }).filter(Boolean);
}

function parseProperties(output) {
    const result = {};
    for (const line of String(output || "").split(/\r?\n/)) {
        const at = line.indexOf("=");
        if (at > 0) result[line.slice(0, at)] = line.slice(at + 1);
    }
    return result;
}

function trackedUnit(unit) {
    return MATCH.test(String(unit || ""));
}

function safeInteger(value) {
    if (value === undefined || value === null || value === "") return null;
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

async function systemctl(args) {
    const result = await execFileAsync("systemctl", args, {
        timeout: 5000,
        maxBuffer: 1024 * 1024,
        windowsHide: true
    });
    return result.stdout || "";
}

async function serviceDetails(unit, listRow) {
    let p = {};
    try {
        const output = await systemctl(["show", "--no-page", "--property=" + PROPERTIES.join(","), unit]);
        p = parseProperties(output);
    } catch (error) {
        return null;
    }
    const loadState = p.LoadState || (listRow && listRow.load) || "not-found";
    if (loadState === "not-found" && !EXPECTED.includes(unit)) return null;

    const meta = LABELS[unit] || {};
    const memoryBytes = safeInteger(p.MemoryCurrent);
    const cpuNs = safeInteger(p.CPUUsageNSec);
    const activeState = p.ActiveState || (listRow && listRow.active) || "inactive";
    const subState = p.SubState || (listRow && listRow.sub) || "dead";
    const since = p.ActiveEnterTimestamp && p.ActiveEnterTimestamp !== "n/a" ? p.ActiveEnterTimestamp : null;
    const pid = safeInteger(p.MainPID) || 0;

    return {
        unit,
        label: meta.label || p.Description || (listRow && listRow.description) || unit.replace(/\.service$/, ""),
        kind: meta.kind || "Application service",
        loadState,
        activeState,
        subState,
        active: activeState === "active",
        failed: activeState === "failed",
        pid: pid || null,
        memoryBytes,
        memoryMb: memoryBytes === null ? null : round(memoryBytes / 1048576, 1),
        cpuSeconds: cpuNs === null ? null : round(cpuNs / 1e9, 1),
        restarts: safeInteger(p.NRestarts),
        tasks: safeInteger(p.TasksCurrent),
        since,
        unitFileState: p.UnitFileState || null,
        bind: meta.bind || "",
        publicUrl: unit === "deal-radar.service" ? (process.env.DEAL_RADAR_PUBLIC_URL || "") : (meta.publicUrl || ""),
        installed: loadState !== "not-found"
    };
}

let cached = null;
let cachedAt = 0;
let inFlight = null;
const CACHE_MS = 3000;

async function snapshot({ force = false } = {}) {
    if (!force && cached && Date.now() - cachedAt < CACHE_MS) return cached;
    if (!force && inFlight) return inFlight;

    inFlight = (async () => {
        let listed;
        try {
            listed = parseUnitList(await systemctl(["list-units", "--type=service", "--all", "--no-legend", "--no-pager"]));
        } catch (error) {
            const unavailable = {
                available: false,
                error: "systemd service inventory is unavailable on this host.",
                generatedAt: new Date().toISOString(),
                services: [],
                summary: { total: 0, active: 0, inactive: 0, failed: 0, notInstalled: 0, memoryMb: null, cpuSeconds: null }
            };
            cached = unavailable;
            cachedAt = Date.now();
            return unavailable;
        }

        const units = new Set(EXPECTED);
        for (const item of listed) if (trackedUnit(item.unit)) units.add(item.unit);
        const configured = String(process.env.SERVER_MANAGER_SERVICE_UNITS || "")
            .split(",").map((x) => x.trim()).filter((x) => /^[A-Za-z0-9_.@-]+\.service$/.test(x));
        for (const unit of configured) units.add(unit);

        const rows = (await Promise.all([...units].slice(0, 30).map((unit) => serviceDetails(unit, listed.find((x) => x.unit === unit)))))
            .filter(Boolean)
            .sort((a, b) => {
                const rank = (x) => x.unit === "stashr.service" ? 0 : x.unit === "deal-radar.service" ? 1 : x.unit === "caddy.service" ? 2 : 3;
                return rank(a) - rank(b) || a.label.localeCompare(b.label);
            });
        const sum = (key) => {
            const values = rows.map((x) => x[key]).filter((x) => Number.isFinite(x));
            return values.length ? round(values.reduce((a, b) => a + b, 0), 1) : null;
        };
        const result = {
            available: true,
            error: "",
            generatedAt: new Date().toISOString(),
            services: rows,
            summary: {
                total: rows.length,
                active: rows.filter((x) => x.active).length,
                inactive: rows.filter((x) => !x.active && !x.failed && x.installed).length,
                failed: rows.filter((x) => x.failed).length,
                notInstalled: rows.filter((x) => !x.installed).length,
                memoryMb: sum("memoryMb"),
                cpuSeconds: sum("cpuSeconds")
            }
        };
        cached = result;
        cachedAt = Date.now();
        return result;
    })().finally(() => { inFlight = null; });
    return inFlight;
}

module.exports = { snapshot, parseUnitList, parseProperties, trackedUnit };

/*
 * Which kind of app is calling this server, and how often. Counted in memory since the server started (a restart
 * resets it; the page says so). Nothing personal is kept: no address, no user, no path, only a count per app kind.
 *
 *   stashr     the Stashr Android app (sends X-Client: mobile, and X-App-Version)
 *   web        the website (sends X-Client-Id)
 *   extension  the browser extension (chrome-extension:// origin)
 *   native     Hub, TV, Cast, Location (plain okhttp: they cannot be told apart yet)
 *   monitor    health pings and the monitoring tick
 *   other      anything else (curl, a browser typing the address, ...)
 */
const HOUR_MS = 60 * 60 * 1000;
const KINDS = ["stashr", "web", "extension", "native", "monitor", "other"];

const header = (req, name) => String((req.headers && req.headers[name]) || "");

/** Which app a request came from. Pure. */
function classify(req) {
    const path = String(req.path || req.url || "").split("?")[0];
    const origin = header(req, "origin");
    const agent = header(req, "user-agent");
    if (/^\/(health|render\/ops\/tick)\b/.test(path) || /uptimerobot|cron-job|pingdom|render\/|healthcheck|better ?stack/i.test(agent)) return "monitor";
    if (/^chrome-extension:/i.test(origin)) return "extension";
    if (header(req, "x-client").toLowerCase() === "mobile") return "stashr";
    if (header(req, "x-client-id") || /^https?:/i.test(origin)) return "web";
    if (/okhttp|dalvik/i.test(agent)) return "native";
    return "other";
}

const cleanVersion = (v) => (/^[0-9][0-9A-Za-z.\-+]{0,23}$/.test(String(v || "")) ? String(v) : "");

function create(now = () => Date.now()) {
    const startedAt = now();
    const state = { total: 0, byKind: {}, versions: {}, hours: {} };
    for (const k of KINDS) state.byKind[k] = { total: 0, errors: 0, last: 0 };

    const prune = (t) => {
        const cutoff = Math.floor(t / HOUR_MS) - 24;
        for (const h of Object.keys(state.hours)) if (Number(h) < cutoff) delete state.hours[h];
    };

    const record = (kind, status, version) => {
        const t = now();
        const row = state.byKind[kind] || state.byKind.other;
        row.total++; row.last = t; if (status >= 500) row.errors++;
        state.total++;
        const h = Math.floor(t / HOUR_MS);
        state.hours[h] = state.hours[h] || {};
        state.hours[h][kind] = (state.hours[h][kind] || 0) + 1;
        if (version && kind === "stashr") state.versions[version] = (state.versions[version] || 0) + 1;
        if (Object.keys(state.hours).length > 26) prune(t);
    };

    const middleware = (req, res, next) => {
        const kind = classify(req);
        const version = cleanVersion(header(req, "x-app-version"));
        res.on("finish", () => record(kind, res.statusCode, version));
        next();
    };

    const snapshot = () => {
        const t = now();
        prune(t);
        const lastHour = Math.floor(t / HOUR_MS);
        const last24 = {}, last1 = {};
        for (const k of KINDS) { last24[k] = 0; last1[k] = 0; }
        for (const [h, kinds] of Object.entries(state.hours)) for (const [k, n] of Object.entries(kinds)) {
            last24[k] = (last24[k] || 0) + n;
            if (Number(h) === lastHour) last1[k] = (last1[k] || 0) + n;
        }
        return {
            startedAt: new Date(startedAt).toISOString(),
            total: state.total,
            apps: Object.fromEntries(KINDS.map((k) => [k, { total: state.byKind[k].total, errors: state.byKind[k].errors, lastHour: last1[k], last24h: last24[k], lastAt: state.byKind[k].last ? new Date(state.byKind[k].last).toISOString() : null }])),
            stashrVersions: { ...state.versions }
        };
    };

    return { middleware, snapshot, record };
}

const shared = create();
module.exports = { classify, create, KINDS, middleware: shared.middleware, snapshot: shared.snapshot };

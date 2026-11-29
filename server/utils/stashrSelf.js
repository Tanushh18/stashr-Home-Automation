/**
 * Jarvis calls Stashr's own API as the owner, so every action it takes goes through exactly the same checks, limits and
 * code as the website (utils/jarvisActions.js). The request goes to this process on 127.0.0.1 with a random secret made
 * when the process starts; the secret never leaves memory (not logged, not stored, not sent anywhere else), and
 * middlewares/authenticate.js accepts it only from the loopback address.
 *
 *   call(owner, "PUT", "/wa/settings", { enabled: true }) -> { status, json }
 */
const crypto = require("crypto");

const SECRET = crypto.randomBytes(32).toString("hex");
const HEADER = "x-stashr-self";
const OWNER = "x-stashr-owner";
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const same = (a, b) => {
    const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** The owner id a request acts for, or null when it is not a genuine in-process call. */
function ownerOf(req) {
    const h = req.headers || {};
    if (!h[HEADER]) return null;
    const addr = req.socket && req.socket.remoteAddress;
    if (!LOOPBACK.has(addr)) return null;                                     // the proxy's own address never counts as loopback here
    if (h["x-forwarded-for"] || h["x-real-ip"]) return null;                  // anything that came through a proxy is outside
    if (!same(h[HEADER], SECRET)) return null;
    const owner = String(h[OWNER] || "");
    return /^[a-f0-9]{24}$/.test(owner) ? owner : null;
}

async function call(owner, method, path, body, { timeoutMs = 20000, fetchImpl = fetch } = {}) {
    const port = process.env.PORT || 8000;
    const r = await fetchImpl(`http://127.0.0.1:${port}${path}`, {
        method, signal: AbortSignal.timeout(timeoutMs),
        headers: { "Content-Type": "application/json", [HEADER]: SECRET, [OWNER]: String(owner) },
        ...(body !== undefined && method !== "GET" ? { body: JSON.stringify(body) } : {})
    });
    const json = await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok, json };
}

module.exports = { call, ownerOf, HEADER };

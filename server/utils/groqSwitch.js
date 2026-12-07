/**
 * The global Groq switch for Jarvis: AI Infrastructure → Overview → "Enable Groq API" (aiGateway settings `fallback.enabled`).
 * Stashr Chat and the AI API already obey it; Jarvis (talk, research, the screen agent) obeys it through jarvisLLM.groqKeys().
 * Off = Jarvis never calls Groq and answers on the in-house model.
 *
 *   enabled()  synchronous: the last value read (the setting's default, on, until the first read)
 *   refresh()  reads the setting (settings.js caches it 5 s) when the database is connected; never waits long and never throws
 *   set(v)     the value just saved on this server (aiInfra) takes effect at once, before the next read
 */
let known = true;
let readAt = 0;
let inFlight = null;
const MAX_AGE_MS = 5000;
const READ_TIMEOUT_MS = 800;

function enabled() { return known; }

function set(v) { known = v !== false; readAt = Date.now(); }

async function read() {
    const mongoose = require("mongoose");
    // No database (tests, a cold start before it connects): the last known value stays; a query would only wait on the buffer.
    if (mongoose.connection.readyState !== 1) return known;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS); });
    try {
        const s = await Promise.race([require("../aiGateway/lib/settings").getSettings(), late]);
        if (s && s.fallback) set(s.fallback.enabled);
    } catch { /* keep the last known value */ } finally { clearTimeout(timer); }
    return known;
}

async function refresh({ now = Date.now() } = {}) {
    if (now - readAt < MAX_AGE_MS) return known;
    if (!inFlight) inFlight = read().finally(() => { inFlight = null; });
    return inFlight;
}

/** For tests: forget what was read. */
function reset() { known = true; readAt = 0; inFlight = null; }

module.exports = { enabled, refresh, set, reset };

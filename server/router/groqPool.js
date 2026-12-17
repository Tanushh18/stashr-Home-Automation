/**
 * The Groq pool's page API (utils/groqPool.js). Admin only: it decides how the keys and the quota are shared out.
 *
 *   GET /groq-pool   { envKeyCount, keys: [{ id, assign }], services: [{ id, label, keys, limits, today, status }], history, options }
 *   PUT /groq-pool   { assign: { "…ab12": "shared" | "dealradar" | "stashr" | <service> }, limits: { <service>: { enabled, requestsPerDay, tokensPerDay } }, friendPercent: 5-90 }
 *
 * The keys themselves are read from the environment (GROQ_API_KEY, GROQ_API_KEY_2 … _<n>, GROQ_API_KEYS=a,b,c) and never leave
 * the server: only their short ids (…ab12) are shown.
 */
const express = require("express");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const { isAdminEmail } = require("../utils/registryDefaults");
const pool = require("../utils/groqPool");

const router = express.Router();
const adminOnly = [authenticate, (req, res, next) => (isAdminEmail(req.rootUser && req.rootUser.email) ? next() : res.status(403).json({ error: "Not allowed." }))];

const OPTIONS = [
    { value: "shared", label: "Shared (any service)" },
    { value: "dealradar", label: "Deal Radar only" },
    { value: "stashr", label: "Stashr tasks (LinkedIn, Jarvis, Assistant, AI diagnosis)" },
    ...pool.SERVICES.filter((s) => s.id !== "dealradar").map((s) => ({ value: s.id, label: `${s.label} only` }))
];

router.get("/groq-pool", adminOnly, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        return res.json({ ...pool.snapshot(), history: await pool.history(7), options: OPTIONS });
    } catch (e) {
        return res.status(500).json({ error: "Could not read the Groq pool." });
    }
});

router.put("/groq-pool", adminOnly, rateLimit({ windowMs: 60 * 1000, max: 30, message: "Too many changes." }), async (req, res) => {
    try {
        const b = req.body || {};
        const snap = await pool.update({ assign: b.assign && typeof b.assign === "object" ? b.assign : undefined, limits: b.limits && typeof b.limits === "object" ? b.limits : undefined, friendPercent: b.friendPercent });
        return res.json({ ...snap, history: await pool.history(7), options: OPTIONS });
    } catch (e) {
        return res.status(e.status === 400 ? 400 : 500).json({ error: e.status === 400 ? e.message : "Could not save." });
    }
});

module.exports = router;

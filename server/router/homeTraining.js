/**
 * The training data of one account: what the system keeps about movement and the devices at home, to train a detailed model later (utils/trainingExport.js).
 *
 *   GET  /home/training/stats                 what is kept, how many rows, over what time, and whether sharing is on
 *   GET  /home/training/export                ALL of the account's own data as newline-separated JSON ( ?since=&until=&types=samples,lan,train,events,places )
 *   POST /home/training/labels                a ground-truth label from the owner: "I arrived at the office at 09:56" ({ kind, at, ... })
 *   PUT  /home/training/share                 { enabled }: let an administrator include this account, de-identified, in the pooled export (off by default)
 *
 * The pooled export is GET /api/server-manager/training-export (administrators only; router/serverManager.js).
 */
const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const HomeSettings = require("../models/homeSettings");
const exporter = require("../utils/trainingExport");
const trainLog = require("../utils/homeTrainLog");

const limiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });
const exportLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 6, message: "Too many exports. Try again in a few minutes." });
const LABELS = ["arrive", "leave", "visit", "wrong", "right"];

/** "1699999999999" or an ISO date -> ms, or undefined. */
const timeOf = (v) => { if (v === undefined || v === "") return undefined; const n = Number(v); const t = Number.isFinite(n) ? n : Date.parse(String(v)); return Number.isFinite(t) ? t : undefined; };
const typesOf = (v) => (v ? String(v).split(",").map((x) => x.trim()).filter((x) => exporter.TYPES.includes(x)) : undefined);
const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

router.get("/home/training/stats", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await exporter.stats(req.rootUser._id)); }
    catch (e) { return res.status(500).json({ error: "Could not read what is kept." }); }
});

router.get("/home/training/export", authenticate, exportLimiter, async (req, res) => {
    try {
        res.set({ "Cache-Control": "no-store", "Content-Type": "application/x-ndjson; charset=utf-8", "Content-Disposition": `attachment; filename="stashr-my-data-${new Date().toISOString().slice(0, 10)}.ndjson"` });
        await exporter.stream(res, [req.rootUser._id], { since: timeOf(req.query.since), until: timeOf(req.query.until), types: typesOf(req.query.types), anon: false, label: "own account" });
        return res.end();
    } catch (e) { if (!res.headersSent) return res.status(500).json({ error: "Could not export your data." }); return res.end(); }
});

router.post("/home/training/labels", authenticate, limiter, async (req, res) => {
    try {
        const b = req.body || {};
        const at = timeOf(b.at), until = timeOf(b.until), now = Date.now();
        if (!LABELS.includes(b.kind)) return res.status(400).json({ error: "kind must be one of: " + LABELS.join(", ") + "." });
        if (!Number.isFinite(at) || at > now + 3600 * 1000 || at < now - 365 * 24 * 3600 * 1000) return res.status(400).json({ error: "Say when it happened (within the last year)." });
        if (until !== undefined && (!Number.isFinite(until) || until < at || until - at > 7 * 24 * 3600 * 1000)) return res.status(400).json({ error: "The end must be after the start, within a week." });
        const data = { label: b.kind, at, ...(until !== undefined ? { until } : {}), ...(b.placeId ? { placeId: clean(b.placeId, 24) } : {}), ...(b.name ? { name: clean(b.name, 40) } : {}), ...(b.note ? { note: clean(b.note, 200) } : {}) };
        if (Number.isFinite(Number(b.lat)) && Number.isFinite(Number(b.lon)) && Math.abs(Number(b.lat)) <= 90 && Math.abs(Number(b.lon)) <= 180) { data.lat = Number(b.lat); data.lon = Number(b.lon); }
        const saved = await trainLog.note(req.rootUser._id, null, "label", data, now);
        if (!saved) return res.status(500).json({ error: "Could not save the label." });
        return res.status(201).json({ saved: true });
    } catch (e) { return res.status(500).json({ error: "Could not save the label." }); }
});

router.put("/home/training/share", authenticate, limiter, async (req, res) => {
    try {
        if (typeof (req.body || {}).enabled !== "boolean") return res.status(400).json({ error: "Send { enabled: true | false }." });
        await HomeSettings.updateOne({ owner: req.rootUser._id }, { $set: { "placeLearning.shareForTraining": req.body.enabled } }, { upsert: true });
        return res.json(await exporter.stats(req.rootUser._id));
    } catch (e) { return res.status(500).json({ error: "Could not save." }); }
});

module.exports = router;

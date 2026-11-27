/**
 * The places Stashr learned from the family's phones (utils/placeLearn.js, docs/PLACE_LEARNING_PLAN.md), for the Places card.
 *
 *   GET    /home/models                      how much each model has learned
 *   GET|PUT /home/models/mode                the switch: let the models decide (default off)
 *   PUT    /home/models/prep                 the scene to run before someone arrives
 *   GET|POST|DELETE /home/place-reminders    reminders that wait for a place
 *   GET    /home/models/replay               ?phone=&from=&until=&start=  why the model said what it said, per fix, on the live model (read-only)
 *   GET    /home/models/accuracy             how accurate each model is (ETA error, hits, alert ratings, battery)
 *   GET    /home/learned-places              what was learned, who is where, how good it is
 *   PUT    /home/learned-places/:id          { name }        name or rename a place
 *   DELETE /home/learned-places/:id          forget one place (it is learned again if the phones keep going there)
 *   POST   /home/learned-places/merge        { from, into }  two places that are really one
 *   PUT    /home/learned-places-settings     { enabled, askNames }
 *   POST   /home/learned-places/train        learn again now
 *   DELETE /home/learned-places              delete every kept sample and the learned model
 */
const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const learn = require("../utils/placeLearn");
const overviews = require("../utils/modelsOverview");

const limiter = rateLimit({ windowMs: 60 * 1000, max: 30, message: "Too many changes. Slow down." });
const trainLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 3, message: "Learning again takes a moment. Try in a few minutes." });
const validId = (id) => /^[a-f0-9]{10}$/.test(String(id || ""));
const fail = (res, e, fallback) => res.status(500).json({ error: fallback });

router.get("/home/learned-places", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await learn.overview(req.rootUser._id)); }
    catch (e) { return fail(res, e, "Could not load the places."); }
});

// Every learned place grouped by the phone that goes there, with the usual times (the Places page).
router.get("/home/learned-places/by-phone", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await overviews.placesByPhone(req.rootUser._id)); }
    catch (e) { return fail(res, e, "Could not load the places by phone."); }
});

// How accurate each model is: arrival-time error, place and destination hits, the family's alert ratings, the battery forecast.
router.get("/home/models/accuracy", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await overviews.accuracyReport(req.rootUser._id)); }
    catch (e) { return fail(res, e, "Could not read how accurate the models are."); }
});

// The switch: let the models decide (on) or only record what they would have done (off, the default).
router.get("/home/models/mode", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await overviews.modeStatus(req.rootUser._id)); }
    catch (e) { return fail(res, e, "Could not read the switch."); }
});
router.put("/home/models/mode", authenticate, limiter, async (req, res) => {
    try {
        const on = req.body && req.body.on === true;
        const HomeSettings = require("../models/homeSettings");
        await HomeSettings.updateOne({ owner: req.rootUser._id }, { $set: { "modelDriven.on": on, "modelDriven.since": on ? new Date() : null } }, { upsert: true });
        learn.clearCfg(req.rootUser._id);
        return res.json(await overviews.modeStatus(req.rootUser._id));
    } catch (e) { return fail(res, e, "Could not change the switch."); }
});
// The scene that runs when someone is about N minutes from home (only while the switch is on).
router.put("/home/models/prep", authenticate, limiter, async (req, res) => {
    try {
        const sceneId = String((req.body && req.body.sceneId) || "").slice(0, 60);
        const minutes = Math.min(30, Math.max(2, Math.round(Number(req.body && req.body.minutes) || 10)));
        await require("../models/homeSettings").updateOne({ owner: req.rootUser._id }, { $set: { "arrivalPrep.sceneId": sceneId, "arrivalPrep.minutes": minutes } }, { upsert: true });
        return res.json(await overviews.modeStatus(req.rootUser._id));
    } catch (e) { return fail(res, e, "Could not save the scene."); }
});

// Reminders that wait for a place: "when Mukta reaches Home: buy milk".
router.get("/home/place-reminders", authenticate, async (req, res) => {
    try {
        const rows = await require("../models/placeReminder").find({ owner: req.rootUser._id, status: "active" }).sort({ createdAt: -1 }).limit(100).lean();
        return res.json({ reminders: rows.map((x) => ({ id: String(x._id), person: x.person, place: x.place, event: x.event, text: x.text, createdAt: x.createdAt })) });
    } catch (e) { return fail(res, e, "Could not read the reminders."); }
});
router.post("/home/place-reminders", authenticate, limiter, async (req, res) => {
    try {
        const b = req.body || {};
        const place = String(b.place || "").trim().slice(0, 80), text = String(b.text || "").trim().slice(0, 300);
        if (!place || !text) return res.status(400).json({ error: "Say which place and what to remind." });
        const row = await require("../models/placeReminder").create({ owner: req.rootUser._id, person: String(b.person || "").trim().slice(0, 60), place, event: b.event === "leave" ? "leave" : "arrive", text, createdBy: "web" });
        return res.json({ id: String(row._id) });
    } catch (e) { return fail(res, e, "Could not save the reminder."); }
});
router.delete("/home/place-reminders/:id", authenticate, limiter, async (req, res) => {
    try {
        if (!/^[a-f0-9]{24}$/.test(String(req.params.id))) return res.status(400).json({ error: "Bad id." });
        await require("../models/placeReminder").updateOne({ _id: req.params.id, owner: req.rootUser._id, status: "active" }, { $set: { status: "cancelled" } });
        return res.json({ ok: true });
    } catch (e) { return fail(res, e, "Could not remove the reminder."); }
});

// Why did the model say that? Replays one phone's saved fixes through the LIVE model and returns, per fix, what it thought. Read-only; the fingerprints stay on the server.
const replayLimiter = rateLimit({ windowMs: 60 * 1000, max: 12, message: "Too many replays. Slow down." });
router.get("/home/models/replay", authenticate, replayLimiter, async (req, res) => {
    try {
        const t = (v) => { const n = Number(v); const x = Number.isFinite(n) ? n : Date.parse(String(v || "")); return Number.isFinite(x) ? x : null; };
        const until = t(req.query.until) ?? Date.now(), from = t(req.query.from) ?? until - 3 * 3600 * 1000;
        if (!(until > from) || until - from > 24 * 3600 * 1000) return res.status(400).json({ error: "Ask for a window of at most 24 hours (from and until, as ISO times or milliseconds)." });
        if (!req.query.phone) return res.status(400).json({ error: "Say which phone: its id, or its person name." });
        res.set("Cache-Control", "no-store");
        const out = await require("../utils/modelReplay").replayLive(req.rootUser._id, { phone: String(req.query.phone).slice(0, 80), from, until, start: String(req.query.start || "").slice(0, 80) });
        return res.status(out.error ? 404 : 200).json(out);
    } catch (e) { return fail(res, e, "Could not replay."); }
});

// How much each model has learned.
router.get("/home/models", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await overviews.modelStatus(req.rootUser._id)); }
    catch (e) { return fail(res, e, "Could not read what Stashr has learned."); }
});

router.put("/home/learned-places-settings", authenticate, limiter, async (req, res) => {
    try {
        const b = req.body || {};
        if (typeof b.enabled !== "boolean" && typeof b.askNames !== "boolean") return res.status(400).json({ error: "Send { enabled } and/or { askNames }." });
        await learn.setSettings(req.rootUser._id, b);
        return res.json(await learn.overview(req.rootUser._id));
    } catch (e) { return fail(res, e, "Could not save."); }
});

router.post("/home/learned-places/train", authenticate, trainLimiter, async (req, res) => {
    try {
        const r = await learn.train(req.rootUser._id, { force: true });
        if (!r) return res.status(409).json({ error: "Not enough has been collected yet. It needs a few days of normal movement." });
        return res.json({ ...r, ...(await learn.overview(req.rootUser._id)) });
    } catch (e) { return fail(res, e, "Could not learn the places."); }
});

router.post("/home/learned-places/merge", authenticate, limiter, async (req, res) => {
    try {
        const { from, into } = req.body || {};
        if (!validId(from) || !validId(into) || from === into) return res.status(400).json({ error: "Pick two different places." });
        if (!(await learn.mergePlaces(req.rootUser._id, from, into))) return res.status(404).json({ error: "One of those places is no longer on the list." });
        return res.json(await learn.overview(req.rootUser._id));
    } catch (e) { return fail(res, e, "Could not merge."); }
});

router.put("/home/learned-places/:id", authenticate, limiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(400).json({ error: "Not a place." });
        const name = String((req.body && req.body.name) || "").trim();
        if (!name) return res.status(400).json({ error: "Give the place a name." });
        if (!(await learn.setName(req.rootUser._id, req.params.id, name, "user"))) return res.status(404).json({ error: "That place is no longer on the list." });
        return res.json(await learn.overview(req.rootUser._id));
    } catch (e) { return fail(res, e, "Could not save the name."); }
});

router.delete("/home/learned-places/:id", authenticate, limiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(400).json({ error: "Not a place." });
        if (!(await learn.removePlace(req.rootUser._id, req.params.id))) return res.status(404).json({ error: "That place is no longer on the list." });
        return res.json(await learn.overview(req.rootUser._id));
    } catch (e) { return fail(res, e, "Could not remove it."); }
});

router.delete("/home/learned-places", authenticate, limiter, async (req, res) => {
    try { return res.json({ ...(await learn.wipe(req.rootUser._id)), ...(await learn.overview(req.rootUser._id)) }); }
    catch (e) { return fail(res, e, "Could not delete."); }
});

module.exports = router;

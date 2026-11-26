/**
 * The places Stashr learned from the family's phones (utils/placeLearn.js, docs/PLACE_LEARNING_PLAN.md), for the Places card.
 *
 *   GET    /home/models                      how much each model has learned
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

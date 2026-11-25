/**
 * The daily model (utils/dailyModel.js, utils/dailyModelStore.js).
 *
 *   GET  /home/phones-now        where each phone is and what it is doing, in words
 *   GET  /home/daily-model       the phones now, today so far against the usual, and how good the model's guesses are
 *   POST /home/daily-model/train re-read the finished days now
 */
const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const store = require("../utils/dailyModelStore");

const readLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, message: "Too many requests. Slow down." });
const trainLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 3, message: "Learning again takes a moment. Try in a few minutes." });
const fail = (res, fallback) => res.status(500).json({ error: fallback });

router.get("/home/phones-now", authenticate, readLimiter, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const settings = await require("../utils/homeAutomation").settingsOf(req.rootUser._id);
        return res.json({ phones: await store.phonesNow(req.rootUser._id, { settings, tz: settings.timezone || "Asia/Kolkata" }) });
    } catch (e) { return fail(res, "Could not read the phones."); }
});

router.get("/home/daily-model", authenticate, readLimiter, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await store.overview(req.rootUser._id)); }
    catch (e) { return fail(res, "Could not read the daily model."); }
});

router.post("/home/daily-model/train", authenticate, trainLimiter, async (req, res) => {
    try { return res.json(await store.train(req.rootUser._id)); }
    catch (e) { return fail(res, "Could not learn the days."); }
});

module.exports = router;

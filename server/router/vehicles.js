/**
 * My vehicles: each vehicle and its papers (insurance, PUC, RC, fitness, permit, road tax, next service, licence...) with expiry dates.
 *
 *   GET    /vehicles                       every vehicle with its papers, and `attention`: papers expired or expiring within 30 days
 *   POST   /vehicles                       { name, kind?, fuel?, year?, regNo?, makeModel?, chassis?, engine?, notes? }
 *   PATCH  /vehicles/:id                   any of those
 *   DELETE /vehicles/:id
 *   POST   /vehicles/:id/docs              { type, label?, issuedOn?, expiresOn?, number?, provider?, notes? }
 *   PATCH  /vehicles/:id/docs/:docId       any of those (a new expiry date restarts its reminders)
 *   DELETE /vehicles/:id/docs/:docId
 * Registration, chassis, engine and policy numbers are sealed with the account's data key and never logged.
 * A Telegram note goes out from 09:00 India time at 30, 15, 7, 3, 1 and 0 days before a paper runs out, and once when it has.
 */
const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const Vehicle = require("../models/vehicle");
const vh = require("../utils/vehicles");
const { ist } = require("../utils/bills");

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });
const validId = (id) => /^[a-f0-9]{24}$/.test(String(id || ""));
const MAX_VEHICLES = 30, MAX_DOCS = 40;
const fail = (res, e, fallback) => { if (!Number.isInteger(e.status)) console.log("[vehicles] request failed:", e && e.message); return res.status(Number.isInteger(e.status) ? e.status : 500).json({ error: Number.isInteger(e.status) ? e.message : fallback }); };
const nowOf = (req) => (typeof req.app.get("vehiclesNow") === "function" ? req.app.get("vehiclesNow")() : Date.now());   // tests set the clock
const notFound = (what = "Vehicle") => Object.assign(new Error(`${what} not found.`), { status: 404 });

async function mine(req) {
    if (!validId(req.params.id)) throw notFound();
    const doc = await Vehicle.findOne({ _id: req.params.id, owner: req.rootUser._id });
    if (!doc) throw notFound();
    return doc;
}
function paperOf(v, req) {
    const d = validId(req.params.docId) && v.docs.id(req.params.docId);
    if (!d) throw notFound("Paper");
    return d;
}
async function one(req, v) { return vh.publicVehicle(v, await req.rootUser.getDataKey(), ist(nowOf(req))); }

router.get("/vehicles", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const key = await req.rootUser.getDataKey(), today = ist(nowOf(req));
        const docs = await Vehicle.find({ owner: req.rootUser._id }).sort({ createdAt: 1 }).lean();
        const vehicles = docs.map((v) => vh.publicVehicle(v, key, today));
        const attention = vehicles.flatMap((v) => v.docs.filter((d) => ["expired", "today", "soon"].includes(d.state)).map((d) => ({ vehicleId: v.id, vehicle: v.name, ...d })))
            .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
        return res.json({ vehicles, attention, today, docTypes: vh.DOC_TYPES, soonDays: vh.SOON_DAYS });
    } catch (e) { return fail(res, e, "Could not load your vehicles."); }
});

// The WhatsApp group for vehicle reminders. Until it is set here, the group of the bill reminders is used.
router.get("/vehicles/settings", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await require("../utils/vehiclesWhatsapp").settingsOf(req.rootUser._id)); }
    catch (e) { return fail(res, e, "Could not load the reminder settings."); }
});
router.put("/vehicles/settings", authenticate, writeLimiter, async (req, res) => {
    try { return res.json(await require("../utils/vehiclesWhatsapp").saveSettings(req.rootUser._id, req.body)); }
    catch (e) { return fail(res, e, "Could not save the reminder settings."); }
});

router.post("/vehicles", authenticate, writeLimiter, async (req, res) => {
    try {
        const { out, secret } = vh.cleanVehicle(req.body);
        if (await Vehicle.countDocuments({ owner: req.rootUser._id }) >= MAX_VEHICLES) return res.status(400).json({ error: `At most ${MAX_VEHICLES} vehicles.` });
        const key = await req.rootUser.getDataKey();
        const v = await Vehicle.create({ owner: req.rootUser._id, ...out, enc: vh.seal(key, secret) });
        return res.status(201).json(await one(req, v));
    } catch (e) { return fail(res, e, "Could not add the vehicle."); }
});

router.patch("/vehicles/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        const v = await mine(req);
        const { out, secret } = vh.cleanVehicle(req.body, { partial: true });
        Object.assign(v, out);
        if (Object.keys(secret).length) v.enc = vh.reseal(await req.rootUser.getDataKey(), v.enc, secret);
        await v.save();
        return res.json(await one(req, v));
    } catch (e) { return fail(res, e, "Could not save the vehicle."); }
});

router.delete("/vehicles/:id", authenticate, writeLimiter, async (req, res) => {
    try { const v = await mine(req); await v.deleteOne(); return res.json({ ok: true }); }
    catch (e) { return fail(res, e, "Could not delete the vehicle."); }
});

router.post("/vehicles/:id/docs", authenticate, writeLimiter, async (req, res) => {
    try {
        const v = await mine(req);
        const { out, secret } = vh.cleanDoc(req.body);
        if (v.docs.length >= MAX_DOCS) return res.status(400).json({ error: `At most ${MAX_DOCS} papers per vehicle.` });
        v.docs.push({ ...out, enc: vh.seal(await req.rootUser.getDataKey(), secret) });
        await v.save();
        return res.status(201).json(await one(req, v));
    } catch (e) { return fail(res, e, "Could not add the paper."); }
});

router.patch("/vehicles/:id/docs/:docId", authenticate, writeLimiter, async (req, res) => {
    try {
        const v = await mine(req), d = paperOf(v, req);
        const { out, secret } = vh.cleanDoc({ issuedOn: d.issuedOn, expiresOn: d.expiresOn, ...req.body }, { partial: true });
        if (out.expiresOn !== undefined && out.expiresOn !== d.expiresOn) { d.notified = []; d.waSent = []; }      // renewed: remind again for the new date
        Object.assign(d, out);
        if (Object.keys(secret).length) d.enc = vh.reseal(await req.rootUser.getDataKey(), d.enc, secret);
        await v.save();
        return res.json(await one(req, v));
    } catch (e) { return fail(res, e, "Could not save the paper."); }
});

router.delete("/vehicles/:id/docs/:docId", authenticate, writeLimiter, async (req, res) => {
    try { const v = await mine(req), d = paperOf(v, req); d.deleteOne(); await v.save(); return res.json(await one(req, v)); }
    catch (e) { return fail(res, e, "Could not delete the paper."); }
});

module.exports = router;

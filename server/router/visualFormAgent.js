const express = require("express");
const mongoose = require("mongoose");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const HomeDevice = require("../models/homeDevice");
const VisualFormTest = require("../models/visualFormTest");
const home = require("../utils/home");
const automation = require("../utils/homeAutomation");
const visual = require("../utils/visualFormAgent");
const ai = require("../utils/aiAssistant");
const homeRouter = require("./home");

const router = express.Router();
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, message: "Too many visual test requests." });
const agentLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many visual agent reports." });
const fail = (res, e, fallback) => res.status(Number.isInteger(e.status) ? e.status : 500).json({ error: Number.isInteger(e.status) ? e.message : fallback });
const validId = (v) => mongoose.isValidObjectId(v);
const ACTIVE = new Set(["queued", "opening", "observing", "acting"]);
const safeRun = (r) => ({
    id: String(r._id), status: r.status, mode: r.mode, step: r.step || 0,
    provider: r.provider || "", model: r.model || "", message: r.message || "",
    lastScreenSummary: r.lastScreenSummary || "", createdAt: r.createdAt,
    updatedAt: r.updatedAt, completedAt: r.completedAt || null,
    events: (r.events || []).slice(-80).map((e) => ({ at: e.at, step: e.step, status: e.status, note: e.note }))
});
async function ownedHub(owner) {
    const hubs = await HomeDevice.find({ owner, kind: "hub" }).sort({ lastSeen: -1 }).lean();
    return hubs.find((d) => d.online && home.isOnline(d, Date.now())) || null;
}

router.get("/home/visual-form-tests/status", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const [hub, latest] = await Promise.all([
            ownedHub(req.rootUser._id),
            VisualFormTest.findOne({ owner: req.rootUser._id }).sort({ updatedAt: -1 }).lean()
        ]);
        const providers = visual.visionStatus();
        return res.json({
            onDeviceModel: { ready: true, provider: "on-device", model: "Qwen3-0.6B INT4", download: "first run on the tablet" },
            vision: { ready: providers.length > 0, providers },
            hub: hub ? { id: String(hub._id), name: hub.name, online: true, lastSeen: hub.lastSeen } : { id: "", name: "", online: false, lastSeen: null },
            latestRun: latest ? safeRun(latest) : null
        });
    } catch (e) { return fail(res, e, "Could not load visual form test status."); }
});

router.post("/home/visual-form-tests", authenticate, writeLimiter, async (req, res) => {
    try {
        const hub = await ownedHub(req.rootUser._id);
        if (!hub) return res.status(409).json({ error: "Pair and bring Stashr Hub online first." });
        const run = await VisualFormTest.create({
            owner: req.rootUser._id, device: hub._id, mode: "demo", status: "queued",
            provider: "on-device", model: "Qwen3-0.6B INT4",
            message: "Waiting for Stashr Hub to download and load its local model.",
            events: [{ at: new Date(), step: 0, status: "queued", note: "Queued on " + hub.name }]
        });
        const entry = await automation.queue(hub, "visual_form_test", { runId: String(run._id), mode: "demo" }, { note: "Visual form demo queued" });
        if (!entry) {
            await VisualFormTest.updateOne({ _id: run._id }, { $set: { status: "failed", message: "Hub command queue is full.", completedAt: new Date() } });
            return res.status(409).json({ error: "The Hub command queue is full. Wait for it to clear." });
        }
        return res.status(202).json({ run: safeRun(await VisualFormTest.findById(run._id).lean()) });
    } catch (e) { return fail(res, e, "Could not start the visual form test."); }
});

router.get("/home/visual-form-tests/:id", authenticate, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid test id." });
        const run = await VisualFormTest.findOne({ _id: req.params.id, owner: req.rootUser._id }).lean();
        if (!run) return res.status(404).json({ error: "Visual form test not found." });
        return res.json({ run: safeRun(run) });
    } catch (e) { return fail(res, e, "Could not load the visual form test."); }
});

router.post("/home/visual-form-tests/:id/cancel", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid test id." });
        const at = new Date();
        const run = await VisualFormTest.findOneAndUpdate(
            { _id: req.params.id, owner: req.rootUser._id, status: { $in: [...ACTIVE] } },
            { $set: { status: "cancelled", message: "Cancelled by you.", completedAt: at },
              $push: { events: { $each: [{ at, step: 0, status: "cancelled", note: "Cancelled by you." }], $slice: -80 } } },
            { new: true }
        ).lean();
        if (!run) {
            const existing = await VisualFormTest.findOne({ _id: req.params.id, owner: req.rootUser._id }).select("status").lean();
            if (!existing) return res.status(404).json({ error: "Visual form test not found." });
            return res.status(409).json({ error: "This test is already finished." });
        }
        return res.json({ run: safeRun(run) });
    } catch (e) { return fail(res, e, "Could not cancel the visual form test."); }
});

router.post("/home/agent/visual-form-tests/event", agentLimiter, (req, res, next) => homeRouter.agentAuth(req, res, next), async (req, res) => {
    try {
        const b = req.body || {};
        if (req.device.kind !== "hub" || !validId(b.runId)) return res.status(400).json({ error: "Invalid Hub visual test event." });
        const status = String(b.status || "acting");
        if (!["opening", "observing", "acting", "completed", "failed", "cancelled"].includes(status)) return res.status(400).json({ error: "Invalid test status." });
        const at = new Date();
        const step = Math.min(100, Math.max(0, Number(b.step) || 0));
        const message = String(b.message || b.note || status).slice(0, 240);
        const update = {
            $set: { status, message,
                ...(typeof b.provider === "string" ? { provider: b.provider.slice(0, 40) } : {}),
                ...(typeof b.model === "string" ? { model: b.model.slice(0, 80) } : {}),
                ...(status === "completed" || status === "failed" || status === "cancelled" ? { completedAt: at } : {}) },
            $max: { step },
            $push: { events: { $each: [{ at, step, status, note: message }], $slice: -80 } }
        };
        const run = await VisualFormTest.findOneAndUpdate(
            { _id: b.runId, owner: req.device.owner, device: req.device._id, status: { $in: [...ACTIVE] } },
            update, { new: true }
        ).lean();
        if (!run) {
            const existing = await VisualFormTest.findOne({ _id: b.runId, owner: req.device.owner, device: req.device._id }).select("status").lean();
            if (!existing) return res.status(404).json({ error: "Visual test not found." });
            if (existing.status === "cancelled") return res.json({ ok: true, cancelled: true });
            return res.status(409).json({ error: "This visual test is already finished." });
        }
        return res.json({ ok: true, status: run.status, step: run.step });
    } catch (e) { return fail(res, e, "Could not record the visual test event."); }
});

router.post("/home/agent/visual-form-tests/observe", agentLimiter, (req, res, next) => homeRouter.agentAuth(req, res, next), async (req, res) => {
    let run = null;
    try {
        const b = req.body || {};
        if (req.device.kind !== "hub" || !validId(b.runId)) return res.status(400).json({ error: "Invalid visual form observation." });
        if (typeof b.imageBase64 !== "string" || b.imageBase64.length < 100 || b.imageBase64.length > 700000) return res.status(413).json({ error: "Screenshot payload is missing or too large." });
        if (!["image/jpeg", "image/png", "image/webp"].includes(b.mimeType)) return res.status(400).json({ error: "Unsupported screenshot type." });
        const elements = visual.sanitizeElements(b.elements);
        if (!elements.length) return res.status(422).json({ error: "The Hub could not read the demo screen." });
        run = await VisualFormTest.findOne({ _id: b.runId, owner: req.device.owner, device: req.device._id });
        if (!run) return res.status(404).json({ error: "Visual test not found." });
        if (run.status === "cancelled") return res.json({ cancelled: true });
        if (!ACTIVE.has(run.status)) return res.status(409).json({ error: "This visual test is already finished." });
        const summary = elements.filter((e) => e.text || e.label || e.hint).slice(0, 25)
            .map((e) => e.text || e.label || e.hint).join(" | ").slice(0, 500);
        const result = await visual.plan({
            imageBase64: b.imageBase64, mimeType: b.mimeType, elements,
            step: Math.min(100, Number(b.step) || run.step || 0), completeVision: ai.completeVision
        });
        const at = new Date();
        const step = Math.min(100, Math.max(run.step || 0, Number(b.step) || 0));
        const message = result.reason || ("Model proposed " + result.type);
        const updated = await VisualFormTest.findOneAndUpdate(
            { _id: run._id, owner: req.device.owner, device: req.device._id, status: { $in: [...ACTIVE] } },
            {
                $set: { status: "acting", provider: result.provider || "", model: result.model || "", lastScreenSummary: summary, message },
                $max: { step },
                $push: { events: { $each: [{ at, step, status: "acting", note: "Vision: " + result.type + " — " + message }], $slice: -80 } }
            },
            { new: true }
        ).lean();
        if (!updated) {
            const existing = await VisualFormTest.findOne({ _id: run._id, owner: req.device.owner, device: req.device._id }).select("status").lean();
            if (existing && existing.status === "cancelled") return res.json({ cancelled: true });
            return res.status(409).json({ error: "This visual test has already finished." });
        }
        return res.json({ action: result, step: updated.step, cancelled: false });
    } catch (e) {
        if (run) {
            const at = new Date();
            const message = String(e.message || "Vision step failed.").slice(0, 240);
            await VisualFormTest.updateOne(
                { _id: run._id, owner: req.device.owner, device: req.device._id, status: { $in: [...ACTIVE] } },
                { $set: { status: "failed", message, completedAt: at },
                  $push: { events: { $each: [{ at, step: run.step || 0, status: "failed", note: message }], $slice: -80 } } }
            ).catch(() => {});
        }
        return fail(res, e, "The vision model could not understand this screen.");
    }
});

module.exports = router;

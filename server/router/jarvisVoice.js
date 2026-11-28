/**
 * Jarvis's voice (utils/jarvisVoice.js): recording the owner's voice, the dataset for training, the trained voice, and speech.
 *
 *   GET    /home/jarvis/voice                 lines to read, what is recorded, the voice model
 *   PUT    /home/jarvis/voice/clips/:id       one recorded line (WAV, 22 050 Hz mono 16-bit)
 *   GET    /home/jarvis/voice/clips/:id       play it back
 *   DELETE /home/jarvis/voice/clips/:id
 *   GET    /home/jarvis/voice/dataset         every clip + metadata.csv as a .tar (for training on Colab)
 *   PUT    /home/jarvis/voice/model           the trained voice.onnx      PUT /home/jarvis/voice/model-config   its voice.onnx.json
 *   DELETE /home/jarvis/voice/model           DELETE /home/jarvis/voice   everything (clips and model)
 *   POST   /home/jarvis/speak {text}          a WAV in the owner's voice; 204 when there is no voice yet
 *   POST   /home/agent/jarvis/speak {text}    the same for the tablet (device token)
 */
const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const voice = require("../utils/jarvisVoice");

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });
const speakLimiter = rateLimit({ windowMs: 60 * 1000, max: 40, message: "Too many requests." });
const fail = (res, e, fallback) => res.status(Number.isInteger(e.status) ? e.status : 500).json({ error: Number.isInteger(e.status) ? e.message : fallback });
const done = (res, out) => (out.error ? res.status(out.status || 400).json({ error: out.error }) : res.json(out));
const ownerOf = (req) => String(req.rootUser._id);

router.get("/home/jarvis/voice", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); return res.json(await voice.status(ownerOf(req))); }
    catch (e) { return fail(res, e, "Could not load the voice."); }
});

router.put("/home/jarvis/voice/clips/:id", authenticate, writeLimiter, express.raw({ type: "*/*", limit: "2mb" }), async (req, res) => {
    try { return done(res, await voice.saveClip(ownerOf(req), req.params.id, req.body)); }
    catch (e) { return fail(res, e, "Could not save the recording."); }
});

router.get("/home/jarvis/voice/clips/:id", authenticate, async (req, res) => {
    try {
        const f = await voice.clipFile(ownerOf(req), req.params.id);
        if (!f) return res.status(404).json({ error: "Not recorded yet." });
        res.set("Cache-Control", "no-store");
        return res.type("audio/wav").sendFile(f);
    } catch (e) { return fail(res, e, "Could not load the recording."); }
});

router.delete("/home/jarvis/voice/clips/:id", authenticate, writeLimiter, async (req, res) => {
    try { return done(res, await voice.deleteClip(ownerOf(req), req.params.id)); }
    catch (e) { return fail(res, e, "Could not delete the recording."); }
});

router.get("/home/jarvis/voice/dataset", authenticate, async (req, res) => {
    try {
        res.set({ "Content-Type": "application/x-tar", "Content-Disposition": "attachment; filename=\"jarvis-voice.tar\"", "Cache-Control": "no-store" });
        await voice.writeDataset(ownerOf(req), res);
    } catch (e) { if (!res.headersSent) return fail(res, e, "Could not make the dataset."); res.end(); }
});

router.put("/home/jarvis/voice/model", authenticate, writeLimiter, express.raw({ type: "*/*", limit: "150mb" }), async (req, res) => {
    try { return done(res, await voice.saveModel(ownerOf(req), "onnx", req.body)); }
    catch (e) { return fail(res, e, "Could not save the voice."); }
});

router.put("/home/jarvis/voice/model-config", authenticate, writeLimiter, express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
    try { return done(res, await voice.saveModel(ownerOf(req), "config", req.body)); }
    catch (e) { return fail(res, e, "Could not save the voice settings."); }
});

router.delete("/home/jarvis/voice/model", authenticate, writeLimiter, async (req, res) => {
    try { return done(res, await voice.deleteModel(ownerOf(req))); }
    catch (e) { return fail(res, e, "Could not delete the voice."); }
});

router.delete("/home/jarvis/voice", authenticate, writeLimiter, async (req, res) => {
    try { return done(res, await voice.deleteAll(ownerOf(req))); }
    catch (e) { return fail(res, e, "Could not delete the recordings."); }
});

async function speakTo(res, owner, text) {
    const wav = await voice.speak(owner, String(text || "").slice(0, 600));
    if (!wav) return res.status(204).end();
    res.set("Cache-Control", "no-store");
    return res.type("audio/wav").send(wav);
}

router.post("/home/jarvis/speak", authenticate, speakLimiter, async (req, res) => {
    try { return await speakTo(res, ownerOf(req), req.body && req.body.text); }
    catch (e) { return fail(res, e, "Could not speak."); }
});

router.post("/home/agent/jarvis/speak", speakLimiter, (req, res, next) => require("./home").agentAuth(req, res, next), async (req, res) => {
    try {
        if (req.device.kind !== "hub") return res.status(403).json({ error: "Only the tablet can do that." });
        return await speakTo(res, String(req.device.owner), req.body && req.body.text);
    } catch (e) { return fail(res, e, "Could not speak."); }
});

module.exports = router;

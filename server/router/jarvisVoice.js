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
 *   POST   /home/jarvis/speak {text, private?, voice?}   speech in the chosen voice (utils/jarvisTts.js); 204 = the device speaks
 *   GET    /home/jarvis/voices               PUT /home/jarvis/voice-choice {voice}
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

const tts = require("../utils/jarvisTts");
const voiceChoice = async (owner) => (((await require("../utils/homeAutomation").settingsOf(owner)).jarvis || {}).voice) || tts.DEFAULT_VOICE;

/** Speech in the owner's chosen voice (utils/jarvisTts.js): MP3 or WAV; 204 = let the device speak. `voice` previews another one. */
async function speakTo(res, owner, body = {}) {
    const chosen = typeof body.voice === "string" && tts.VOICES.some((v) => v.id === body.voice) ? body.voice : await voiceChoice(owner);
    const out = await tts.speak(String(owner), String(body.text || "").slice(0, 600), { voice: chosen, private: body.private === true });
    if (!out) return res.status(204).end();
    res.set({ "Cache-Control": "no-store", "X-Jarvis-Voice": out.voice });
    return res.type(out.type).send(out.audio);
}

router.post("/home/jarvis/speak", authenticate, speakLimiter, async (req, res) => {
    try { return await speakTo(res, ownerOf(req), req.body || {}); }
    catch (e) { return fail(res, e, "Could not speak."); }
});

// The voices to choose from (with which ones work on this server) and the chosen one.
router.get("/home/jarvis/voices", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const own = (await voice.status(ownerOf(req))).voice.ready;
        const kokoro = tts.kokoroReady(), helper = tts.helperReady();
        return res.json({ chosen: await voiceChoice(req.rootUser._id), voices: tts.VOICES.map((v) => ({ ...v, available: v.engine === "kokoro" ? kokoro : v.engine === "edge" ? helper : v.engine === "own" ? own : true })) });
    } catch (e) { return fail(res, e, "Could not load the voices."); }
});

router.put("/home/jarvis/voice-choice", authenticate, writeLimiter, async (req, res) => {
    try {
        const v = String((req.body && req.body.voice) || "");
        if (!tts.VOICES.some((x) => x.id === v)) return res.status(400).json({ error: "Pick one of the voices." });
        const automation = require("../utils/homeAutomation");
        await automation.settingsOf(req.rootUser._id);
        await require("../models/homeSettings").updateOne({ owner: req.rootUser._id }, { $set: { "jarvis.voice": v } });
        return res.json({ ok: true, chosen: v });
    } catch (e) { return fail(res, e, "Could not save the voice."); }
});

// The tablet plays this as it streams (MediaPlayer on the URL): the first words start ~0.4 s after the request, not after the
// whole sentence is made. Private answers and non-Edge voices fall back to the finished file.
router.get("/home/agent/jarvis/speak.mp3", speakLimiter, (req, res, next) => require("./home").agentAuth(req, res, next), async (req, res) => {
    try {
        if (req.device.kind !== "hub") return res.status(403).json({ error: "Only the tablet can do that." });
        const owner = String(req.device.owner), text = String(req.query.text || "").slice(0, 600);
        const chosen = await voiceChoice(owner);
        if (req.query.private === "1" || !tts.voiceOf(chosen).engine.startsWith("edge")) return await speakTo(res, owner, { text, private: req.query.private === "1" });
        res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "X-Jarvis-Voice": chosen });
        let sent = false;
        try { await tts.streamSpeak(owner, text, { voice: chosen, onChunk: (b) => { sent = true; res.write(b); } }); }
        catch (e) { if (!sent) { const out = await tts.speak(owner, text, { voice: chosen }); if (out) return res.end(out.audio); return res.status(204).end(); } }
        return res.end();
    } catch (e) { if (!res.headersSent) return fail(res, e, "Could not speak."); return res.end(); }
});

router.post("/home/agent/jarvis/speak", speakLimiter, (req, res, next) => require("./home").agentAuth(req, res, next), async (req, res) => {
    try {
        if (req.device.kind !== "hub") return res.status(403).json({ error: "Only the tablet can do that." });
        return await speakTo(res, String(req.device.owner), { text: req.body && req.body.text, private: req.body && req.body.private === true });
    } catch (e) { return fail(res, e, "Could not speak."); }
});

// The tablet's Jarvis HUD tiles (utils/jarvisProactive.js hud): servers, phones, money, bills, the next reminder.
const hudLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, message: "Too many requests." });
router.get("/home/agent/jarvis/hud", hudLimiter, (req, res, next) => require("./home").agentAuth(req, res, next), async (req, res) => {
    try {
        if (req.device.kind !== "hub") return res.status(403).json({ error: "Only the tablet can do that." });
        res.set("Cache-Control", "no-store");
        return res.json(await require("../utils/jarvisProactive").hud(String(req.device.owner)));
    } catch (e) { return fail(res, e, "Could not load the HUD."); }
});

module.exports = router;

/*
 * The Mac agent (utils/macLink.js, mac-agent/stashr-mac.js):
 *   POST /home/mac/pair      (signed in) a token for the agent on this Mac; the old one stops working
 *   GET  /home/mac           (signed in) paired? online? battery, the app in front
 *   GET  /home/mac/stream    (Mac token) the open stream the commands come down, instantly
 *   POST /home/mac/result    (Mac token) the answer to one command { id, ok, text, status }
 *   POST /home/mac/status    (Mac token) battery, volume, the app in front (every minute)
 *   POST /home/mac/screen    (Mac token) a picture of the screen (JPEG/PNG body), asked for by "show my laptop screen"
 *   DELETE /home/mac/pair    (signed in) unpair: the token stops working at once
 *   GET  /home/jarvis/screen.jpg        (signed in) the last screen picture (10 minutes)
 *   GET  /home/agent/jarvis/screen.jpg  (the tablet's device token) the same, for the tablet
 */
const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const mac = require("../utils/macLink");

const pairLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 10, message: "Too many tries." });
const macLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: "Too many requests." });

const macAuth = async (req, res, next) => {
    const m = /^Bearer (mac_[a-f0-9]{48})$/.exec(req.headers.authorization || "");
    const who = m && await mac.ownerOfToken(m[1]).catch(() => null);
    if (!who) return res.status(401).json({ error: "Bad Mac token. Pair the Mac again from the Jarvis page." });
    req.mac = who;
    next();
};

router.post("/home/mac/pair", authenticate, pairLimiter, async (req, res) => {
    try { return res.json({ token: await mac.pair(req.rootUser._id, (req.body && req.body.name) || "Mac") }); }
    catch (e) { return res.status(500).json({ error: "Could not pair the Mac." }); }
});

router.delete("/home/mac/pair", authenticate, pairLimiter, async (req, res) => {
    try { await mac.unpair(req.rootUser._id); return res.json({ ok: true }); }
    catch (e) { return res.status(500).json({ error: "Could not unpair the Mac." }); }
});

router.get("/home/mac", authenticate, async (req, res) => {
    const s = await require("../utils/homeAutomation").settingsOf(req.rootUser._id);
    const p = (s.jarvis || {}).mac;
    const live = mac.streams.get(String(req.rootUser._id));
    res.set("Cache-Control", "no-store");
    return res.json({ paired: Boolean(p && p.tokenHash), name: (p && p.name) || "", pairedAt: (p && p.pairedAt) || null, online: Boolean(live), status: live ? live.status : null, commands: Object.entries(mac.COMMANDS).map(([type, c]) => ({ type, say: c.say })) });
});

router.get("/home/mac/stream", macLimiter, macAuth, (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    req.socket.setTimeout(0);
    mac.attach(req.mac.owner, req.mac.name, res);
    res.write(`event: hello\ndata: ${JSON.stringify({ commands: Object.keys(mac.COMMANDS) })}\n\n`);
});

router.post("/home/mac/result", macLimiter, macAuth, (req, res) => res.json({ ok: mac.result(req.mac.owner, req.body || {}) }));
router.post("/home/mac/status", macLimiter, macAuth, (req, res) => { mac.report(req.mac.owner, (req.body || {}).status); return res.json({ ok: true }); });

router.post("/home/mac/screen", macLimiter, macAuth, express.raw({ type: ["image/jpeg", "image/png", "application/octet-stream"], limit: "4mb" }), (req, res) => {
    const ok = mac.saveScreen(req.mac.owner, req.body, req.headers["content-type"]);
    return ok ? res.json({ ok: true }) : res.status(400).json({ error: "Send a JPEG or PNG under 4 MB." });
});

const sendScreen = (owner, res) => {
    const s = mac.screen(owner);
    if (!s) return res.status(404).json({ error: "No recent picture of the Mac's screen. Ask Jarvis: show my laptop screen." });
    res.set({ "Cache-Control": "no-store", "Content-Type": s.type, "X-Screen-At": String(s.at) });
    return res.end(s.buf);
};
router.get("/home/jarvis/screen.jpg", authenticate, (req, res) => sendScreen(req.rootUser._id, res));
router.get("/home/agent/jarvis/screen.jpg", macLimiter, (req, res, next) => require("./home").agentAuth(req, res, next), (req, res) => {
    if (req.device.kind !== "hub") return res.status(403).json({ error: "Only the tablet can do that." });
    return sendScreen(req.device.owner, res);
});

module.exports = router;

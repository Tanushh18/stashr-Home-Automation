/**
 * Money: statements from Gmail (signed-in owner). The bank mails the statement as a password-protected PDF; Stashr reads that mail
 * (Gmail read-only), opens the PDF with the saved password and runs the usual statement check, which settles the expenses.
 *
 *   GET    /expenses/gmail           { configured, connected, email, hasPassword, sender, auto, lastRunAt, lastResult }
 *   POST   /expenses/gmail/start     the Google sign-in address (read-only Gmail)
 *   PUT    /expenses/gmail           { password?, sender?, auto? }  the PDF password is sealed with the account key and never sent back
 *   POST   /expenses/gmail/import    look for new statement mails now
 *   DELETE /expenses/gmail           disconnect and forget the token and the password
 * The Google redirect comes back through /photo-cloud/google/callback (state kind "gmail"), the address already registered with Google.
 */
const express = require("express");
const jwt = require("jsonwebtoken");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const GmailLink = require("../models/gmailLink");
const User = require("../models/schema");
const Settings = require("../models/expenseSettings");
const gm = require("../utils/gmailStatements");
const ex = require("../utils/expenses");

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, message: "Too many changes. Slow down." });
const importLimiter = rateLimit({ windowMs: 60 * 1000, max: 4, message: "Wait a minute before looking again." });
const fail = (res, e, fallback) => { if (!Number.isInteger(e.status)) console.log("[gmail] request failed:", e && e.message); return res.status(Number.isInteger(e.status) ? e.status : 500).json({ error: Number.isInteger(e.status) ? e.message : fallback, ...(e.code ? { code: e.code } : {}) }); };
const money = () => require("./expenses");
const clientUrl = () => (process.env.PHOTO_CLOUD_CLIENT_URL || process.env.CLIENT_ORIGINS || "http://localhost:3000").split(",")[0].replace(/\/$/, "");
// tests replace the network and the clock here
const deps = { fetch: (...a) => fetch(...a), now: () => Date.now() };

const view = (link, key) => {
    if (!link) return { configured: gm.configured(), connected: false, email: "", hasPassword: false, sender: "fedmail@federal.bank.in", auto: true, lastRunAt: null, lastResult: null };
    const s = gm.open(key, link.enc);
    return { configured: gm.configured(), connected: Boolean(s.refreshToken), email: link.email, hasPassword: Boolean(s.password), sender: link.sender, auto: link.auto, lastRunAt: link.lastRunAt, lastResult: link.lastResult };
};

/** Looks for new statement mails of this account and settles them through the statement check. `user` is the User document. */
async function runFor(user, link) {
    const money_ = money(), owner = user._id;
    const key = await user.getDataKey();
    const s = await money_.settingsOf(owner);
    const { st, copy } = await money_.storeFor({ rootUser: user }, s);
    const after = ex.parseDate(s.startDate) && s.startDate > money_.cutoffDate(deps.now(), s) ? s.startDate : money_.cutoffDate(deps.now(), s);
    return gm.importNow({
        link, key, afterDay: after, fetchFn: deps.fetch, now: deps.now(),
        check: ({ bytes, table, source, filename }) => money_.processStatement({ owner, s, st, copy, bytes, table, source, filename, dataKey: key })
    });
}

router.get("/expenses/gmail", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store"); res.json(view(await GmailLink.findOne({ owner: req.rootUser._id }).lean(), await req.rootUser.getDataKey())); } catch (e) { fail(res, e, "Could not load the Gmail link."); }
});

router.post("/expenses/gmail/start", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!gm.configured()) return res.status(503).json({ error: "Google sign-in is not set up on this server yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)." });
        const state = jwt.sign({ uid: String(req.rootUser._id), kind: "gmail", returnTo: "/money" }, process.env.SECRET_KEY, { expiresIn: "10m" });
        res.json({ url: gm.authUrl(state, require("../utils/googleRedirect").googleRedirectUri(process.env, req)) });
    } catch (e) { fail(res, e, "Could not start the Google sign-in."); }
});

/** Called by the shared Google callback when the state says "gmail". */
router.callback = async (req, claims, back) => {
    try {
        if (!req.query.code) return back("cancelled", claims.returnTo);
        const got = await gm.exchange(String(req.query.code), deps.fetch, require("../utils/googleRedirect").googleRedirectUri(process.env, req));
        const user = await User.findById(claims.uid);
        if (!user) return back("error", claims.returnTo);
        const key = await user.getDataKey();
        const cur = await GmailLink.findOne({ owner: user._id });
        const keep = cur ? gm.open(key, cur.enc) : {};
        await GmailLink.updateOne({ owner: user._id }, { $set: { email: got.email, enc: gm.seal(key, { refreshToken: got.refreshToken, password: keep.password || "" }) } }, { upsert: true });
        return back("gmail_connected", claims.returnTo);
    } catch (e) { console.log("[gmail] connect failed:", e && e.code ? e.code : "error"); return back(e && e.code === "missing_scope" ? "missing_scope" : "error", claims.returnTo); }
};

router.put("/expenses/gmail", authenticate, writeLimiter, async (req, res) => {
    try {
        const owner = req.rootUser._id, b = req.body || {};
        const link = await GmailLink.findOne({ owner });
        if (!link) return res.status(400).json({ error: "Connect Gmail first." });
        const key = await req.rootUser.getDataKey();
        const set = {};
        if (b.sender !== undefined) { const v = String(b.sender).trim().toLowerCase(); if (!gm.validSender(v)) return res.status(400).json({ error: "That is not an e-mail address." }); set.sender = v; }
        if (b.auto !== undefined) set.auto = b.auto === true;
        if (b.password !== undefined) {
            const pw = String(b.password);
            if (pw.length > 80) return res.status(400).json({ error: "That password is too long." });
            const cur = gm.open(key, link.enc);
            set.enc = gm.seal(key, { refreshToken: cur.refreshToken, password: pw });       // an empty string forgets it
            set.seen = (link.seen || []);                                                    // kept; the mails that failed were never marked
        }
        await GmailLink.updateOne({ _id: link._id }, { $set: set });
        res.json(view(await GmailLink.findOne({ _id: link._id }).lean(), key));
    } catch (e) { fail(res, e, "Could not save."); }
});

router.post("/expenses/gmail/import", authenticate, importLimiter, async (req, res) => {
    try {
        const link = await GmailLink.findOne({ owner: req.rootUser._id });
        if (!link) return res.status(400).json({ error: "Connect Gmail first." });
        const result = await runFor(req.rootUser, link);
        res.json({ result, gmail: view(await GmailLink.findOne({ _id: link._id }).lean(), await req.rootUser.getDataKey()) });
    } catch (e) { fail(res, e, "Could not read the statement mail."); }
});

router.delete("/expenses/gmail", authenticate, writeLimiter, async (req, res) => {
    try { await GmailLink.deleteOne({ owner: req.rootUser._id }); res.json({ ok: true }); } catch (e) { fail(res, e, "Could not disconnect."); }
});

/** Every minute from the home sweep: connected accounts with "look by itself" on are checked about every 6 hours. */
let running = false;
async function autoTick() {
    if (running || !gm.configured()) return 0;
    running = true;
    try {
        const due = await GmailLink.find({ auto: true, enc: { $ne: "" }, $or: [{ lastRunAt: null }, { lastRunAt: { $lt: new Date(deps.now() - gm.EVERY_MS) } }] }).limit(5);
        let n = 0;
        for (const link of due) {
            await GmailLink.updateOne({ _id: link._id }, { $set: { lastRunAt: new Date(deps.now()) } });      // claimed: a failure is tried again in 6 hours, not every minute
            try { const user = await User.findById(link.owner); if (user) { await runFor(user, link); n++; } }
            catch (e) { await GmailLink.updateOne({ _id: link._id }, { $set: { lastResult: { at: new Date(), found: 0, checked: 0, failed: 1, message: Number.isInteger(e.status) ? e.message : "Could not read the statement mail." } } }); }
        }
        return n;
    } finally { running = false; }
}

router.autoTick = autoTick; router.runFor = runFor; router._deps = deps;
module.exports = router;

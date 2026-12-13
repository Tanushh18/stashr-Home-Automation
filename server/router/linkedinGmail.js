const express = require("express");
const jwt = require("jsonwebtoken");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const LiGmailLink = require("../models/liGmailLink");
const LiEmailEvent = require("../models/liEmailEvent");
const User = require("../models/schema");
const gmail = require("../utils/gmailStatements");
const monitor = require("../utils/liGmailMonitor");

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, message: "Too many changes. Slow down." });
const scanLimiter = rateLimit({ windowMs: 60 * 1000, max: 4, message: "Wait a minute before scanning again." });
const deps = { fetch: (...args) => fetch(...args), now: () => Date.now() };
const fail = (res, error, fallback) => {
    if (!Number.isInteger(error.status)) console.log("[job-gmail] request failed:", error && error.message);
    return res.status(Number.isInteger(error.status) ? error.status : 500).json({
        error: Number.isInteger(error.status) ? error.message : fallback,
        ...(error.code ? { code: error.code } : {})
    });
};
const clientUrl = () => (process.env.PHOTO_CLOUD_CLIENT_URL || process.env.CLIENT_ORIGINS || "http://localhost:3000").split(",")[0].replace(/\/$/, "");
const validId = (id) => /^[a-f0-9]{24}$/i.test(String(id || ""));

/** Your applications and what Gmail said about them: each application counted once under each kind of mail it got. */
async function tracking(owner) {
    const LiJob = require("../models/liJob"), JobApplication = require("../models/jobApplication");
    const sent = [...await LiJob.find({ owner, status: "applied" }).select("appliedAt").lean(), ...(await JobApplication.find({ owner, "submission.intentAt": { $ne: null } }).select("submission.intentAt").lean()).map((x) => ({ _id: x._id, appliedAt: x.submission.intentAt }))];
    const when = new Map(sent.map((j) => [String(j._id), j.appliedAt ? new Date(j.appliedAt).getTime() : 0]));
    const seen = new Set();
    // Mail that arrived before you applied is not news about that application.
    for (const e of await LiEmailEvent.find({ owner, jobId: { $in: sent.map((j) => j._id) } }).select("jobId eventType receivedAt").lean()) {
        if (new Date(e.receivedAt).getTime() >= when.get(String(e.jobId)) - 86400000) seen.add(`${e.eventType}:${e.jobId}`);
    }
    const out = { applied: sent.length, confirmation: 0, action: 0, assessment: 0, interview: 0, offer: 0, rejected: 0 };
    for (const k of seen) { const kind = k.split(":")[0]; if (Object.hasOwn(out, kind)) out[kind] += 1; }
    return out;
}

async function viewFor(owner) {
    // Status reads must stay lightweight and must not decrypt the OAuth token.
    // Token validity is checked only when a scan actually needs Gmail access.
    const link = await LiGmailLink.findOne({ owner }).select("email enc enabled lastScanAt lastSuccessAt lastError rejectedCount").lean();
    const connected = Boolean(link && link.enc);

    const [summary] = await LiEmailEvent.aggregate([
        { $match: { owner, resolvedAt: null, eventType: { $nin: ["confirmation", "rejected"] } } },
        { $sort: { receivedAt: -1 } },
        { $facet: {
            counts: [{ $group: { _id: "$eventType", count: { $sum: 1 } } }],
            events: [
                { $limit: 20 },
                { $project: { jobId: 1, messageId: 1, eventType: 1, company: 1, jobTitle: 1, subject: 1, snippet: 1, from: 1, receivedAt: 1, resolvedAt: 1 } }
            ]
        } }
    ]);
    const counts = { assessment: 0, interview: 0, action: 0, offer: 0 };
    for (const row of summary?.counts || []) if (Object.hasOwn(counts, row._id)) counts[row._id] = row.count;
    return {
        configured: gmail.configured(),
        connected,
        email: connected ? link.email : "",
        enabled: Boolean(link && link.enabled && connected),
        lastScanAt: link?.lastScanAt || null,
        lastSuccessAt: link?.lastSuccessAt || null,
        lastError: link?.lastError || "",
        rejectedCount: link?.rejectedCount || 0,
        tracking: await tracking(owner),
        counts: { ...counts, important: counts.assessment + counts.interview + counts.action + counts.offer },
        events: (summary?.events || []).map((event) => ({
            id: String(event._id),
            jobId: String(event.jobId),
            messageId: event.messageId,
            eventType: event.eventType,
            company: event.company,
            jobTitle: event.jobTitle,
            subject: event.subject,
            snippet: event.snippet,
            from: event.from,
            receivedAt: event.receivedAt,
            gmailUrl: "https://mail.google.com/mail/u/0/#all/" + encodeURIComponent(event.messageId)
        }))
    };
}

router.get("/linkedin/gmail", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        res.json(await viewFor(req.rootUser._id));
    } catch (error) { fail(res, error, "Could not load job Gmail status."); }
});

router.post("/linkedin/gmail/start", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!gmail.configured()) return res.status(503).json({ error: "Google sign-in is not configured on this server (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)." });
        const state = jwt.sign({
            uid: String(req.rootUser._id),
            kind: "linkedin_gmail",
            returnTo: "/linkedin"
        }, process.env.SECRET_KEY, { expiresIn: "10m" });
        const redirect = require("../utils/googleRedirect").googleRedirectUri(process.env, req);
        res.json({ url: gmail.authUrl(state, redirect) });
    } catch (error) { fail(res, error, "Could not start the Gmail connection."); }
});

router.callback = async (req, claims, back) => {
    try {
        if (!req.query.code) return back("cancelled", claims.returnTo || "/linkedin");
        const redirect = require("../utils/googleRedirect").googleRedirectUri(process.env, req);
        const got = await gmail.exchange(String(req.query.code), deps.fetch, redirect);
        const user = await User.findById(claims.uid);
        if (!user) return back("error", claims.returnTo || "/linkedin");
        const key = await user.getDataKey();
        const current = await LiGmailLink.findOne({ owner: user._id });
        const previous = current && current.enc ? gmail.open(key, current.enc) : {};
        const refreshToken = got.refreshToken || previous.refreshToken || "";
        await LiGmailLink.updateOne(
            { owner: user._id },
            { $set: {
                email: got.email,
                enc: gmail.seal(key, { refreshToken }),
                enabled: true,
                lastError: ""
            } },
            { upsert: true }
        );
        return back("gmail_connected", claims.returnTo || "/linkedin");
    } catch (error) {
        console.log("[job-gmail] connect failed:", error && error.code ? error.code : "error");
        return back(error && error.code === "missing_scope" ? "missing_scope" : "error", claims.returnTo || "/linkedin");
    }
};

router.post("/linkedin/gmail/scan", authenticate, scanLimiter, async (req, res) => {
    try {
        const result = await monitor.runScan(req.rootUser._id, { fetchFn: deps.fetch, now: deps.now });
        res.json({ result, gmail: await viewFor(req.rootUser._id) });
    } catch (error) { fail(res, error, "Could not scan job emails."); }
});

router.put("/linkedin/gmail/monitor", authenticate, writeLimiter, async (req, res) => {
    try {
        if (typeof (req.body || {}).enabled !== "boolean") return res.status(400).json({ error: "enabled must be true or false." });
        const link = await LiGmailLink.findOne({ owner: req.rootUser._id });
        if (!link || !link.enc) return res.status(400).json({ error: "Connect Gmail first." });
        await LiGmailLink.updateOne({ _id: link._id }, { $set: { enabled: req.body.enabled, lastError: "" } });
        res.json(await viewFor(req.rootUser._id));
    } catch (error) { fail(res, error, "Could not update Gmail monitoring."); }
});

router.post("/linkedin/gmail/events/:id/resolve", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(400).json({ error: "Invalid email event." });
        const result = await LiEmailEvent.updateOne(
            { _id: req.params.id, owner: req.rootUser._id, resolvedAt: null },
            { $set: { resolvedAt: new Date() } }
        );
        if (!result.matchedCount) return res.status(404).json({ error: "That email alert was already cleared or no longer exists." });
        res.json(await viewFor(req.rootUser._id));
    } catch (error) { fail(res, error, "Could not clear the email alert."); }
});

router.delete("/linkedin/gmail", authenticate, writeLimiter, async (req, res) => {
    try {
        await LiGmailLink.updateOne(
            { owner: req.rootUser._id },
            { $set: { email: "", enc: "", enabled: false, lastError: "" } },
            { upsert: true }
        );
        // Important event history and the rejection counter remain visible after disconnecting.
        res.json(await viewFor(req.rootUser._id));
    } catch (error) { fail(res, error, "Could not disconnect Gmail."); }
});

let running = false;
async function autoTick() {
    if (running || !gmail.configured()) return 0;
    running = true;
    try {
        const cutoff = new Date(deps.now() - monitor.SCAN_EVERY_MS);
        const candidates = await LiGmailLink.find({
            enabled: true,
            enc: { $ne: "" },
            $or: [{ lastScanAt: null }, { lastScanAt: { $lt: cutoff } }]
        }).select("_id lastScanAt").limit(5).lean();
        let scanned = 0;
        for (const candidate of candidates) {
            const match = { _id: candidate._id, enabled: true, $or: [{ lastScanAt: null }, { lastScanAt: { $lt: cutoff } }] };
            const claimed = await LiGmailLink.findOneAndUpdate(match, { $set: { lastScanAt: new Date(deps.now()) } }, { new: false });
            if (!claimed) continue;
            try {
                await monitor.runScan(claimed.owner, { fetchFn: deps.fetch, now: deps.now });
                scanned++;
            } catch (error) {
                await LiGmailLink.updateOne({ _id: claimed._id }, { $set: { lastError: Number.isInteger(error.status) ? safeError(error.message) : "Gmail scan failed. Reconnect or try again." } });
            }
        }
        return scanned;
    } finally { running = false; }
}
function safeError(value) { return String(value || "").slice(0, 180); }

router.autoTick = autoTick;
router._deps = deps;
router.viewFor = viewFor;
module.exports = router;

/*
 * Stashr Jobs Autopilot API (utils/jobs/*). Website routes use the normal Stashr sign-in; the laptop worker
 * (jobs-autopilot/ in this repository) uses the Mac token the Mac agent already pairs (Bearer mac_…, utils/macLink.js).
 *
 * Website (signed in):
 *   GET    /jobs/overview                       counts for the dashboard, AI + worker + source health
 *   GET    /jobs/settings        PUT /jobs/settings
 *   GET    /jobs/profile                        facts, parsed resume, candidate summary, resume facts that differ
 *   PUT    /jobs/profile/facts                  { facts: { key: value }, workAuthorization: { "<country>": { authorised, sponsorship } } }
 *   GET    /jobs/resumes         POST /jobs/resumes { fileName, dataBase64, label, categories, primary }
 *   PATCH  /jobs/resumes/:id     DELETE /jobs/resumes/:id     POST /jobs/resumes/:id/reparse     GET /jobs/resumes/:id/file
 *   GET    /jobs/sources         POST /jobs/sources   PATCH/DELETE /jobs/sources/:id   POST /jobs/sources/:id/run
 *   POST   /jobs/discover        { force, wait }    POST /jobs/rescore
 *   GET    /jobs/postings        ?q&company&location&workplace&employmentType&experience&salaryMin&postedWithinDays&entryLevel&internship&minScore&status&sort&page
 *   GET    /jobs/postings/:id    POST /jobs/postings/:id/status { status }    POST /jobs/postings/manual { url, company, title, location, description }
 *   GET    /jobs/applications    ?status&q&page     POST /jobs/applications { postingId, mode, queue }
 *   GET    /jobs/applications/:id                   PATCH /jobs/applications/:id { status, notes, followUpAt }
 *   POST   /jobs/applications/:id/approve { hash }  POST /jobs/applications/:id/retry
 *   POST   /jobs/applications/:id/answers { answers: [{ questionId, answer }] }
 *   GET    /jobs/reminders       POST /jobs/applications/:id/reminders { when, title, text, priority }
 *   PATCH  /jobs/reminders/:id   POST /jobs/reminders/:id/done   DELETE /jobs/reminders/:id
 *   GET    /jobs/emails          GET /jobs/ai/health ?deep=1     GET /jobs/ai/usage
 *
 * Laptop worker (Mac token):
 *   POST /jobs/worker/hello  POST /jobs/worker/claim  GET /jobs/worker/applications/:id/resume
 *   POST /jobs/worker/applications/:id/{heartbeat,answers,progress,review,submit-intent,submitted,fail,log}
 *   GET  /jobs/worker/applications/:id/approval    POST /jobs/worker/preview-answers (answers without saving: fixture tests)
 */
const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const JobPosting = require("../models/jobPosting");
const JobApplication = require("../models/jobApplication");
const JobSource = require("../models/jobSource");
const JobAutopilotSettings = require("../models/jobAutopilotSettings");
const CandidateResume = require("../models/candidateResume");
const GeneratedResume = require("../models/generatedResume");
const tablet = require("../utils/jobs/tablet");
const resumeBuilder = require("../utils/jobs/resumeBuilder");
const Reminder = require("../models/reminder");
const LiQuestion = require("../models/liQuestion");
const HomeDevice = require("../models/homeDevice");
const discovery = require("../utils/jobs/discovery");
const apps = require("../utils/jobs/applications");
const fieldAnswers = require("../utils/jobs/fieldAnswers");
const profile = require("../utils/jobs/profile");
const resumeParse = require("../utils/jobs/resumeParse");
const ai = require("../utils/jobs/aiOrchestrator");
const emailLink = require("../utils/jobs/emailLink");
const crypto = require("crypto");
const { workplaceOf } = require("../utils/jobs/text");
/** SHA-256 of a file's bytes (what the tablet and the laptop check the download against). */
const fileSha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const bytesOf = (data) => Buffer.from(data && data.buffer ? data.buffer : data || []);
/** The resume a worker is given, with its checksum taken from the bytes (resumes saved before 12 Dec 2026 stored a wrong one: repaired here). */
async function workerResume(owner, id) {
    const r = await CandidateResume.findOne({ _id: id, owner }).select("+data fileName mime sha256 size kind").lean();
    if (!r) return null;
    const data = bytesOf(r.data), real = fileSha(data);
    if (r.sha256 !== real) await CandidateResume.updateOne({ _id: r._id }, { $set: { sha256: real } });
    return { ...r, data, sha256: real };
}
/**
 * The resume sent with ONE application: written for that job from your saved resume data (utils/jobs/resumeBuilder.js) the first
 * time it is needed, then kept, so the file approved on the review page is the file uploaded and the one you can open later.
 * No saved resume data, or any failure: the uploaded resume the matcher picked.
 */
async function resumeForApp(owner, a) {
    try {
        const have = await GeneratedResume.findOne({ owner, application: a._id }).select("+data fileName mime sha256 size kind").lean();
        if (have) return { ...have, data: bytesOf(have.data) };
        const s = await discovery.settingsOf(owner);
        if (!s.resumeSource || !s.resumeSource.name) throw Object.assign(new Error("no source"), { quiet: true });
        const p = a.posting ? await JobPosting.findById(a.posting).select("description location country").lean() : null;
        const job = { title: a.title, company: a.company, location: (p && p.location) || a.location || "", description: (p && p.description) || "" };
        // The tablet waits 20 s for this answer: a model slower than 10 s is left out and the resume goes as it is.
        let late;
        const built = await Promise.race([
            resumeBuilder.buildForAI(s.resumeSource, job),
            new Promise((done) => { late = setTimeout(() => done({ ...resumeBuilder.buildFor(s.resumeSource, job), ai: false }), 10000); })
        ]).finally(() => clearTimeout(late));
        const data = await resumeBuilder.renderPdf(built.resume);
        const doc = await GeneratedResume.findOneAndUpdate({ owner, application: a._id }, { $setOnInsert: { owner, application: a._id, company: a.company, title: a.title, category: built.category, matched: built.matched, fileName: resumeBuilder.fileNameFor(built.resume, { company: a.company }), mime: "application/pdf", kind: "pdf", size: data.length, sha256: fileSha(data), data, latex: resumeBuilder.renderLatex(built.resume) } }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }).select("+data fileName mime sha256 size kind").lean();
        await JobApplication.updateOne({ _id: a._id, owner }, { $set: { generatedResume: doc._id, resumeFileName: doc.fileName } });
        return { ...doc, data: bytesOf(doc.data) };
    } catch (e) {
        if (!e.quiet) console.warn(`[jobs] tailored resume failed for ${a._id}: ${e.message}`);
        return a.resume ? workerResume(owner, a.resume) : null;
    }
}
const li = require("../utils/linkedin");
const brain = require("../utils/liBrain");

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });
const heavyLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 20, message: "Too many runs. Wait a few minutes." });
const workerLimiter = rateLimit({ windowMs: 60 * 1000, max: 240, message: "Too many worker requests." });
const uploadJson = express.json({ limit: "8mb" });
const validId = (id) => /^[a-f0-9]{24}$/.test(String(id || ""));
const fail = (res, e, fallback) => {
    const known = Number.isInteger(e && e.status) && e.status < 500;
    if (!known) console.log("[jobs] request failed:", e && e.message);
    return res.status(known ? e.status : 500).json({ error: known ? e.message : fallback, code: (e && e.code) || "" });
};
const idCheck = (req, res, next) => (validId(req.params.id) ? next() : res.status(400).json({ error: "Bad id." }));

/**
 * Two workers fill company-site forms: the Hub tablet (its device token, worker "tablet") and the laptop (the Mac token from the Mac
 * agent pairing; unpairing on the Jarvis page revokes it). Settings decide which one may claim (applyOn).
 */
const workerAuth = async (req, res, next) => {
    const auth = req.headers.authorization || "";
    const hub = /^Bearer (sh_[a-f0-9]{48})$/.exec(auth);
    if (hub) {
        const d = await HomeDevice.findOne({ tokenHash: require("../utils/home").hashToken(hub[1]) }).select("owner kind").lean().catch(() => null);
        if (!d || d.kind !== "hub") return res.status(401).json({ error: "Bad device token." });
        req.worker = { owner: new mongoose.Types.ObjectId(String(d.owner)), id: "tablet" };
    } else {
        const m = /^Bearer (mac_[a-f0-9]{48})$/.exec(auth);
        const who = m && await require("../utils/macLink").ownerOfToken(m[1]).catch(() => null);
        if (!who) return res.status(401).json({ error: "Bad worker token. Pair the Mac on the Jarvis page, then restart the worker." });
        const id = String(req.headers["x-worker-id"] || "laptop").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 40) || "laptop";
        req.worker = { owner: new mongoose.Types.ObjectId(String(who.owner)), id: id === "tablet" ? "laptop" : id };
    }
    JobAutopilotSettings.updateOne({ owner: req.worker.owner }, { $set: { "worker.lastSeenAt": new Date(), "worker.name": req.worker.id } }).catch(() => {});
    next();
};

const settingsOut = (s) => ({ mode: s.mode, autoSubmitEnabled: s.autoSubmitEnabled, autoAcceptPrivacyConsent: s.autoAcceptPrivacyConsent, dailyLimit: s.dailyLimit, minScore: s.minScore, autoQueue: s.autoQueue, leaveBlockedSites: s.leaveBlockedSites !== false, blockedSites: s.blockedSites || [], applyOn: s.applyOn || "tablet", importLinkedIn: s.importLinkedIn !== false, discovery: s.discovery, preferences: s.preferences, weights: s.weights, resumeCategories: s.resumeCategories, worker: s.worker });
const appOut = (a, full = false) => ({
    id: String(a._id), posting: a.posting ? String(a.posting) : null, company: a.company, title: a.title, location: a.location, country: a.country, url: a.url, applyUrl: a.applyUrl, ats: a.ats, source: a.source,
    status: a.status, statusAt: a.statusAt, mode: a.mode, matchScore: a.matchScore, matchWhy: a.matchWhy, resumeFileName: a.resumeFileName, resumeGenerated: Boolean(a.generatedResume), attempts: a.attempts,
    appliedAt: a.appliedAt, followUpAt: a.followUpAt, nextAction: a.nextAction, error: a.error || null, createdAt: a.createdAt, updatedAt: a.updatedAt,
    progress: full ? a.progress : { step: a.progress && a.progress.step, filled: a.progress && a.progress.filled, required: a.progress && a.progress.required, missingRequired: (a.progress && a.progress.missingRequired || []).length },
    ...(full ? { pendingQuestions: a.pendingQuestions, approval: a.approval, submission: a.submission, emails: a.emails, logs: a.logs, notes: a.notes, lease: a.lease } : {})
});
const postingOut = (p, full = false) => ({
    id: String(p._id), source: p.source, ats: p.ats, company: p.company, title: p.title, location: p.location, country: p.country, workplace: p.workplace, employmentType: p.employmentType,
    salary: p.salary, postedAt: p.postedAt, postedAtKind: p.postedAtKind, discoveredAt: p.discoveredAt, url: p.url, applyUrl: p.applyUrl, status: p.status, closedAt: p.closedAt, dupOf: p.dupOf ? String(p.dupOf) : null,
    matchScore: p.matchScore, match: p.match ? { score: p.match.score, why: p.match.why, components: p.match.components, missingMandatory: p.match.missingMandatory, missingPreferred: p.match.missingPreferred, matched: p.match.matched, flags: p.match.flags } : null,
    requirements: p.requirements ? { mandatorySkills: p.requirements.mandatorySkills, preferredSkills: p.requirements.preferredSkills, minYears: p.requirements.minYears, maxYears: p.requirements.maxYears, education: p.requirements.education, seniority: p.requirements.seniority, entryLevel: p.requirements.entryLevel } : null,
    ...(full ? { description: p.description, requirementsFull: p.requirements } : {})
});

/* ───────── overview ───────── */
router.get("/jobs/overview", authenticate, async (req, res) => {
    try {
        const owner = req.rootUser._id;
        const s = await discovery.settingsOf(owner);
        const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
        const [byStatus, discoveredToday, matching, sources, pendingQ, upcoming] = await Promise.all([
            JobApplication.aggregate([{ $match: { owner } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
            JobPosting.countDocuments({ owner, discoveredAt: { $gte: dayStart }, dupOf: null }),
            JobPosting.countDocuments({ owner, dupOf: null, closedAt: null, matchScore: { $gte: s.minScore }, status: "discovered" }),
            JobSource.find({ owner }).select("type board url company enabled health lastRunAt lastOkAt lastError lastFound lastNew consecutiveFailures").lean(),
            JobApplication.countDocuments({ owner, status: { $in: ["needs_input", "awaiting_approval", "submission_unconfirmed"] } }),
            Reminder.find({ owner, jobApplicationId: { $ne: null }, status: "scheduled" }).sort({ dueAt: 1 }).limit(5).lean()
        ]);
        const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
        const workerSeen = s.worker && s.worker.lastSeenAt;
        res.json({
            counts, discoveredToday, matching, pendingActions: pendingQ,
            readyToApply: counts.ready_to_apply || 0, submitted: (counts.submitted || 0) + (counts.submission_unconfirmed || 0), interviews: counts.interview || 0, assessments: counts.assessment_received || 0, rejections: counts.rejected || 0,
            worker: { lastSeenAt: workerSeen || null, online: Boolean(workerSeen && Date.now() - new Date(workerSeen).getTime() < 3 * 60000), name: s.worker && s.worker.name },
            ai: { metrics: ai.metrics() },
            sources: sources.map((x) => ({ id: String(x._id), type: x.type, board: x.board || x.url, company: x.company, enabled: x.enabled, health: x.health, lastRunAt: x.lastRunAt, lastOkAt: x.lastOkAt, lastError: x.lastError, lastFound: x.lastFound, lastNew: x.lastNew, failures: x.consecutiveFailures })),
            reminders: upcoming.map((r) => ({ id: String(r._id), title: r.title, dueAt: r.dueAt, priority: r.priority, jobApplicationId: String(r.jobApplicationId) })),
            settings: settingsOut(s)
        });
    } catch (e) { fail(res, e, "Could not load the jobs overview."); }
});

/* ───────── settings ───────── */
router.get("/jobs/settings", authenticate, async (req, res) => {
    try { res.json({ settings: settingsOut(await discovery.settingsOf(req.rootUser._id)) }); } catch (e) { fail(res, e, "Could not load the settings."); }
});
router.put("/jobs/settings", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {}, set = {};
        if (["assisted", "auto"].includes(b.mode)) set.mode = b.mode;
        for (const k of ["autoSubmitEnabled", "autoAcceptPrivacyConsent", "autoQueue", "leaveBlockedSites", "importLinkedIn"]) if (typeof b[k] === "boolean") set[k] = b[k];
        if (b.applyOn === "tablet" || b.applyOn === "laptop") set.applyOn = b.applyOn;
        // Forget a site you sorted out yourself (e.g. signed in): its postings are tried again.
        if (Array.isArray(b.forgetBlockedSites) && b.forgetBlockedSites.length) await JobAutopilotSettings.updateOne({ owner: req.rootUser._id }, { $pull: { blockedSites: { key: { $in: b.forgetBlockedSites.map(String).slice(0, 50) } } } });
        for (const [k, lo, hi] of [["dailyLimit", 0, 60], ["minScore", 0, 100]]) if (b[k] !== undefined && Number.isFinite(Number(b[k]))) set[k] = Math.min(hi, Math.max(lo, Number(b[k])));
        const d = b.discovery || {};
        if (typeof d.enabled === "boolean") set["discovery.enabled"] = d.enabled;
        if (Number.isFinite(Number(d.everyMin))) set["discovery.everyMin"] = Math.min(10080, Math.max(30, Number(d.everyMin)));
        if (Number.isFinite(Number(d.maxAgeDays))) set["discovery.maxAgeDays"] = Math.min(365, Math.max(1, Number(d.maxAgeDays)));
        const p = b.preferences || {};
        const list = (v, n = 80, len = 80) => (Array.isArray(v) ? v.map((x) => String(x || "").trim().slice(0, len)).filter(Boolean).slice(0, n) : undefined);
        for (const k of ["targetRoles", "avoidTitleWords", "countries", "locations", "employmentTypes", "excludedCompanies"]) { const v = list(p[k]); if (v) set[`preferences.${k}`] = k === "countries" ? v.map((x) => x.toLowerCase()) : v; }
        if (Array.isArray(p.workplaces)) set["preferences.workplaces"] = p.workplaces.filter((w) => ["remote", "hybrid", "onsite"].includes(w));
        if (p.salaryMinAnnual === null || Number.isFinite(Number(p.salaryMinAnnual))) if (p.salaryMinAnnual !== undefined) set["preferences.salaryMinAnnual"] = p.salaryMinAnnual === null ? null : Number(p.salaryMinAnnual);
        if (Number.isFinite(Number(p.internshipCredit))) set["preferences.internshipCredit"] = Math.min(1, Math.max(0, Number(p.internshipCredit)));
        if (b.weights && typeof b.weights === "object") {
            const w = {};
            for (const k of ["mandatorySkills", "preferredSkills", "experience", "education", "title", "location"]) if (Number.isFinite(Number(b.weights[k]))) w[k] = Math.min(100, Math.max(0, Number(b.weights[k])));
            if (Object.keys(w).length) set.weights = { ...(await discovery.settingsOf(req.rootUser._id)).weights, ...w };
        }
        if (b.resumeCategories && typeof b.resumeCategories === "object") set.resumeCategories = Object.fromEntries(Object.entries(b.resumeCategories).slice(0, 20).map(([k, v]) => [String(k).slice(0, 30), (list(v, 30, 40) || [])]));
        if (set.autoSubmitEnabled === true || set.mode === "auto") {
            const cur = await discovery.settingsOf(req.rootUser._id);
            if (!((set.autoSubmitEnabled ?? cur.autoSubmitEnabled) && (set.mode ?? cur.mode) === "auto")) { /* both switches are needed; saving one is fine */ }
        }
        await discovery.settingsOf(req.rootUser._id);
        await JobAutopilotSettings.updateOne({ owner: req.rootUser._id }, { $set: set });
        if (set.weights || Object.keys(set).some((k) => k.startsWith("preferences."))) discovery.rescore(req.rootUser._id).catch(() => {});
        res.json({ ok: true, settings: settingsOut(await JobAutopilotSettings.findOne({ owner: req.rootUser._id }).lean()) });
    } catch (e) { fail(res, e, "Could not save the settings."); }
});

/* ───────── profile & resumes ───────── */
router.get("/jobs/profile", authenticate, async (req, res) => {
    try {
        const c = await profile.candidateOf(req.rootUser._id);
        res.json({ facts: c.facts, candidate: { skills: c.skills, fullTimeYears: c.fullTimeYears, fullTimeSource: c.fullTimeSource, internshipYears: c.internshipYears, degree: c.degree, titles: c.titles, country: c.country, certifications: c.certifications, resumeId: c.resumeId, resumeFileName: c.resumeFileName, hash: c.hash }, resume: c.resume, resumeDiff: profile.resumeFactDiff(c.facts, c.resume) });
    } catch (e) { fail(res, e, "Could not load the profile."); }
});
router.put("/jobs/profile/facts", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        if (b.facts && typeof b.facts === "object") await li.setFacts(req.rootUser._id, b.facts);
        if (b.workAuthorization && typeof b.workAuthorization === "object") {
            const clean = {};
            for (const [country, v] of Object.entries(b.workAuthorization).slice(0, 30)) {
                const k = String(country).toLowerCase().trim().slice(0, 40);
                if (!k || !v || typeof v !== "object") continue;
                clean[k] = { ...(typeof v.authorised === "boolean" ? { authorised: v.authorised } : {}), ...(typeof v.sponsorship === "boolean" ? { sponsorship: v.sponsorship } : {}) };
            }
            await require("../models/liSettings").updateOne({ owner: req.rootUser._id }, { $set: { "profile.workAuthorization": clean } });
        }
        discovery.rescore(req.rootUser._id).catch(() => {});
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not save the facts."); }
});

const resumeOut = (r) => ({ id: String(r._id), label: r.label, fileName: r.fileName, kind: r.kind, size: r.size, sha256: r.sha256, primary: r.primary, categories: r.categories, locations: r.locations || [], enabled: r.enabled !== false, parsedAt: r.parsedAt, parseError: r.parseError, summary: r.parsed ? { skills: r.parsed.skills.all.length, experience: r.parsed.experience.length, fullTimeYears: r.parsed.totals.fullTimeYears, internshipYears: r.parsed.totals.internshipYears, education: r.parsed.education.length, certifications: r.parsed.certifications.length, projects: r.parsed.projects.length } : null, createdAt: r.createdAt });
router.get("/jobs/resumes", authenticate, async (req, res) => {
    try { res.json({ resumes: (await CandidateResume.find({ owner: req.rootUser._id }).sort({ primary: -1, createdAt: -1 }).lean()).map(resumeOut) }); } catch (e) { fail(res, e, "Could not load the resumes."); }
});
const tags = (v, n = 20) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x || "").trim().slice(0, 40)).filter(Boolean))].slice(0, n) : []);
/** Queued jobs take the resume that now fits, and scores are made again. */
const resumesChanged = (owner) => discovery.settingsOf(owner).then((s) => apps.reassignResumes(owner, s.resumeCategories)).then(() => discovery.rescore(owner)).catch(() => {});
/** Saves an uploaded resume (parsed here, no AI): the website's upload and the paired laptop's one-time setup. -> { code, body } */
async function saveResume(owner, b) {
    const no = (code, error, why) => ({ code, body: { error, code: why } });
    const fileName = String(b.fileName || "").replace(/[\\/]/g, "_").trim().slice(0, 160);
    if (!/\.(pdf|docx)$/i.test(fileName)) return no(400, "Upload a .pdf or .docx resume.", "unsupported");
    const buf = Buffer.from(String(b.dataBase64 || ""), "base64");
    let read;
    try { read = resumeParse.readResume(buf, fileName); } catch (e) { return no(400, e.message, e.code || "corrupt"); }
    const hash = fileSha(buf);
    if (await CandidateResume.exists({ owner, sha256: hash })) return no(409, "This exact file is already uploaded.", "duplicate");
    const parsed = resumeParse.parseResume(read.text);
    const primary = b.primary === true || (await CandidateResume.countDocuments({ owner })) === 0;
    if (primary) await CandidateResume.updateMany({ owner }, { $set: { primary: false } });
    let doc;
    try {
        doc = await CandidateResume.create({ owner, label: String(b.label || "").slice(0, 80), fileName, mime: read.kind === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: buf.length, sha256: hash, data: buf, kind: read.kind, primary, categories: tags(b.categories), locations: tags(b.locations), text: read.text.slice(0, 60000), parsed, parsedAt: new Date() });
    } catch (e) { if (e.code === 11000) return no(409, "This exact file is already uploaded.", "duplicate"); throw e; }
    resumesChanged(owner);
    return { code: 200, body: { resume: resumeOut(doc.toObject()), parsed } };
}
router.post("/jobs/resumes", authenticate, writeLimiter, uploadJson, async (req, res) => {
    try { const r = await saveResume(req.rootUser._id, req.body || {}); res.status(r.code).json(r.body); } catch (e) { fail(res, e, "Could not save the resume."); }
});
router.patch("/jobs/resumes/:id", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const owner = req.rootUser._id, b = req.body || {}, set = {};
        if (typeof b.label === "string") set.label = b.label.slice(0, 80);
        if (Array.isArray(b.categories)) set.categories = tags(b.categories);
        if (Array.isArray(b.locations)) set.locations = tags(b.locations);
        if (typeof b.enabled === "boolean") set.enabled = b.enabled;
        if (b.primary === true) { await CandidateResume.updateMany({ owner }, { $set: { primary: false } }); set.primary = true; }
        const r = await CandidateResume.findOneAndUpdate({ _id: req.params.id, owner }, { $set: set }, { returnDocument: "after" }).lean();
        if (!r) return res.status(404).json({ error: "Unknown resume." });
        resumesChanged(owner);
        res.json({ resume: resumeOut(r) });
    } catch (e) { fail(res, e, "Could not change the resume."); }
});
router.delete("/jobs/resumes/:id", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const r = await CandidateResume.findOneAndDelete({ _id: req.params.id, owner: req.rootUser._id }).lean();
        if (!r) return res.status(404).json({ error: "Unknown resume." });
        if (r.primary) { const next = await CandidateResume.findOne({ owner: req.rootUser._id }).sort({ createdAt: -1 }); if (next) { next.primary = true; await next.save(); } }
        resumesChanged(req.rootUser._id);
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not delete the resume."); }
});
router.post("/jobs/resumes/:id/reparse", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const r = await CandidateResume.findOne({ _id: req.params.id, owner: req.rootUser._id }).select("+data");
        if (!r) return res.status(404).json({ error: "Unknown resume." });
        const read = resumeParse.readResume(r.data, r.fileName);
        r.parsed = resumeParse.parseResume(read.text); r.text = read.text.slice(0, 60000); r.parsedAt = new Date(); r.parseError = "";
        await r.save();
        discovery.rescore(req.rootUser._id).catch(() => {});
        res.json({ parsed: r.parsed });
    } catch (e) { fail(res, e, "Could not read the resume again."); }
});
router.get("/jobs/resumes/:id/file", authenticate, idCheck, async (req, res) => {
    try {
        const r = await CandidateResume.findOne({ _id: req.params.id, owner: req.rootUser._id }).select("+data fileName mime").lean();
        if (!r) return res.status(404).json({ error: "Unknown resume." });
        res.set("Content-Type", r.mime).set("Content-Disposition", `attachment; filename="${r.fileName.replace(/"/g, "")}"`).send(Buffer.from(r.data.buffer || r.data));
    } catch (e) { fail(res, e, "Could not send the file."); }
});

/* ───────── your resume data, and the resume written for each application ───────── */
const clip = (v, n) => String(v == null ? "" : v).slice(0, n);
const arr = (v, n = 30) => (Array.isArray(v) ? v.slice(0, n) : []);
/** Only the known fields, bounded: what the builder reads. */
function cleanSource(b) {
    const o = {
        name: clip(b.name, 80), tagline: clip(b.tagline, 200), location: clip(b.location, 250), phone: clip(b.phone, 30), email: clip(b.email, 120),
        links: arr(b.links, 8).map((l) => ({ label: clip(l.label, 30), url: clip(l.url, 300) })),
        summary: clip(b.summary, 1200), summaries: Object.fromEntries(Object.entries(b.summaries || {}).slice(0, 8).map(([k, v]) => [clip(k, 20), clip(v, 1200)])),
        taglines: Object.fromEntries(Object.entries(b.taglines || {}).slice(0, 8).map(([k, v]) => [clip(k, 20), clip(v, 200)])),
        experience: arr(b.experience, 12).map((e) => ({ title: clip(e.title, 120), org: clip(e.org, 120), date: clip(e.date, 60), note: clip(e.note, 120), bullets: arr(e.bullets, 8).map((x) => clip(x, 400)) })),
        projects: arr(b.projects, 12).map((p) => ({ title: clip(p.title, 160), stack: clip(p.stack, 200), link: p.link && p.link.url ? { label: clip(p.link.label, 30), url: clip(p.link.url, 300) } : null, bullets: arr(p.bullets, 8).map((x) => clip(x, 400)) })),
        education: b.education ? { title: clip(b.education.title, 200), score: clip(b.education.score, 60), place: clip(b.education.place, 160), coursework: clip(b.education.coursework, 400), school: arr(b.education.school, 4).map((x) => ({ level: clip(x.level, 60), place: clip(x.place, 160), score: clip(x.score, 30) })) } : null,
        skills: arr(b.skills, 12).map((r) => ({ label: clip(r.label, 40), items: arr(r.items, 40).map((x) => clip(x, 40)) })),
        certifications: arr(b.certifications, 12).map((c) => ({ name: clip(c.name, 200), date: clip(c.date, 40), url: clip(c.url, 300) }))
    };
    return o;
}
router.get("/jobs/resume-source", authenticate, async (req, res) => {
    try { const s = await discovery.settingsOf(req.rootUser._id); res.json({ source: s.resumeSource || null }); } catch (e) { fail(res, e, "Could not load the resume data."); }
});
router.put("/jobs/resume-source", authenticate, writeLimiter, uploadJson, async (req, res) => {
    try {
        const src = cleanSource(req.body || {});
        if (!src.name || !src.experience.length || !src.skills.length) return res.status(400).json({ error: "The resume data needs a name, experience and skills." });
        await discovery.settingsOf(req.rootUser._id);
        await JobAutopilotSettings.updateOne({ owner: req.rootUser._id }, { $set: { resumeSource: src } });
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not save the resume data."); }
});
/** A preview for a pasted job (title, company, description): the resume that would be sent, as PDF (default) or LaTeX (?format=tex). */
router.post("/jobs/resume-source/preview", authenticate, writeLimiter, uploadJson, async (req, res) => {
    try {
        const s = await discovery.settingsOf(req.rootUser._id), b = req.body || {};
        if (!s.resumeSource) return res.status(404).json({ error: "Save your resume data first." });
        const built = resumeBuilder.buildFor(s.resumeSource, { title: clip(b.title, 200), company: clip(b.company, 120), description: clip(b.description, 20000) });
        if (req.query.format === "tex") return res.set("Content-Type", "text/plain; charset=utf-8").set("X-Resume-File", resumeBuilder.fileNameFor(built.resume).replace(/\.pdf$/, ".tex")).send(resumeBuilder.renderLatex(built.resume));
        res.set("Content-Type", "application/pdf").set("X-Resume-File", resumeBuilder.fileNameFor(built.resume)).set("X-Resume-Category", built.category).set("X-Resume-Matched", encodeURIComponent(built.matched.join(", "))).send(await resumeBuilder.renderPdf(built.resume));
    } catch (e) { fail(res, e, "Could not write the resume."); }
});
/** The resume that went with this application: the one written for it, else the uploaded one. ?format=tex gives the LaTeX; ?inline=1 opens it. */
router.get("/jobs/applications/:id/resume", authenticate, idCheck, async (req, res) => {
    try {
        const owner = req.rootUser._id;
        const a = await JobApplication.findOne({ _id: req.params.id, owner }).select("resume generatedResume").lean();
        if (!a) return res.status(404).json({ error: "Unknown application." });
        const disp = req.query.inline ? "inline" : "attachment";
        if (a.generatedResume) {
            const g = await GeneratedResume.findOne({ _id: a.generatedResume, owner }).select("+data +latex fileName mime").lean();
            if (g) {
                if (req.query.format === "tex") return res.set("Content-Type", "text/plain; charset=utf-8").set("Content-Disposition", `${disp}; filename="${g.fileName.replace(/\.pdf$/, ".tex")}"`).send(g.latex || "");
                return res.set("Content-Type", g.mime).set("Content-Disposition", `${disp}; filename="${g.fileName}"`).send(bytesOf(g.data));
            }
        }
        const r = a.resume ? await CandidateResume.findOne({ _id: a.resume, owner }).select("+data fileName mime").lean() : null;
        if (!r) return res.status(404).json({ error: "No resume was attached to this application yet." });
        res.set("Content-Type", r.mime).set("Content-Disposition", `${disp}; filename="${r.fileName.replace(/"/g, "")}"`).send(bytesOf(r.data));
    } catch (e) { fail(res, e, "Could not send the resume."); }
});

/* ───────── sources & discovery ───────── */
const sourceOut = (x) => ({ id: String(x._id), type: x.type, board: x.board, url: x.url, company: x.company, searchText: x.searchText, enabled: x.enabled, everyMin: x.everyMin, health: x.health, lastRunAt: x.lastRunAt, lastOkAt: x.lastOkAt, lastError: x.lastError, lastErrorCode: x.lastErrorCode, consecutiveFailures: x.consecutiveFailures, lastFound: x.lastFound, lastNew: x.lastNew, lastMs: x.lastMs, history: (x.history || []).slice(-10) });
router.get("/jobs/sources", authenticate, async (req, res) => {
    try { await discovery.settingsOf(req.rootUser._id); res.json({ sources: (await JobSource.find({ owner: req.rootUser._id }).sort({ type: 1, company: 1 }).lean()).map(sourceOut) }); } catch (e) { fail(res, e, "Could not load the sources."); }
});
router.post("/jobs/sources", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        if (!["greenhouse", "lever", "ashby", "smartrecruiters", "workday", "amazon", "remoteok", "jobicy", "arbeitnow", "remotive", "workable", "recruitee"].includes(b.type)) return res.status(400).json({ error: "Unsupported source type. Use one of the enabled public ATS or remote-job feeds." });
        const board = String(b.board || "").trim().slice(0, 120), url = String(b.url || "").trim().slice(0, 300);
        if (b.type === "workday" ? !require("../utils/jobs/sources").workdaySite(url) : !/^[A-Za-z0-9_.-]{2,120}$/.test(board)) return res.status(400).json({ error: b.type === "workday" ? "Give the Workday careers URL (https://<tenant>.wdN.myworkdayjobs.com/<site>)." : "Give the board name (the part of the careers URL after the ATS domain)." });
        const doc = await JobSource.create({ owner: req.rootUser._id, type: b.type, board: b.type === "workday" ? "" : board, url: b.type === "workday" ? url : "", company: String(b.company || board).slice(0, 80), searchText: String(b.searchText || "").slice(0, 120), everyMin: Math.min(10080, Math.max(30, Number(b.everyMin) || 360)) });
        res.json({ source: sourceOut(doc.toObject()) });
    } catch (e) { if (e.code === 11000) return res.status(409).json({ error: "That source is already added." }); fail(res, e, "Could not add the source."); }
});
router.patch("/jobs/sources/:id", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {}, set = {};
        if (typeof b.enabled === "boolean") set.enabled = b.enabled;
        if (typeof b.company === "string") set.company = b.company.slice(0, 80);
        if (typeof b.searchText === "string") set.searchText = b.searchText.slice(0, 120);
        if (Number.isFinite(Number(b.everyMin))) set.everyMin = Math.min(10080, Math.max(30, Number(b.everyMin)));
        const x = await JobSource.findOneAndUpdate({ _id: req.params.id, owner: req.rootUser._id }, { $set: set }, { returnDocument: "after" }).lean();
        if (!x) return res.status(404).json({ error: "Unknown source." });
        res.json({ source: sourceOut(x) });
    } catch (e) { fail(res, e, "Could not change the source."); }
});
router.delete("/jobs/sources/:id", authenticate, idCheck, writeLimiter, async (req, res) => {
    try { const r = await JobSource.deleteOne({ _id: req.params.id, owner: req.rootUser._id }); res.json({ ok: r.deletedCount === 1 }); } catch (e) { fail(res, e, "Could not delete the source."); }
});
router.post("/jobs/sources/:id/run", authenticate, idCheck, heavyLimiter, async (req, res) => {
    try { const r = await discovery.runDue(req.rootUser._id, { force: true, only: req.params.id }); res.json({ results: r }); } catch (e) { fail(res, e, "Could not run the source."); }
});
const discoveringNow = new Set();
router.post("/jobs/discover", authenticate, heavyLimiter, async (req, res) => {
    const owner = req.rootUser._id, key = String(owner);
    if (discoveringNow.has(key)) return res.status(409).json({ error: "Discovery is already running." });
    discoveringNow.add(key);
    const job = discovery.runDue(owner, { force: Boolean((req.body || {}).force) }).finally(() => discoveringNow.delete(key));
    if ((req.body || {}).wait) { try { return res.json({ results: await job }); } catch (e) { return fail(res, e, "Discovery failed."); } }
    job.catch((e) => console.log("[jobs] discovery failed:", e.message));
    res.json({ started: true });
});
router.post("/jobs/rescore", authenticate, heavyLimiter, async (req, res) => {
    try { res.json(await discovery.rescore(req.rootUser._id)); } catch (e) { fail(res, e, "Could not rescore."); }
});

/* ───────── postings ───────── */
router.get("/jobs/postings", authenticate, async (req, res) => {
    try { const r = await discovery.search(req.rootUser._id, req.query, { page: req.query.page, pageSize: req.query.pageSize }); res.json({ ...r, postings: r.postings.map((p) => postingOut(p)) }); } catch (e) { fail(res, e, "Could not search the jobs."); }
});
router.get("/jobs/postings/:id", authenticate, idCheck, async (req, res) => {
    try {
        const p = await JobPosting.findOne({ _id: req.params.id, owner: req.rootUser._id }).lean();
        if (!p) return res.status(404).json({ error: "Unknown job." });
        const dups = await JobPosting.find({ owner: req.rootUser._id, $or: [{ dupOf: p._id }, ...(p.dupOf ? [{ _id: p.dupOf }] : [])] }).select("source company title url").lean();
        const application = await JobApplication.findOne({ owner: req.rootUser._id, posting: p.dupOf || p._id }).select("_id status").lean();
        res.json({ posting: postingOut(p, true), duplicates: dups.map((d) => ({ id: String(d._id), source: d.source, url: d.url })), application: application ? { id: String(application._id), status: application.status } : null });
    } catch (e) { fail(res, e, "Could not load the job."); }
});
router.post("/jobs/postings/:id/status", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const st = String((req.body || {}).status || "");
        if (!["discovered", "shortlisted", "dismissed"].includes(st)) return res.status(400).json({ error: "Pick discovered, shortlisted or dismissed." });
        const r = await JobPosting.updateOne({ _id: req.params.id, owner: req.rootUser._id }, { $set: { status: st } });
        res.json({ ok: r.matchedCount === 1 });
    } catch (e) { fail(res, e, "Could not change the job."); }
});
router.post("/jobs/postings/manual", authenticate, writeLimiter, async (req, res) => {
    try { const b = req.body || {}; const p = await discovery.addManual(req.rootUser._id, { url: b.url, company: String(b.company || "").slice(0, 120), title: String(b.title || "").slice(0, 200), location: String(b.location || "").slice(0, 120), description: String(b.description || "").slice(0, 60000) }); res.json({ posting: postingOut(p.toObject ? p.toObject() : p, true) }); } catch (e) { fail(res, e, "Could not add the job."); }
});

/* ───────── applications (tracker) ───────── */
router.get("/jobs/applications", authenticate, async (req, res) => {
    try {
        const q = { owner: req.rootUser._id };
        if (req.query.status) q.status = { $in: String(req.query.status).split(",").filter((s) => JobApplication.STATUSES.includes(s)) };
        if (req.query.q) { const re = new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 80), "i"); q.$or = [{ company: re }, { title: re }, { location: re }]; }
        const size = Math.min(100, Math.max(1, Number(req.query.pageSize) || 25));
        const total = await JobApplication.countDocuments(q);
        const pages = Math.max(1, Math.ceil(total / size)), page = Math.min(pages, Math.max(1, Number(req.query.page) || 1));
        const rows = await JobApplication.find(q).sort({ updatedAt: -1 }).skip((page - 1) * size).limit(size).select("-logs -progress.fields").lean();
        res.json({ applications: rows.map((a) => appOut(a)), total, page, pages, pageSize: size });
    } catch (e) { fail(res, e, "Could not load the applications."); }
});
router.post("/jobs/applications", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        if (!validId(b.postingId)) return res.status(400).json({ error: "Pick a job." });
        const s = await discovery.settingsOf(req.rootUser._id);
        const mode = b.mode === "auto" ? "auto" : "assisted";
        const r = await apps.create(req.rootUser._id, b.postingId, { mode, status: b.queue === false ? "shortlisted" : "ready_to_apply", force: b.force === true, categories: s.resumeCategories });
        res.status(r.created ? 201 : 200).json({ application: appOut(r.application, true), created: r.created });
    } catch (e) { fail(res, e, "Could not create the application."); }
});
router.get("/jobs/applications/:id", authenticate, idCheck, async (req, res) => {
    try {
        const a = await JobApplication.findOne({ _id: req.params.id, owner: req.rootUser._id }).lean();
        if (!a) return res.status(404).json({ error: "Unknown application." });
        const reminders = await Reminder.find({ owner: req.rootUser._id, jobApplicationId: a._id }).sort({ dueAt: 1 }).lean();
        const p = a.posting ? await JobPosting.findOne({ _id: a.posting, owner: req.rootUser._id }).lean() : null;
        res.json({ application: appOut(a, true), posting: p ? postingOut(p, true) : null, reminders: reminders.map((r) => ({ id: String(r._id), title: r.title, text: r.text, dueAt: r.dueAt, status: r.status, priority: r.priority })) });
    } catch (e) { fail(res, e, "Could not load the application."); }
});
router.patch("/jobs/applications/:id", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {}, owner = req.rootUser._id;
        if (typeof b.notes === "string" || b.followUpAt !== undefined) {
            const set = {};
            if (typeof b.notes === "string") set.notes = b.notes.slice(0, 4000);
            if (b.followUpAt !== undefined) { const d = b.followUpAt ? new Date(b.followUpAt) : null; if (d && Number.isNaN(d.getTime())) return res.status(400).json({ error: "Bad follow-up date." }); set.followUpAt = d; }
            await JobApplication.updateOne({ _id: req.params.id, owner }, { $set: set });
        }
        if (b.status) await apps.setStatus(owner, req.params.id, String(b.status), { note: String(b.note || "").slice(0, 200) });
        res.json({ application: appOut(await JobApplication.findOne({ _id: req.params.id, owner }).lean(), true) });
    } catch (e) { fail(res, e, "Could not change the application."); }
});
router.post("/jobs/applications/:id/approve", authenticate, idCheck, writeLimiter, async (req, res) => {
    try { res.json(await apps.approve(req.rootUser._id, req.params.id, String((req.body || {}).hash || ""), "web")); } catch (e) { fail(res, e, "Could not approve."); }
});
router.post("/jobs/applications/:id/retry", authenticate, idCheck, writeLimiter, async (req, res) => {
    try { await apps.setStatus(req.rootUser._id, req.params.id, "ready_to_apply", { note: "retry" }); res.json({ ok: true }); } catch (e) { fail(res, e, "Could not retry."); }
});
router.post("/jobs/applications/:id/edit", authenticate, idCheck, writeLimiter, async (req, res) => {
    try { res.json(await apps.editAnswers(req.rootUser._id, req.params.id, req.body || {})); } catch (e) { fail(res, e, "Could not save the changes."); }
});
/** What is in line, in the order the tablet takes it, and where the next jobs come from. */
// The information every form is filled from, and your own earlier answers that claim more than the resume shows.
router.get("/jobs/facts", authenticate, async (req, res) => {
    try {
        const li = require("../utils/linkedin"), truth = require("../utils/truth"), LiQuestion = require("../models/liQuestion");
        const owner = req.rootUser._id, profile = li.profileOf(await li.settingsOf(owner));
        const saved = await LiQuestion.find({ owner, status: "answered", source: { $in: ["web", "telegram", "learned"] } }).select("text answer source").lean();
        const corrected = [];
        for (const q of saved) {
            const g = truth.check(q.text, q.answer, profile, "web");
            if (!g.ok) corrected.push({ question: q.text, saved: q.answer, used: g.fix || "you are asked again", why: g.why });
        }
        res.json({ sheet: truth.factSheet(profile), corrected });
    } catch (e) { console.log("[jobs] facts:", e.message); res.status(500).json({ error: "Could not load your information." }); }
});

router.get("/jobs/queue", authenticate, async (req, res) => {
    try {
        const owner = req.rootUser._id, LiJob = require("../models/liJob");
        // "Today" is the day in India, whatever the server's clock says; LinkedIn jobs carry the day they were applied.
        const day = new Date(Date.now() + 19800000).toISOString().slice(0, 10), start = new Date(`${day}T00:00:00+05:30`);
        const li = { owner, platform: { $ne: "naukri" } };
        const [company, linkedin, linkedinCount, s, sources, sentToday, sent, applied, appliedToday] = await Promise.all([
            JobApplication.find({ owner, $or: [{ status: { $in: ["filling", "submitting", "ready_to_apply"] } }, { status: "awaiting_approval", "approval.approvedAt": { $ne: null }, "submission.intentAt": null }] }).sort({ status: 1, updatedAt: 1 }).limit(60).select("company title location status matchScore resumeFileName source nextAction").lean(),
            LiJob.find({ ...li, status: { $in: ["applying", "queued", "found"] } }).sort({ score: -1 }).limit(25).select("company title location status score easyApply").lean(),
            LiJob.countDocuments({ ...li, status: { $in: ["applying", "queued", "found"] } }),
            discovery.settingsOf(owner),
            require("../models/jobSource").countDocuments({ owner, enabled: true }),
            JobApplication.countDocuments({ owner, status: "submitted", "submission.intentAt": { $gte: start } }),
            JobApplication.countDocuments({ owner, status: "submitted" }),
            LiJob.countDocuments({ ...li, status: "applied" }),
            LiJob.countDocuments({ ...li, status: "applied", day })
        ]);
        const rank = (a) => (a.status === "submitting" ? 0 : a.status === "filling" ? 1 : 2);
        res.json({
            company: company.sort((a, b) => rank(a) - rank(b)).map((a) => ({ id: String(a._id), company: a.company, title: a.title, location: a.location, status: a.status, matchScore: a.matchScore, resume: a.resumeFileName, source: a.source })),
            linkedin: linkedin.map((j) => ({ id: String(j._id), company: j.company, title: j.title, location: j.location, status: j.status, companySite: j.easyApply === false })), linkedinCount,
            counts: { companyToday: sentToday, companyTotal: sent, easyApplyToday: appliedToday, easyApplyTotal: applied },
            sources, lastSearchedAt: s.discovery && s.discovery.lastRunAt
        });
    } catch (e) { fail(res, e, "Could not load the queue."); }
});
router.post("/jobs/applications/:id/answers", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const owner = req.rootUser._id, list = Array.isArray((req.body || {}).answers) ? req.body.answers.slice(0, 40) : [];
        const errors = [];
        for (const x of list) {
            if (!validId(x.questionId)) continue;
            const r = await brain.teach(owner, x.questionId, String(x.answer ?? ""), "web");
            if (!r) errors.push({ questionId: x.questionId, error: "Unknown question." }); else if (r.error) errors.push({ questionId: x.questionId, error: r.error });
        }
        const rec = await apps.recover();
        res.json({ ok: !errors.length, errors, released: rec.released });
    } catch (e) { fail(res, e, "Could not save the answers."); }
});

/* ───────── reminders tied to applications (the Telegram reminder scheduler sends them) ───────── */
const remOut = (r) => ({ id: String(r._id), title: r.title, text: r.text, dueAt: r.dueAt, status: r.status, priority: r.priority, jobApplicationId: r.jobApplicationId ? String(r.jobApplicationId) : null, sentAt: r.sentAt, doneAt: r.doneAt });
router.get("/jobs/reminders", authenticate, async (req, res) => {
    try { res.json({ reminders: (await Reminder.find({ owner: req.rootUser._id, jobApplicationId: { $ne: null }, status: { $ne: "draft" } }).sort({ dueAt: 1 }).limit(300).lean()).map(remOut) }); } catch (e) { fail(res, e, "Could not load the reminders."); }
});
router.post("/jobs/applications/:id/reminders", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const owner = req.rootUser._id, b = req.body || {};
        const a = await JobApplication.findOne({ _id: req.params.id, owner }).select("_id company title").lean();
        if (!a) return res.status(404).json({ error: "Unknown application." });
        const reminders = require("../utils/reminders");
        const r = await reminders.createScheduled(owner, { contact: "tanush", title: String(b.title || `${a.title} at ${a.company}`).slice(0, 120), text: String(b.text || "").slice(0, 900), when: String(b.when || "") }, "jobs-web", "web");
        if (r.error) return res.status(400).json({ error: r.error });
        const priority = ["low", "normal", "high", "urgent"].includes(b.priority) ? b.priority : "normal";
        await Reminder.updateOne({ _id: r.reminder._id }, { $set: { jobApplicationId: a._id, priority } });
        res.status(201).json({ reminder: remOut(await Reminder.findById(r.reminder._id).lean()) });
    } catch (e) { fail(res, e, "Could not create the reminder."); }
});
router.patch("/jobs/reminders/:id", authenticate, idCheck, writeLimiter, async (req, res) => {
    try {
        const owner = req.rootUser._id, b = req.body || {};
        const cur = await Reminder.findOne({ _id: req.params.id, owner, jobApplicationId: { $ne: null } }).lean();
        if (!cur) return res.status(404).json({ error: "Unknown reminder." });
        const fields = {};
        for (const k of ["title", "text", "when"]) if (typeof b[k] === "string") fields[k] = b[k];
        if (Object.keys(fields).length) { const r = await require("../utils/reminders").updateScheduled(owner, req.params.id, fields); if (r.error) return res.status(r.status || 400).json({ error: r.error }); }
        if (["low", "normal", "high", "urgent"].includes(b.priority)) await Reminder.updateOne({ _id: req.params.id, owner }, { $set: { priority: b.priority } });
        res.json({ reminder: remOut(await Reminder.findById(req.params.id).lean()) });
    } catch (e) { fail(res, e, "Could not change the reminder."); }
});
router.post("/jobs/reminders/:id/done", authenticate, idCheck, writeLimiter, async (req, res) => {
    try { const r = await require("../utils/reminders").markDone(req.rootUser._id, req.params.id); if (r.error) return res.status(r.status || 400).json({ error: r.error }); res.json({ reminder: remOut(r.reminder.toObject()) }); } catch (e) { fail(res, e, "Could not complete the reminder."); }
});
router.delete("/jobs/reminders/:id", authenticate, idCheck, writeLimiter, async (req, res) => {
    try { const r = await require("../utils/reminders").cancelReminder(req.rootUser._id, req.params.id); if (r.error) return res.status(r.status || 400).json({ error: r.error }); res.json({ ok: true }); } catch (e) { fail(res, e, "Could not delete the reminder."); }
});

router.get("/jobs/emails", authenticate, async (req, res) => {
    try {
        const rows = await JobApplication.find({ owner: req.rootUser._id, "emails.0": { $exists: true } }).select("company title status emails").lean();
        const out = rows.flatMap((a) => (a.emails || []).map((e) => ({ applicationId: String(a._id), company: a.company, title: a.title, status: a.status, ...e }))).sort((x, y) => new Date(y.receivedAt) - new Date(x.receivedAt)).slice(0, 200);
        res.json({ emails: out });
    } catch (e) { fail(res, e, "Could not load the emails."); }
});

/* ───────── AI configuration ───────── */
router.get("/jobs/ai/health", authenticate, async (req, res) => {
    try { res.json(await ai.health({ deep: req.query.deep === "1" })); } catch (e) { fail(res, e, "Could not check the AI services."); }
});
router.get("/jobs/ai/usage", authenticate, async (req, res) => {
    try { res.json({ last24h: await ai.usageSince(24 * 3600 * 1000), last7d: await ai.usageSince(7 * 24 * 3600 * 1000) }); } catch (e) { fail(res, e, "Could not load the AI usage."); }
});

/* ───────── the laptop worker ───────── */
const wOwner = (req) => req.worker.owner;
// The page scripts the tablet fills forms with, so a fix to them needs only a server deploy, not a new app.
router.post(["/jobs/worker/script", "/jobs/worker/applications/:id/script"], workerLimiter, workerAuth, (req, res) => {
    const read = (name) => require("fs").readFileSync(require("path").join(__dirname, "..", "assets", "jobs", name), "utf8");
    try { res.json({ inpage: read("inpage.js"), jobfill: read("jobfill.js") }); } catch (e) { fail(res, e, "Could not load the form scripts."); }
});

router.post("/jobs/worker/hello", workerLimiter, workerAuth, async (req, res) => {
    try {
        const s = await discovery.settingsOf(wOwner(req));
        await JobAutopilotSettings.updateOne({ owner: wOwner(req) }, { $set: { "worker.version": String((req.body || {}).version || "").slice(0, 20), "worker.state": String((req.body || {}).state || "idle").slice(0, 40) } });
        res.json({ ok: true, serverTime: new Date(), mode: s.mode, autoSubmitEnabled: s.autoSubmitEnabled, leaseMs: apps.LEASE_MS });
    } catch (e) { fail(res, e, "Hello failed."); }
});
// The paired laptop uploads your resume (npm run worker -- --resume <file>): the one-time setup while there is no Jobs screen. Not the Hub.
router.post("/jobs/worker/resume", workerLimiter, workerAuth, uploadJson, async (req, res) => {
    try {
        if (req.worker.id === "tablet") return res.status(403).json({ error: "Only the paired laptop can upload a resume." });
        await discovery.settingsOf(wOwner(req));
        const r = await saveResume(wOwner(req), { ...(req.body || {}), label: "Uploaded from the laptop" });
        res.status(r.code).json(r.code === 200 ? { resume: r.body.resume } : r.body);
    } catch (e) { fail(res, e, "Could not save the resume."); }
});
router.post("/jobs/worker/claim", workerLimiter, workerAuth, async (req, res) => {
    try {
        const s = await discovery.settingsOf(wOwner(req));
        // Only the chosen applier claims (Settings: fill on the tablet or on the laptop).
        if ((req.worker.id === "tablet") !== ((s.applyOn || "tablet") === "tablet")) return res.json({ application: null, reason: `Company-site forms are set to be filled on the ${s.applyOn || "tablet"}.` });
        const id = validId((req.body || {}).id) ? String(req.body.id) : null;
        const a = await apps.claim(wOwner(req), req.worker.id, { ats: Array.isArray((req.body || {}).ats) ? req.body.ats : null, id });
        if (!a) return res.json({ application: null });
        const p = a.posting ? await JobPosting.findById(a.posting).select("title company location country description workplace").lean() : null;
        const r = await resumeForApp(wOwner(req), a);
        res.json({ application: { id: String(a._id), again: Boolean(a.waitsForYou), status: a.status, applyUrl: a.applyUrl, url: a.url, ats: a.ats, company: a.company, title: a.title, location: a.location, country: a.country || (p && p.country) || "", mode: a.mode, attempts: a.attempts, approval: a.approval || null, reviewHash: a.progress && a.progress.reviewHash },
            resume: r ? { id: String(r._id), fileName: r.fileName, sha256: r.sha256, size: r.size, kind: r.kind } : null });
    } catch (e) { fail(res, e, "Claim failed."); }
});
router.get("/jobs/worker/applications/:id/resume", workerLimiter, workerAuth, idCheck, async (req, res) => {
    try {
        const a = await apps.leased(wOwner(req), req.params.id, req.worker.id);
        const r = await resumeForApp(wOwner(req), a);
        if (!r) return res.status(404).json({ error: "No resume uploaded on the website." });
        if (!r) return res.status(404).json({ error: "The resume was deleted." });
        res.set("Content-Type", r.mime).set("X-Resume-Sha256", r.sha256).set("X-Resume-Name", encodeURIComponent(r.fileName)).send(r.data);
    } catch (e) { fail(res, e, "Could not send the resume."); }
});
const wroute = (path, fn) => router.post(`/jobs/worker/applications/:id/${path}`, workerLimiter, workerAuth, idCheck, async (req, res) => {
    try { res.json(await fn(req, wOwner(req), req.params.id, req.worker.id, req.body || {})); } catch (e) { fail(res, e, `Worker ${path} failed.`); }
});
wroute("heartbeat", async (req, owner, id, worker) => ({ ok: await apps.heartbeat(owner, id, worker) }));
wroute("answers", async (req, owner, id, worker, b) => {
    const a = await apps.leased(owner, id, worker);
    const s = await discovery.settingsOf(owner);
    const r = await fieldAnswers.answerFields(owner, { fields: Array.isArray(b.fields) ? b.fields : [], job: { title: a.title, company: a.company, country: a.country, location: a.location, description: a.posting ? ((await JobPosting.findById(a.posting).select("description").lean()) || {}).description : "" }, overrides: a.overrides, settings: s, ...(Number(b.waitMs) ? { aiBudgetMs: Math.min(210000, Math.max(15000, Number(b.waitMs) - 60000)), longWait: true } : {}) });
    await apps.keepAnswers(a, r.answers);
    // The models try first, in the background; only what they cannot answer is put to you (askNext, at the end of the sweep).
    // The slow ones are parked: the local models answer them in the background while the tablet goes on to the next form.
    if (r.pending.length) { try { li.schedulePendingQuestionSweep(owner); } catch { /* the minute tick retries */ } }
    return r;
});
// The page's buttons, for the model to choose from when the tablet's own rules cannot (utils/jobs/nav.js).
wroute("navigate", async (req, owner, id, worker, b) => {
    await apps.leased(owner, id, worker);
    return require("../utils/jobs/nav").pickButton({ kind: b.kind === "submit" ? "submit" : "open", title: String(b.title || ""), buttons: b.buttons });
});
// A dropdown with no option the tablet's rules can match: the model says which one means the answer (utils/jobs/optionMatch.js).
wroute("match", async (req, owner, id, worker, b) => {
    await apps.leased(owner, id, worker);
    return require("../utils/jobs/optionMatch").pickOption({ label: String(b.label || ""), value: String(b.value || ""), options: b.options });
});
// A code or a CAPTCHA on the form: its picture goes to the Jobs page and your taps and typing come back (utils/jobs/assist.js).
wroute("assist", async (req, owner, id, worker, b) => {
    const a = await apps.leased(owner, id, worker);
    const assist = require("../utils/jobs/assist");
    if (b.end === true) { await assist.end(owner, a._id); return { ok: true }; }
    const r = await assist.fromTablet(owner, a, b);
    if (r.fresh) {
        await apps.log(a._id, "info", "assist", `Waiting for you: ${String(b.kind || "a check").slice(0, 40)} (open the Jobs page)`);
        require("../utils/jobs/telegramApproval").needHelp(owner, a).catch(() => {});
    }
    return { actions: r.actions };
});
wroute("progress", async (req, owner, id, worker, b) => apps.progress(owner, id, worker, b));
wroute("review", async (req, owner, id, worker, b) => {
    const s = await discovery.settingsOf(owner);
    const done = await apps.reachedReview(owner, id, worker, { fields: Array.isArray(b.fields) ? b.fields.slice(0, 150) : [], answerBlockers: Array.isArray(b.answerBlockers) ? b.answerBlockers.slice(0, 40).map(String) : [], missingRequired: Array.isArray(b.missingRequired) ? b.missingRequired.slice(0, 40).map(String) : [], validationErrors: Array.isArray(b.validationErrors) ? b.validationErrors.slice(0, 40).map(String) : [], resumeUploaded: Boolean(b.resumeUploaded), resumeSha: String(b.resumeSha || ""), pendingQuestions: Array.isArray(b.pendingQuestions) ? b.pendingQuestions.slice(0, 40).filter((q) => validId(q.questionId)).map((q) => ({ questionId: new mongoose.Types.ObjectId(q.questionId), text: String(q.text || "").slice(0, 300), kind: String(q.kind || ""), options: (q.options || []).slice(0, 500).map(String), reason: String(q.reason || "").slice(0, 120) })) : [], settings: s, waitMs: Number(b.waitMs) || 0 });
    tablet.kick(owner);   // a parked form frees the tablet: the next one goes out now
    return done;
});
router.get("/jobs/assist", authenticate, async (req, res) => {
    try { res.set("Cache-Control", "no-store").json({ assist: await require("../utils/jobs/assist").current(req.rootUser._id), waiting: await apps.waitingForYou(req.rootUser._id) }); }
    catch (e) { fail(res, e, "Could not load the tablet screen."); }
});
router.post("/jobs/assist/start", authenticate, writeLimiter, async (req, res) => {
    try {
        const started = await apps.startAssist(req.rootUser._id);
        tablet.kick(req.rootUser._id);
        res.json({ ok: true, started });
    } catch (e) { fail(res, e, "Could not start."); }
});
router.post("/jobs/assist/:id", authenticate, idCheck, workerLimiter, async (req, res) => {
    try {
        const ok = await require("../utils/jobs/assist").fromYou(req.rootUser._id, req.params.id, req.body || {});
        res.status(ok ? 200 : 409).json(ok ? { ok: true } : { error: "The tablet is no longer waiting." });
    } catch (e) { fail(res, e, "Could not send that to the tablet."); }
});
router.get("/jobs/worker/applications/:id/approval", workerLimiter, workerAuth, idCheck, async (req, res) => {
    try {
        const a = await JobApplication.findOne({ _id: req.params.id, owner: wOwner(req) }).select("status approval progress.reviewHash lease").lean();
        if (!a) return res.status(404).json({ error: "Unknown application." });
        await apps.heartbeat(wOwner(req), req.params.id, req.worker.id);
        res.json({ status: a.status, approved: Boolean(a.approval && a.approval.approvedAt && a.approval.approvedHash === a.progress.reviewHash), approvedHash: (a.approval && a.approval.approvedHash) || "", reviewHash: a.progress.reviewHash, withdrawn: a.status === "withdrawn" });
    } catch (e) { fail(res, e, "Approval check failed."); }
});
wroute("submit-intent", async (req, owner, id, worker, b) => apps.submitIntent(owner, id, worker, { hash: String(b.hash || ""), auto: b.auto === true }));
wroute("submitted", async (req, owner, id, worker, b) => { const a = await apps.submitted(owner, id, worker, { evidence: b.evidence || {}, confirmed: b.confirmed !== false }); tablet.kick(owner); return { status: a.status }; });
wroute("fail", async (req, owner, id, worker, b) => { const a = await apps.fail(owner, id, worker, { category: String(b.category || "error").slice(0, 40), message: String(b.message || "").slice(0, 400), retry: b.retry === true }); tablet.kick(owner); return { status: a.status }; });
wroute("release", async (req, owner, id, worker, b) => { const a = await apps.release(owner, id, worker, { reason: String(b.reason || "") }); tablet.kick(owner); return { status: a.status }; });
wroute("log", async (req, owner, id, worker, b) => { await apps.leased(owner, id, worker); await apps.log(id, ["info", "warn", "error"].includes(b.level) ? b.level : "info", String(b.step || "worker"), String(b.msg || "")); return { ok: true }; });
router.post("/jobs/worker/preview-answers", workerLimiter, workerAuth, async (req, res) => {
    try {
        const b = req.body || {};
        const s = await discovery.settingsOf(wOwner(req));
        res.json(await fieldAnswers.answerFields(wOwner(req), { fields: Array.isArray(b.fields) ? b.fields : [], job: { title: String(b.job && b.job.title || ""), company: String(b.job && b.job.company || ""), country: String(b.job && b.job.country || ""), location: String(b.job && b.job.location || "") }, settings: s, remember: false }));
    } catch (e) { fail(res, e, "Preview failed."); }
});

module.exports = router;

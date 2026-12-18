const mongoose = require("mongoose");
/**
 * LinkedIn auto-apply (utils/linkedin.js).
 *
 * The website (signed-in owner):
 *   GET    /linkedin                    settings, today's numbers (LinkedIn's and Naukri's counts), the answer bank (?jobs=0: no jobs)
 *   GET    /linkedin/jobs               the jobs table, paged: ?page=&pageSize=&status=&platform=
 *   PUT    /linkedin/settings           { enabled, submit, dailyLimit, gapMin, gapMax, from, to, learnAt, minScore, searches, avoid, profile }
 *   POST   /linkedin/questions/:id      { answer }      answer (or change) a question in the bank
 *   DELETE /linkedin/questions/:id      forget a question
 *   POST   /linkedin/jobs/:id/retry     put a job back in line          POST /linkedin/jobs/:id/skip   never apply to it
 *   POST   /linkedin/learn              run the nightly learning now
 *   POST   /linkedin/search-now         send the next saved search to the tablet at once
 *
 * The tablet (device token), while it works:
 *   POST   /home/agent/linkedin/jobs    { keywords, location, jobs: [{ title, company, location, posted, easyApply, url? }] }
 *   POST   /home/agent/linkedin/answers { jobId, page, fields: [{ label, kind, options, required, value }] }  -> { answers, missing }
 *   POST   /home/agent/linkedin/event   { jobId, step, note }
 */
const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const LiSettings = require("../models/liSettings");
const LiJob = require("../models/liJob");
const LiQuestion = require("../models/liQuestion");
const li = require("../utils/linkedin");
const brain = require("../utils/liBrain");
const automation = require("../utils/homeAutomation");
const homeRouter = require("./home");
const { pageParams, windowOf } = require("../utils/paging");

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });
const agentLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: "Too many requests." });
const agentAuth = (req, res, next) => homeRouter.agentAuth(req, res, next);
const validId = (id) => /^[a-f0-9]{24}$/.test(String(id || ""));
const fail = (res, e, fallback) => { if (!Number.isInteger(e.status)) console.log("[linkedin] request failed:", e && e.message); return res.status(Number.isInteger(e.status) ? e.status : 500).json({ error: Number.isInteger(e.status) ? e.message : fallback }); };
const clampNum = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const okTime = (t) => automation.okTime(t);

const jobOut = (j) => ({ id: String(j._id), platform: j.platform || "linkedin", expMin: j.expMin ?? null, title: j.title, company: j.company, location: j.location, posted: j.posted, search: j.search, url: j.jobUrl || "", score: j.score, scoreWhy: j.scoreWhy, status: j.status, result: j.result, attempts: j.attempts, answers: j.answers || [], events: j.events || [], day: j.day, appliedAt: j.appliedAt || null, createdAt: j.createdAt, updatedAt: j.updatedAt });
/** Each question with the jobs that wait on it (pay lines and link), so "the listed salary range" can be answered. */
async function withJobs(owner, questions) {
    const jobs = new Map((await LiJob.find({ owner, _id: { $in: questions.flatMap((q) => q.jobs || []) } }).select("title company location jobUrl applyUrl about").lean()).map((j) => [String(j._id), j]));
    return questions.map((q) => ({ ...q, about: (q.jobs || []).map((id) => jobs.get(String(id))).filter(Boolean).slice(0, 4).map(jobContext) }));
}

const { jobContext } = require("../utils/jobs/questionContext");
const qOut = (q) => ({ id: String(q._id), text: q.text, kind: q.kind, options: q.options || [], answer: q.answer, source: q.source, aiProvider: q.aiProvider || "", ignoredReason: q.ignoredReason || "", confidence: q.confidence, status: q.status, fact: q.fact, uses: q.uses || 0, sentUses: q.sentUses || 0, askedAt: q.askedAt || null, answeredAt: q.answeredAt || null, jobs: (q.jobs || []).length });

router.get("/linkedin", authenticate, async (req, res) => {
    try {
        const owner = req.rootUser._id;
        // Question cleanup already runs from the scheduled LinkedIn worker. A page read must stay read-only.
        const [s, nk] = await Promise.all([
            li.settingsOf(owner),
            require("../utils/naukri").settingsOf(owner)
        ]);
        const local = automation.localParts(Date.now(), s.timezone);
        // The jobs table is paged: GET /linkedin/jobs. The overview sends only a first page, and none with ?jobs=0 (the website asks that way).
        const [jobs, questions, countRows, today, nkToday, questionRows] = await Promise.all([
            req.query.jobs === "0" ? Promise.resolve([]) : LiJob.find({ owner }).sort({ updatedAt: -1 }).limit(25).lean(),
            req.query.questions === "0" ? Promise.resolve([]) : LiQuestion.find({ owner }).sort({ status: -1, updatedAt: -1 }).limit(500).lean(),
            LiJob.aggregate([{ $match: { owner } }, { $group: { _id: { p: { $cond: [{ $eq: ["$platform", "naukri"] }, "naukri", "linkedin"] }, s: "$status" }, n: { $sum: 1 } } }]),
            LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: local.date, status: { $in: s.submit ? ["applied"] : ["applied", "ready"] } }),
            LiJob.countDocuments({ owner, platform: "naukri", day: local.date, status: { $in: nk.submit ? ["applied"] : ["applied", "ready"] } }),
            LiQuestion.aggregate([
                { $match: { owner } },
                { $group: { _id: { status: "$status", source: "$source" }, n: { $sum: 1 } } }
            ])
        ]);
        const byPlatform = { linkedin: {}, naukri: {} };
        for (const c of countRows) if (c._id && byPlatform[c._id.p]) byPlatform[c._id.p][c._id.s] = c.n;
        const questionStats = { aiAnswered: 0, totalAnswered: 0, ignored: 0, pending: 0 };
        for (const row of questionRows) {
            const status = row._id && row._id.status;
            const source = row._id && row._id.source;
            const n = Number(row.n) || 0;
            if (status === "pending") questionStats.pending += n;
            else if (status === "ignored") questionStats.ignored += n;
            else if (status === "answered") {
                questionStats.totalAnswered += n;
                if (source === "llm" || source === "learned") questionStats.aiAnswered += n;
            }
        }
        // Everything in one place for the page: who answered the questions, what still waits and for which side, and company forms.
        const JobApplication = require("../models/jobApplication");
        const forms = await JobApplication.find({ owner }).select("status pendingQuestions.questionId title company location url updatedAt approval.approvedAt nextAction resumeFileName").lean();
        const askedBy = new Map(forms.flatMap((a) => (a.pendingQuestions || []).map((p) => [String(p.questionId), a.company])));
        const companyCounts = {};
        for (const a of forms) companyCounts[a.status] = (companyCounts[a.status] || 0) + 1;
        const forCompany = new Set(forms.filter((a) => a.status === "needs_input").flatMap((a) => (a.pendingQuestions || []).map((p) => String(p.questionId))));
        const waitingIds = (await LiQuestion.find({ owner, status: "pending" }).select("_id askedAt").lean());
        questionStats.total = questionStats.totalAnswered + questionStats.pending + questionStats.ignored;
        questionStats.byModels = 0; questionStats.bySaved = 0; questionStats.byYou = 0;
        for (const row of questionRows) {
            if (!row._id || row._id.status !== "answered") continue;
            const src = row._id.source;
            questionStats[src === "llm" || src === "learned" ? "byModels" : src === "telegram" || src === "web" ? "byYou" : "bySaved"] += Number(row.n) || 0;
        }
        questionStats.pendingCompany = waitingIds.filter((q) => forCompany.has(String(q._id))).length;
        questionStats.pendingEasyApply = waitingIds.length - questionStats.pendingCompany;
        questionStats.inTelegram = waitingIds.filter((q) => q.askedAt).length;
        const eventLog = require("../utils/eventLog");
        const [errors, manual] = await Promise.all([eventLog.summary(), require("../utils/jobs/manual").manualJobs(owner).catch(() => [])]);
        // The overview's five numbers, from the register of applied roles (from COUNT_FROM on) and what is in line now.
        const jobsDone = require("../utils/jobs/done"), JobDone = require("../models/jobDone");
        // Lifetime numbers (the register keeps every role ever applied to) and today's (India's day).
        const since = { owner };
        const dayStart = new Date(`${new Date(Date.now() + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);
        const todayOf = { owner, at: { $gte: dayStart } };
        const countsSince = (await require("../models/jobAutopilotSettings").findOne({ owner }).select("countsSince").lean())?.countsSince || null;
        const failedFrom = countsSince || new Date(`${new Date(Date.now() + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);
        const failedForms = await JobApplication.countDocuments({ owner, "error.at": { $gte: failedFrom } });
        // How many different companies, and how many applications, on each side (confirmed ones).
        const { normCompany } = require("../utils/jobs/text");
        const reg = await JobDone.find({ owner, confirmed: { $ne: false }, via: { $ne: "refused" } }).select("company via at").lean();
        const spreadOf = (rows) => {
            const easy = rows.filter((r) => ["linkedin", "naukri"].includes(r.via)), portal = rows.filter((r) => !["linkedin", "naukri"].includes(r.via));
            const names = (list) => new Set(list.map((r) => normCompany(r.company)).filter(Boolean)).size;
            return { applications: rows.length, companies: names(rows), easyApplications: easy.length, easyCompanies: names(easy), portalApplications: portal.length, portalCompanies: names(portal) };
        };
        const coverage = { all: spreadOf(reg), recent: spreadOf(reg.filter((r) => r.at >= jobsDone.COUNT_FROM)), from: jobsDone.COUNT_FROM };
        const [easyDone, companyDone, unconfirmed, easyQueue, errorsToday, easyToday, companyToday] = await Promise.all([
            JobDone.countDocuments({ ...since, via: { $in: ["linkedin", "naukri"] } }),
            JobDone.countDocuments({ ...since, via: { $in: ["company", "you"] }, confirmed: { $ne: false } }),   // only what the site confirmed
            JobDone.countDocuments({ ...since, via: { $in: ["company", "you"] }, confirmed: false }),
            LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] }, easyApply: { $ne: false }, score: { $gte: Math.max(0.35, Number(s.minScore) || 0.35) } }),
            eventLog.today(Date.now(), countsSince),
            JobDone.countDocuments({ ...todayOf, via: { $in: ["linkedin", "naukri"] } }),
            JobDone.countDocuments({ ...todayOf, via: { $in: ["company", "you"] }, confirmed: { $ne: false } })
        ]);
        res.json({
            numbers: { total: easyDone + companyDone, easy: easyDone, company: companyDone, today: easyToday + companyToday, easyToday, companyToday, unconfirmed, easyQueue, companyQueue: forms.filter((a) => QUEUE_ORDER.includes(a.status)).length, queueTotal: easyQueue + forms.filter((a) => QUEUE_ORDER.includes(a.status)).length, errors: errorsToday, failedForms, countsSince }, coverage,
            errors, manual,
            asking: (await withJobs(owner, await LiQuestion.find({ owner, status: "pending" }).sort({ updatedAt: -1 }).limit(30).lean())).map((q) => ({ ...qOut(q), about: q.about, from: askedBy.has(String(q._id)) ? `Company site: ${askedBy.get(String(q._id))}` : "LinkedIn Easy Apply" })),
            // Company forms in line, in the order they go to the tablet (what is being filled or waits for your ✅ first).
            companyQueue: forms.filter((a) => QUEUE_ORDER.includes(a.status)).sort((a, b) => QUEUE_ORDER.indexOf(a.status) - QUEUE_ORDER.indexOf(b.status) || new Date(a.updatedAt) - new Date(b.updatedAt))
                .map((a) => ({ id: String(a._id), title: a.title, company: a.company, location: a.location || "", status: a.status, approved: Boolean(a.approval && a.approval.approvedAt), link: /^https:\/\//i.test(a.url || "") ? a.url : "" })),
            // Forms stuck on something only you can do (a field it could not fill): shown in "Waiting for you" with the job link.
            needsInput: forms.filter((a) => a.status === "needs_input").sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
                .map((a) => ({ id: String(a._id), title: a.title, company: a.company, location: a.location || "", note: a.nextAction || "", resume: a.resumeFileName || "", link: /^https:\/\//i.test(a.url || "") ? a.url : "" })),
            company: await require("../utils/jobs/tablet").companyState(owner),
            companyCounts,
            settings: { enabled: s.enabled, submit: s.submit, dailyLimit: s.dailyLimit, gapMin: s.gapMin, gapMax: s.gapMax, from: s.from, to: s.to, learnAt: s.learnAt, minScore: s.minScore, searches: s.searches, avoid: s.avoid, nextAt: s.nextAt, lastLearn: s.lastLearn, lastSearchAt: s.lastSearchAt || null, lastStatus: s.lastStatus || "", lastStatusAt: s.lastStatusAt || null },
            applyAll: { on: Boolean(s.enabled || nk.enabled || (await require("../models/jobAutopilotSettings").findOne({ owner }).select("companyOn").lean() || {}).companyOn) },
            naukri: { enabled: nk.enabled, submit: nk.submit, dailyLimit: nk.dailyLimit, gapMin: nk.gapMin, gapMax: nk.gapMax, from: nk.from, to: nk.to, minScore: nk.minScore, searches: nk.searches, nextAt: nk.nextAt, lastSearchAt: nk.lastSearchAt || null, lastStatus: nk.lastStatus || "", lastStatusAt: nk.lastStatusAt || null, today: nkToday },
            profile: li.profileOf(s),
            // LinkedIn's own numbers (they used to include the Naukri jobs); Naukri's are separate.
            today, counts: byPlatform.linkedin, naukriCounts: byPlatform.naukri,
            questionStats,
            jobs: jobs.map(jobOut), questions: questions.map(qOut)
        });
    } catch (e) { fail(res, e, "Could not load LinkedIn."); }
});

/** Errors and failed forms are counted from now on. Nothing is deleted. */
router.post("/linkedin/counts/reset", authenticate, async (req, res) => {
    try {
        const at = new Date();
        await require("../models/jobAutopilotSettings").updateOne({ owner: req.rootUser._id }, { $set: { countsSince: at } }, { upsert: true });
        res.json({ ok: true, countsSince: at });
    } catch (e) { fail(res, e, "Could not reset the counts."); }
});

/** What is kept so the system gets better, and how much of it. */
router.get("/linkedin/learning", authenticate, async (req, res) => {
    try {
        const owner = req.rootUser._id;
        const fs = require("fs"), path = require("path"), os = require("os");
        let training = 0, trainedFileAt = null;
        try {
            const t = JSON.parse(fs.readFileSync(process.env.LI_TRAIN_FILE || path.join(os.homedir(), "stashr", "li-train.json"), "utf8"));
            training = t.rows.length; trainedFileAt = t.at;
        } catch { /* not written yet */ }
        const FormFailure = require("../models/formFailure");
        const [answered, pending, ignored, register, jobs, lines, failures, chat, places, location] = await Promise.all([
            LiQuestion.countDocuments({ owner, status: "answered" }), LiQuestion.countDocuments({ owner, status: "pending" }), LiQuestion.countDocuments({ owner, status: "ignored" }),
            require("../models/jobDone").countDocuments({ owner }), LiJob.countDocuments({ owner }), require("../models/liLog").countDocuments({ owner }),
            FormFailure.find({ owner, at: { $gte: (await require("../models/jobAutopilotSettings").findOne({ owner }).select("countsSince").lean())?.countsSince || new Date(0) } }).sort({ count: -1 }).limit(8).lean(),
            require("../models/aiLearningExample").countDocuments({ submittedBy: owner, status: "pending" }),
            require("../models/placeSample").countDocuments({ owner }), require("../models/homeTrainLog").countDocuments({ owner })
        ]);
        res.json({
            rows: [
                { name: "Saved form answers", count: answered, note: `${pending} waiting for you, ${ignored} not needed. Used on every new form.` },
                { name: "Your answers exported for model training", count: training, note: "Written every night. No retrain job runs on the Mac, so the model does not learn from them yet." },
                { name: "Roles applied to", count: register, note: "Kept for good, so no role is applied to twice." },
                { name: "Jobs seen on LinkedIn and Naukri", count: jobs, note: "Teaches which titles are worth applying to." },
                { name: "Chat answers waiting for your review", count: chat, note: "Not used until you approve them in AI Manager." },
                { name: "Location points", count: places, note: "Learns your places and routines." },
                { name: "Location decisions", count: location, note: "Kept one year for the location models." },
                { name: "Run log lines", count: lines, note: "What each application did, step by step." }
            ],
            trainedFileAt,
            failures: failures.map((f) => ({ where: f.where, label: f.label, reason: f.reason, count: f.count }))
        });
    } catch (e) { fail(res, e, "Could not load the learning data."); }
});

/** Jobs applied to, newest first, a page at a time: GET /linkedin/applied?type=easy|company&page=1 */
router.get("/linkedin/applied", authenticate, async (req, res) => {
    try {
        const JobDone = require("../models/jobDone");
        const q = { owner: req.rootUser._id, via: { $in: req.query.type === "company" ? ["company", "you"] : ["linkedin", "naukri"] } };
        const w = windowOf(await JobDone.countDocuments(q), pageParams(req.query, { size: 15, max: 100 }));
        const rows = await JobDone.find(q).sort({ at: -1, _id: -1 }).skip(w.skip).limit(w.pageSize).lean();
        // What Gmail has said about each, the furthest step first.
        const ORDER = ["offer", "interview", "assessment", "action", "rejected", "confirmation"];
        const mail = new Map();
        for (const e of await require("../models/liEmailEvent").find({ owner: req.rootUser._id, jobId: { $in: rows.map((d) => d.ref).filter((r) => /^[a-f0-9]{24}$/.test(r)) } }).select("jobId eventType").lean()) {
            const k = String(e.jobId);
            if (!mail.has(k) || ORDER.indexOf(e.eventType) < ORDER.indexOf(mail.get(k))) mail.set(k, e.eventType);
        }
        // How many forms each of these companies has had in all (the whole register, not just this page).
        const { normCompany } = require("../utils/jobs/text");
        const all = new Map();
        for (const d of await JobDone.find({ ...q }).select("company").lean()) all.set(normCompany(d.company), (all.get(normCompany(d.company)) || 0) + 1);
        res.json({ jobs: rows.map((d) => ({ forms: all.get(normCompany(d.company)) || 1, mail: mail.get(d.ref) || "", id: String(d._id), title: d.title, company: d.company, location: d.location, via: d.via, link: d.url, at: d.at, confirmed: d.confirmed })), total: w.total, page: w.page, pages: w.pages });
    } catch (e) { fail(res, e, "Could not load the applied jobs."); }
});

/**
 * Every company applied to, one row each, a page at a time: GET /linkedin/companies?page=1&q=&since=count
 * Companies are grouped by name without legal suffixes ("Acme Pvt. Ltd." and "Acme" are one), and each row lists every form sent to it
 * (role, Easy Apply or company portal, date, confirmed or not, and for a portal form the resume that went with it).
 */
router.get("/linkedin/companies", authenticate, async (req, res) => {
    try {
        const JobDone = require("../models/jobDone"), JobApplication = require("../models/jobApplication");
        const { normCompany } = require("../utils/jobs/text");
        const owner = req.rootUser._id;
        const match = { owner, via: { $in: ["linkedin", "naukri", "company", "you"] } };
        if (req.query.since === "count") match.at = { $gte: require("../utils/jobs/done").COUNT_FROM };
        const q = String(req.query.q || "").trim().slice(0, 80).toLowerCase();
        const all = (await JobDone.find(match).select("company title location via url ref confirmed at").sort({ at: -1 }).lean()).filter((d) => !q || String(d.company || "").toLowerCase().includes(q));
        const groups = new Map();
        for (const d of all) {
            const key = normCompany(d.company) || "(none)";
            if (!groups.has(key)) groups.set(key, { name: String(d.company || "").trim() || "(company not named)", rows: [] });
            groups.get(key).rows.push(d);
        }
        const isEasy = (d) => d.via === "linkedin" || d.via === "naukri", sure = (d) => d.confirmed !== false;
        const list = [...groups.values()].map((g) => ({ name: g.name, rows: g.rows, easy: g.rows.filter(isEasy).length, company: g.rows.filter((d) => !isEasy(d) && sure(d)).length, unconfirmed: g.rows.filter((d) => !isEasy(d) && !sure(d)).length, last: g.rows[0].at }))
            .sort((a, b) => new Date(b.last) - new Date(a.last) || a.name.localeCompare(b.name));
        const totals = { companies: list.length, easy: list.reduce((n, g) => n + g.easy, 0), company: list.reduce((n, g) => n + g.company, 0), unconfirmed: list.reduce((n, g) => n + g.unconfirmed, 0) };
        totals.total = totals.easy + totals.company;
        const w = windowOf(totals.companies, pageParams(req.query, { size: 25, max: 100 }));
        const shown = list.slice(w.skip, w.skip + w.pageSize);
        const ids = shown.flatMap((g) => g.rows).filter((d) => d.via === "company" && /^[a-f0-9]{24}$/.test(d.ref)).map((d) => d.ref);
        const apps = new Map((await JobApplication.find({ owner, _id: { $in: ids } }).select("resumeFileName generatedResume resume status").lean()).map((a) => [String(a._id), a]));
        res.json({
            companies: shown.map((g) => ({
                name: g.name, easy: g.easy, company: g.company, unconfirmed: g.unconfirmed, total: g.easy + g.company, last: g.last,
                roles: [...new Set(g.rows.map((d) => d.title).filter(Boolean))].slice(0, 5),
                forms: g.rows.map((d) => {
                    const a = d.via === "company" ? apps.get(d.ref) : null;
                    return { id: String(d._id), title: d.title, location: d.location, via: d.via, at: d.at, confirmed: d.confirmed !== false, link: d.url,
                        applicationId: a ? String(a._id) : "", resumeFileName: a ? a.resumeFileName || "" : "", resumeTailored: Boolean(a && a.generatedResume), hasResume: Boolean(a && (a.generatedResume || a.resume)) };
                })
            })),
            totals, page: w.page, pages: w.pages
        });
    } catch (e) { fail(res, e, "Could not load the companies."); }
});

const JOB_STATUSES = new Set(["found", "queued", "applying", "acked", "needs_answer", "applied", "ready", "skipped", "external", "failed"]);
/**
 * The jobs table, one page at a time: GET /linkedin/jobs?page=1&pageSize=25&status=all&platform=all
 *   status: all | found (= found + queued, "in line") | needs_answer | applied | ready | failed | skipped | external ...
 *   platform: all | linkedin | naukri
 * -> { jobs, total, page, pages, pageSize }   (a page past the end gives the last page)
 */
router.get("/linkedin/jobs", authenticate, async (req, res) => {
    try {
        const q = { owner: req.rootUser._id };
        const platform = String(req.query.platform || "all");
        if (platform === "naukri") q.platform = "naukri"; else if (platform === "linkedin") q.platform = { $ne: "naukri" };
        const status = String(req.query.status || "all");
        if (status === "found") q.status = { $in: ["found", "queued"] };
        else if (status !== "all") { if (!JOB_STATUSES.has(status)) return res.status(400).json({ error: "Unknown status." }); q.status = status; }
        const total = await LiJob.countDocuments(q);
        const w = windowOf(total, pageParams(req.query, { size: 25, max: 100 }));
        const rows = await LiJob.find(q).sort({ updatedAt: -1, _id: -1 }).skip(w.skip).limit(w.pageSize).lean();
        res.json({ jobs: rows.map(jobOut), total: w.total, page: w.page, pages: w.pages, pageSize: w.pageSize });
    } catch (e) { fail(res, e, "Could not load the jobs."); }
});

// Naukri's own settings (answers, profile and learning are LinkedIn's).
router.put("/naukri/settings", authenticate, async (req, res) => {
    try {
        const b = req.body || {}, set = {};
        for (const k of ["enabled", "submit"]) if (typeof b[k] === "boolean") set[k] = b[k];
        for (const [k, lo, hi] of [["dailyLimit", 0, 100], ["gapMin", 0, 120], ["gapMax", 0, 240], ["minScore", 0, 1]]) if (b[k] !== undefined && Number.isFinite(Number(b[k]))) set[k] = Math.min(hi, Math.max(lo, Number(b[k])));
        for (const k of ["from", "to"]) if (typeof b[k] === "string" && /^\d{1,2}:\d{2}$/.test(b[k])) set[k] = b[k];
        // One job role per search, as for LinkedIn: a combined "A" OR "B" query is split here.
        if (Array.isArray(b.searches)) set.searches = li.splitSearches(b.searches.slice(0, 60).filter((x) => x && typeof x.keywords === "string" && x.keywords.trim()).map((x) => ({ keywords: x.keywords.trim().slice(0, 600), location: String(x.location || "").trim().slice(0, 80), on: x.on !== false }))).slice(0, 60);
        if (set.from || set.to) {
            const why = await require("../utils/dayWindows").clashAfter(req.rootUser._id, { naukri: { from: set.from, to: set.to } });
            if (why) return res.status(400).json({ error: why });
        }
        const NkSettings = require("../models/nkSettings");
        const before = await require("../utils/naukri").settingsOf(req.rootUser._id);
        await NkSettings.updateOne({ owner: req.rootUser._id }, { $set: set });
        if (set.submit === true && !before.submit) await LiJob.updateMany({ owner: req.rootUser._id, platform: "naukri", status: "ready" }, { $set: { status: "queued", attempts: 0 }, $push: { events: { at: new Date(), step: "requeued", note: "Really apply switched on: back in line to be applied for real" } } });
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not save the Naukri settings."); }
});

// The run log: one job's lines (both sides, in order), or what happened over the last days.
router.get("/linkedin/logs", authenticate, async (req, res) => {
    try {
        const owner = req.rootUser._id;
        const q = { owner };
        if (req.query.job && validId(req.query.job)) q.job = req.query.job;
        const Log = require("../models/liLog");
        const out = (r) => ({ at: r.at, src: r.src, level: r.level, step: r.step, msg: r.msg, data: r.data, job: r.job });
        // ?page=N pages through the whole log (newest first); without it the old call, ?limit= up to 2000 lines, still works.
        if (req.query.page !== undefined) {
            if (req.query.src === "server" || req.query.src === "tablet") q.src = req.query.src;
            if (req.query.problems === "1") q.level = { $ne: "info" };
            const total = await Log.countDocuments(q);
            const w = windowOf(total, pageParams(req.query, { size: 100, max: 500 }));
            const rows = await Log.find(q).sort({ at: q.job ? 1 : -1, _id: q.job ? 1 : -1 }).skip(w.skip).limit(w.pageSize).lean();
            return res.json({ lines: rows.map(out), total: w.total, page: w.page, pages: w.pages, pageSize: w.pageSize });
        }
        const limit = Math.min(2000, Math.max(1, Number(req.query.limit) || 400));
        const rows = await Log.find(q).sort({ at: q.job ? 1 : -1 }).limit(limit).lean();
        res.json({ lines: rows.map(out) });
    } catch (e) { fail(res, e, "Could not read the log."); }
});
router.get("/linkedin/logs/summary", authenticate, async (req, res) => {
    try { res.json(await li.logSummary(req.rootUser._id, Math.min(60, Math.max(1, Number(req.query.days) || 7)))); } catch (e) { fail(res, e, "Could not sum up the log."); }
});

/**
 * One switch for all applying: PUT /jobs/apply-all { on }. Off stops Naukri, LinkedIn Easy Apply and company forms at once: nothing new is
 * sent to the tablet, what waits in the tablet's queue is taken back, and a run in progress applies to nothing more (its next job is refused).
 * On switches the three back on.
 */
const APPLY_COMMANDS = ["nk_search", "nk_apply", "li_search", "li_apply", "job_apply"];
router.put("/jobs/apply-all", authenticate, writeLimiter, async (req, res) => {
    try {
        if (typeof (req.body || {}).on !== "boolean") return res.status(400).json({ error: "Say on: true or false." });
        const owner = req.rootUser._id, on = req.body.on;
        await Promise.all([
            require("../models/liSettings").updateOne({ owner }, { $set: { enabled: on } }),
            require("../models/nkSettings").updateOne({ owner }, { $set: { enabled: on } }),
            require("../models/jobAutopilotSettings").updateOne({ owner }, { $set: { companyOn: on } }, { upsert: true })
        ]);
        let taken = 0;
        if (!on) {
            const HomeDevice = require("../models/homeDevice");
            for (const d of await HomeDevice.find({ owner, kind: "hub" }).select("commands").lean()) {
                const n = (d.commands || []).filter((c) => c.status === "pending" && APPLY_COMMANDS.includes(c.type)).length;
                if (!n) continue;
                await HomeDevice.updateOne({ _id: d._id }, { $pull: { commands: { status: "pending", type: { $in: APPLY_COMMANDS } } } });
                taken += n;
            }
        }
        res.json({ ok: true, on, taken });
    } catch (e) { fail(res, e, "Could not switch applying."); }
});

// Company career sites: your on/off switch and how many may be sent in a day (1 to 100).
const QUEUE_ORDER = ["submitting", "filling", "awaiting_approval", "ready_to_apply"];

router.put("/linkedin/company-settings", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {}, set = {};
        if (typeof b.on === "boolean") set.companyOn = b.on;
        if (b.dailyLimit !== undefined) set.companyDailyLimit = clampNum(b.dailyLimit, 1, 100, 100);
        for (const [k, to] of [["from", "companyFrom"], ["to", "companyTo"]]) if (/^([01]\d|2[0-3]):[0-5]\d$/.test(b[k] || "")) set[to] = b[k];
        if (set.companyFrom || set.companyTo) {
            const why = await require("../utils/dayWindows").clashAfter(req.rootUser._id, { company: { from: set.companyFrom, to: set.companyTo } });
            if (why) return res.status(400).json({ error: why });
        }
        for (const k of ["ratioCompany", "ratioEasy"]) if (b[k] !== undefined) set[k] = clampNum(b[k], 1, 20, 1);
        if (typeof b.autoConsent === "boolean") set.autoAcceptPrivacyConsent = b.autoConsent;
        if (typeof b.autoSubmit === "boolean") Object.assign(set, { mode: b.autoSubmit ? "auto" : "assisted", autoSubmitEnabled: b.autoSubmit });
        await require("../models/jobAutopilotSettings").updateOne({ owner: req.rootUser._id }, { $set: set }, { upsert: true });
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not save the company settings."); }
});

router.put("/linkedin/settings", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {}, set = {};
        for (const k of ["enabled", "submit"]) if (typeof b[k] === "boolean") set[k] = b[k];
        if (b.dailyLimit !== undefined) set.dailyLimit = clampNum(b.dailyLimit, 1, 50, 15);
        if (b.gapMin !== undefined) set.gapMin = clampNum(b.gapMin, 1, 120, 2);
        if (b.gapMax !== undefined) set.gapMax = clampNum(b.gapMax, 1, 240, 6);
        if (set.gapMin !== undefined && set.gapMax !== undefined && set.gapMax < set.gapMin) set.gapMax = set.gapMin;
        if (b.minScore !== undefined) set.minScore = clampNum(b.minScore, 0, 1, 0.25);
        for (const k of ["from", "to", "learnAt"]) if (b[k] !== undefined) { if (!okTime(b[k])) return res.status(400).json({ error: `${k} must be a time like 09:30.` }); set[k] = b[k]; }
        if (set.from || set.to) {
            const why = await require("../utils/dayWindows").clashAfter(req.rootUser._id, { easy: { from: set.from, to: set.to } });
            if (why) return res.status(400).json({ error: why });
        }
        // One job role per search: a combined "A" OR "B" query is split here, so it never reaches LinkedIn as one long query.
        if (Array.isArray(b.searches)) set.searches = li.splitSearches(b.searches.slice(0, 60).filter((x) => x && typeof x === "object").map((x) => ({ keywords: String(x.keywords || "").trim().slice(0, 600), location: String(x.location || "").trim().slice(0, 80), on: x.on !== false }))).slice(0, 60);
        if (Array.isArray(b.avoid)) set.avoid = b.avoid.slice(0, 40).map((w) => String(w).trim().toLowerCase().slice(0, 40)).filter(Boolean);
        if (b.profile && typeof b.profile === "object" && !Array.isArray(b.profile)) {
            for (const [k, v] of Object.entries(b.profile)) {
                if (!/^[a-zA-Z0-9]{1,40}$/.test(k) || k === "skillYears") continue;
                if (v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 1500)) set[`profile.${k}`] = v;
            }
            if (b.profile.skillYears && typeof b.profile.skillYears === "object") for (const [k, v] of Object.entries(b.profile.skillYears)) if (/^[a-z0-9 +#-]{1,40}$/.test(k) && Number.isFinite(Number(v))) set[`profile.skillYears.${k}`] = Number(v);
        }
        await li.settingsOf(req.rootUser._id);
        await LiSettings.updateOne({ owner: req.rootUser._id, profile: null }, { $set: { profile: {} } });
        const before = await LiSettings.findOne({ owner: req.rootUser._id }).select("submit").lean();
        await LiSettings.updateOne({ owner: req.rootUser._id }, { $set: set });
        // Switching on real sending: the jobs a dry run filled completely go back in line first, to be sent for real.
        if (set.submit === true && !(before && before.submit)) {
            await LiJob.updateMany({ owner: req.rootUser._id, status: "ready" }, { $set: { status: "queued", attempts: 0 }, $push: { events: { at: new Date(), step: "requeued", note: "Really submit switched on: back in line to be sent for real" } } });
        }
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not save the settings."); }
});

// A suggested answer for a story question. It is shown in the box; nothing is saved until you send it.
router.post("/linkedin/questions/:id/draft", authenticate, writeLimiter, async (req, res) => {
    try {
        const owner = req.rootUser._id;
        const q = await LiQuestion.findOne({ _id: req.params.id, owner }).lean();
        if (!q) return res.status(404).json({ error: "Unknown question." });
        const told = await require("../utils/liBrain").story(q.text, li.profileOf(await li.settingsOf(owner)));
        const text = told && told.answer;
        res.json({ draft: text || "" });   // no grounded draft: the box stays empty, which is not a failure
    } catch (e) { fail(res, e, "Could not write a draft."); }
});

router.post("/linkedin/questions/:id/suggest", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(400).json({ error: "Bad id." });
        const owner = req.rootUser._id;
        const [question, settings, bank] = await Promise.all([
            LiQuestion.findOne({ _id: req.params.id, owner }).lean(),
            li.settingsOf(owner),
            LiQuestion.find({ owner, status: "answered" }).select("text norm kind options answer source confidence").lean()
        ]);
        if (!question) return res.status(404).json({ error: "No such question." });
        // Always use the merged resume profile (defaults + the facts saved from your resume), not only the sparse overrides.
        const profile = li.profileOf(settings);
        const field = { label: question.text, kind: question.kind, options: question.options || [], required: true, value: "" };
        // Prefer the configured cloud/Groq pool for a quick answer. If it has no confident answer, use the trained local model,
        // which can see the complete private resume profile. liBrain rejects personal/sensitive questions and UNKNOWN guesses.
        let suggestion = await brain.askModel(field, profile, bank, { local: false });
        if (!suggestion && question.suggestion) suggestion = { answer: question.suggestion, provider: "local" };
        if (!suggestion) {
            const localAnswer = await brain.suggest(field, profile, bank).catch(() => null);
            if (localAnswer) suggestion = { answer: localAnswer, provider: "local" };
        }
        if (!suggestion || !suggestion.answer) return res.status(200).json({ ok: true, suggestion: null, reason: "No confident answer from the resume, Groq or the trained model. Personal/sensitive questions are never guessed." });
        res.json({ ok: true, suggestion: suggestion.answer, provider: suggestion.provider, basedOn: "resume and saved answer bank", reviewRequired: true });
    } catch (e) { fail(res, e, "Could not generate an answer suggestion."); }
});

router.post("/linkedin/questions/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(400).json({ error: "Bad id." });
        const before = await LiQuestion.findOne({ _id: req.params.id, owner: req.rootUser._id }).select("tgMessageId").lean();
        const r = await brain.teach(req.rootUser._id, req.params.id, (req.body || {}).answer, "web");
        if (!r) return res.status(404).json({ error: "No such question." });
        if (r.error) return res.status(400).json({ error: r.error });
        await li.clearQuestionMessage(req.rootUser._id, before ? { _id: before._id, tgMessageId: before.tgMessageId } : null);
        if (r.question.fact) await li.setFacts(req.rootUser._id, { [r.question.fact]: r.question.answer });
        for (const o of r.also || []) await li.clearQuestionMessage(req.rootUser._id, o);
        const released = await li.releaseAnswered(req.rootUser._id);
        li.askNext(req.rootUser._id).catch(() => {});
        res.json({ ok: true, released });
    } catch (e) { fail(res, e, "Could not save the answer."); }
});

router.delete("/linkedin/questions/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(400).json({ error: "Bad id." });
        await LiQuestion.deleteOne({ _id: req.params.id, owner: req.rootUser._id });
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not delete it."); }
});

for (const [path, status, step, note] of [["retry", "queued", "retry", "Put back in line from the website"], ["skip", "skipped", "skipped", "Skipped from the website"]]) {
    router.post(`/linkedin/jobs/:id/${path}`, authenticate, writeLimiter, async (req, res) => {
        try {
            if (!validId(req.params.id)) return res.status(400).json({ error: "Bad id." });
            const r = await LiJob.updateOne({ _id: req.params.id, owner: req.rootUser._id, status: { $ne: "applying" } }, { $set: { status, ...(status === "queued" ? { attempts: 0, waitingFor: [] } : {}) }, $push: { events: { $each: [{ at: new Date(), step, note }], $slice: -80 } } });
            if (!r.matchedCount) return res.status(409).json({ error: "It is being applied to right now, or it does not exist." });
            res.json({ ok: true });
        } catch (e) { fail(res, e, "Could not change the job."); }
    });
}

// Jobs that send you to the company's own website (LinkedIn "Apply on company website", Naukri company-site jobs): one list to
// apply from yourself. A job without a saved company link opens its LinkedIn / Naukri search instead.
const careerLink = (j) => {
    if (j.applyUrl) return j.applyUrl;
    if (String(j.key || "").startsWith("career:")) return String(j.key).slice(7);
    if (j.jobUrl) return j.jobUrl;
    const q = encodeURIComponent(`${j.title || ""} ${j.company || ""}`.trim());
    return j.platform === "naukri" ? `https://www.naukri.com/${q.replace(/%20/g, "-")}-jobs` : `https://www.linkedin.com/jobs/search/?keywords=${q}`;
};
router.get("/linkedin/external", authenticate, async (req, res) => {
    try {
        // The open list: every external job plus saved career-site links not yet applied to or hidden. ?show=all adds those too.
        const companySite = { $or: [{ status: "external" }, { key: /^career:/ }] };
        const open = req.query.show === "all" ? {} : { status: { $nin: ["applied", "skipped"] } };
        const jobs = await LiJob.find({ owner: req.rootUser._id, ...companySite, ...open })
            .sort({ updatedAt: -1 }).limit(300).select("title company location platform posted status result key applyUrl jobUrl updatedAt createdAt").lean();
        res.json({ jobs: jobs.map((j) => ({ id: String(j._id), title: j.title, company: j.company, location: j.location, platform: String(j.key || "").startsWith("career:") ? "company site" : j.platform, posted: j.posted, status: j.status, link: careerLink(j), direct: Boolean(j.applyUrl || String(j.key || "").startsWith("career:")), updatedAt: j.updatedAt })) });
    } catch (e) { fail(res, e, "Could not load the company-site jobs."); }
});
router.post("/linkedin/external/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        const action = (req.body || {}).action;
        if (!mongoose.isValidObjectId(req.params.id) || !["applied", "hide", "restore"].includes(action)) return res.status(400).json({ error: "Invalid request." });
        const set = action === "applied" ? { status: "applied", result: "applied: by you on the company site", appliedAt: new Date() } : action === "hide" ? { status: "skipped", result: "hidden by you" } : { status: "external", result: "" };
        const j = await LiJob.findOneAndUpdate({ _id: req.params.id, owner: req.rootUser._id }, { $set: set, $push: { events: { $each: [{ at: new Date(), step: "company_site", note: set.result || "back in the list" }], $slice: -80 } } }, { returnDocument: "after" });
        if (!j) return res.status(404).json({ error: "Job not found." });
        if (action === "applied") await require("../utils/jobs/done").remember(req.rootUser._id, { company: j.company, title: j.title, location: j.location, via: "you", url: j.applyUrl || j.jobUrl, ref: j._id });
        res.json({ ok: true, status: j.status });
    } catch (e) { fail(res, e, "Could not update the job."); }
});

router.post("/linkedin/search-now", authenticate, writeLimiter, async (req, res) => {
    try { res.json({ ok: true, ...(await li.searchNow(req.rootUser._id)) }); } catch (e) { fail(res, e, "Could not start the search."); }
});
router.post("/linkedin/learn", authenticate, writeLimiter, async (req, res) => {
    try { res.json({ ok: true, learned: await li.learn(req.rootUser._id) }); } catch (e) { fail(res, e, "Could not run the learning."); }
});

/* ---------------- the tablet ---------------- */

router.post("/home/agent/linkedin/jobs", agentLimiter, agentAuth, async (req, res) => {
    try { res.json(await li.saveFound(req.device.owner, { ...(req.body || {}), source: "tablet" })); } catch (e) { fail(res, e, "Could not save the jobs."); }
});
// Easy Apply from the search: is this open job one to apply to, and what became of it.
router.post("/home/agent/linkedin/consider", agentLimiter, agentAuth, async (req, res) => {
    try { res.json(await li.consider(req.device.owner, req.body || {})); } catch (e) { fail(res, e, "Could not check the job."); }
});
router.post("/home/agent/linkedin/outcome", agentLimiter, agentAuth, async (req, res) => {
    try { res.json({ ok: await li.outcome(req.device.owner, req.body || {}) }); } catch (e) { fail(res, e, "Could not keep the result."); }
});
// The tablet's detailed lines for one run (sent at its end).
router.post("/home/agent/linkedin/log", agentLimiter, agentAuth, async (req, res) => {
    try { res.json({ kept: await li.tabletLog(req.device.owner, (req.body || {}).jobId, (req.body || {}).lines) }); } catch (e) { fail(res, e, "Could not keep the log."); }
});

router.post("/home/agent/linkedin/answers", agentLimiter, agentAuth, async (req, res) => {
    try {
        const b = req.body || {};
        if (!validId(b.jobId)) return res.status(400).json({ error: "Bad job id." });
        res.json(await li.answerPage(req.device.owner, b.jobId, { page: String(b.page || "").slice(0, 60), fields: Array.isArray(b.fields) ? b.fields : [], waitMs: b.waitMs }));
    } catch (e) { fail(res, e, "Could not answer the form."); }
});
router.post("/home/agent/linkedin/event", agentLimiter, agentAuth, async (req, res) => {
    try { const b = req.body || {}; res.json({ ok: await li.tabletEvent(req.device.owner, b.jobId, { step: String(b.step || "").slice(0, 40), note: String(b.note || "").slice(0, 300) }) }); }
    catch (e) { fail(res, e, "Could not save the step."); }
});

module.exports = router;

/*
 * The friend's jobs system (flag "yashasvi"): his page /jobs/apply and his tablet. Same server, same database, his own
 * `yashasvi_*` collections (utils/tenant). Everything here runs inside asFriend().
 *
 *   POST /api/friend/login | /password          GET  /api/friend/me
 *   POST /api/friend/resume | /profile | /roles | /settings | /pair-code
 *   POST /api/friend/questions/:id              (his answer; kept and used again)
 *   POST /api/friend/admin/reset                (admin: a new first password for him)
 */
const express = require("express");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const rateLimit = require("../middlewares/rateLimit");
const tenant = require("../utils/tenant");
const Account = require("../models/friendAccount");
const LiSettings = require("../models/liSettings");
const LiJob = require("../models/liJob");
const LiQuestion = require("../models/liQuestion");
const JobDone = require("../models/jobDone");
const HomeDevice = require("../models/homeDevice");
const JobAutopilotSettings = require("../models/jobAutopilotSettings");
const CandidateResume = require("../models/candidateResume");
const home = require("../utils/home");

const JobApplication = require("../models/jobApplication");
const router = express.Router();
const small = express.json({ limit: "200kb" });
const big = express.json({ limit: "8mb" });         // the resume, as base64
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: "Too many tries. Wait a few minutes." });
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, message: "Too many changes. Slow down." });
const secret = () => crypto.createHash("sha256").update(`friend-session:${process.env.SECRET_KEY || process.env.MONGO_URL || ""}`).digest("hex");
const fail = (res, e, msg) => { console.log("[friend]", e.message); return res.status(e.status || 500).json({ error: e.status ? e.message : msg }); };
const str = (v, n) => String(v === undefined || v === null ? "" : v).trim().slice(0, n);

// The basic questions asked on the page; each is one profile fact used to fill forms.
const BASICS = [
    ["firstName", "First name", "text"], ["lastName", "Last name", "text"], ["email", "Email", "text"], ["phone", "Mobile number (10 digits)", "text"],
    ["city", "City you live in", "text"], ["state", "State", "text"], ["totalExperienceYears", "Total experience in years (internships included)", "number"],
    ["currentCompany", "Current company", "text"], ["currentTitle", "Current job title", "text"], ["currentCtcAnnual", "Current CTC per year (₹)", "number"],
    ["expectedCtcAnnual", "Expected CTC per year (₹)", "number"], ["noticePeriodDays", "Notice period in days", "number"],
    ["canJoinImmediately", "Can you join immediately?", "yesno"], ["willingToRelocate", "Willing to relocate?", "yesno"],
    ["openToOnsite", "Open to work from office?", "yesno"], ["openToRemote", "Open to remote?", "yesno"],
    ["authorisedToWorkInIndia", "Authorised to work in India?", "yesno"], ["needsSponsorship", "Need visa sponsorship in India?", "yesno"],
    ["degree", "Degree", "text"], ["university", "College / university", "text"], ["graduationYear", "Graduation year", "number"], ["cgpa", "CGPA", "number"],
    ["linkedin", "LinkedIn profile link", "text"], ["github", "GitHub link", "text"], ["portfolio", "Portfolio link", "text"],
    ["gender", "Gender", "text"], ["birthDate", "Date of birth (YYYY-MM-DD)", "text"], ["hasDisability", "Do you have a disability?", "yesno"],
    ["isVeteran", "Are you a military veteran?", "yesno"], ["hasCriminalRecord", "Any criminal record?", "yesno"],
    // What job forms ask that a resume does not say. All optional; the more are filled, the fewer questions come later.
    ["fullTimeExperienceYears", "Full-time experience in years (without internships)", "number"], ["skillExperience", "Years with each main skill, e.g. Python 2, React 1, SQL 2", "text"],
    ["currentlyEmployed", "Are you working right now?", "yesno"], ["servingNotice", "Are you serving a notice period now?", "yesno"],
    ["lastWorkingDay", "Last working day, if serving notice (YYYY-MM-DD)", "text"], ["noticeNegotiable", "Can the notice period be shortened or bought out?", "yesno"],
    ["offerInHand", "Do you have another offer in hand? (give CTC if yes)", "text"], ["currentCtcMonthly", "Current pay per month (₹)", "number"],
    ["minimumCtcAnnual", "Lowest CTC per year you would accept (₹)", "number"], ["highestEducation", "Highest education (e.g. B.Tech)", "text"],
    ["class12Percent", "Class 12 percentage", "number"], ["class10Percent", "Class 10 percentage", "number"],
    ["activeBacklogs", "Any active backlogs?", "yesno"], ["educationGap", "Any gap in education or work? Why?", "text"],
    ["headline", "One-line headline (e.g. Backend developer, Python and Node)", "text"], ["projectUrl", "Best project link", "text"],
    ["bestProject", "Your best project: what you built and how", "text"], ["achievement", "An achievement you are proud of", "text"],
    ["strengths", "Your main strengths", "text"], ["reasonForChange", "Why are you looking for a new job?", "text"],
    ["careerGoal", "Where do you want to be in a few years?", "text"], ["motivation", "What matters most to you in a job?", "text"],
    ["languages", "Languages you speak, with level", "text"], ["englishLevel", "English level (basic / professional / fluent)", "text"],
    ["preferredLocations", "Preferred work cities", "text"], ["openToHybrid", "Open to hybrid work?", "yesno"],
    ["nightShifts", "Willing to work night or rotational shifts?", "yesno"], ["weekendWork", "Willing to work some weekends?", "yesno"],
    ["travel", "Willing to travel for work?", "yesno"], ["relocateAbroad", "Willing to move abroad?", "yesno"],
    ["needsSponsorshipAbroad", "Need visa sponsorship to work abroad?", "yesno"], ["passport", "Do you have a valid passport?", "yesno"],
    ["nationality", "Nationality", "text"], ["currentAddress", "Current address", "text"], ["pincode", "PIN code", "text"],
    ["ownLaptop", "Do you have your own laptop and internet?", "yesno"], ["drivingLicence", "Do you have a driving licence?", "yesno"],
    ["teamManaged", "Have you managed people? Team size", "text"], ["ageAbove18", "Are you 18 or older?", "yesno"],
    ["interviewAvailability", "When can you take interviews?", "text"], ["certificationsText", "Certifications you hold", "text"]
];

const MORE_FACTS = /^(lastWorkingDay|noticeNegotiable|offerInHand|minimumCtcAnnual|activeBacklogs|educationGap|bestProject|achievement|strengths|reasonForChange|careerGoal|motivation|englishLevel|preferredLocations|nightShifts|weekendWork|travel|relocateAbroad|needsSponsorshipAbroad|passport|ownLaptop|drivingLicence|teamManaged|ageAbove18|interviewAvailability)$/;

const { jobContext } = require("../utils/jobs/questionContext");

const sign = (a) => jwt.sign({ id: String(a._id), v: a.version }, secret(), { expiresIn: "7d" });
async function auth(req, res, next) {
    try {
        const t = /^Bearer (.+)$/.exec(req.headers.authorization || "");
        const p = t && jwt.verify(t[1], secret());
        const a = p && await Account.findById(p.id);
        if (!a || a.version !== p.v) return res.status(401).json({ error: "Sign in again." });
        req.account = a;
        next();
    } catch { return res.status(401).json({ error: "Sign in again." }); }
}
/** Only him, and only once his own password is set: the admin login never sees his questions or resume. */
function ownData(req, res, next) {
    if (req.account.role !== "friend") return res.status(403).json({ error: "This belongs to the applicant's own login." });
    if (req.account.mustChange) return res.status(403).json({ error: "Set your own password first." });
    tenant.as(req.account.username, next);
}

router.post("/friend/login", loginLimiter, small, async (req, res) => {
    try {
        const a = await Account.findOne({ username: str((req.body || {}).username, 40) });
        if (!a || !await bcrypt.compare(String((req.body || {}).password || ""), a.passHash)) return res.status(401).json({ error: "Wrong name or password." });
        res.json({ token: sign(a), role: a.role, mustChange: a.mustChange, username: a.username });
    } catch (e) { fail(res, e, "Could not sign in."); }
});

router.post("/friend/password", loginLimiter, small, auth, async (req, res) => {
    try {
        if (req.account.role !== "friend") return res.status(403).json({ error: "The admin password is not changed here." });
        const { current, password } = req.body || {};
        if (!await bcrypt.compare(String(current || ""), req.account.passHash)) return res.status(400).json({ error: "The current password is wrong." });
        if (String(password || "").length < 8 || password === current) return res.status(400).json({ error: "Use a new password of at least 8 characters." });
        req.account.passHash = await bcrypt.hash(String(password), 10);
        req.account.mustChange = false;
        req.account.version += 1;
        await req.account.save();
        res.json({ token: sign(req.account), role: req.account.role, mustChange: false, username: req.account.username });
    } catch (e) { fail(res, e, "Could not change the password."); }
});

/** His settings, made on first use: applying switched off until he has a resume, roles and a tablet. */
async function settingsFor(owner) {
    await LiSettings.updateOne({ owner }, { $setOnInsert: { owner, enabled: false, submit: true, easyBrowse: true, tabletSearch: false, searches: [], searchesVersion: 7, dailyLimit: 30, from: "09:00", to: "21:00", gapMin: 1, gapMax: 3, profile: { flag: tenant.current() } } }, { upsert: true });
    await JobAutopilotSettings.updateOne({ owner }, { $setOnInsert: { owner, companyOn: true, companyFrom: "09:00", companyTo: "21:00", "discovery.enabled": false } }, { upsert: true });
    // His company forms are always submitted by themselves (no switch); the checks on what is filled still apply.
    await JobAutopilotSettings.updateOne({ owner, $or: [{ mode: { $ne: "auto" } }, { autoSubmitEnabled: { $ne: true } }] }, { $set: { mode: "auto", autoSubmitEnabled: true } });
    return LiSettings.findOne({ owner }).lean();
}

async function counts(owner, since) {
    const q = since ? { owner, at: { $gte: since } } : { owner };
    const [easy, company] = await Promise.all([
        JobDone.countDocuments({ ...q, via: { $in: ["linkedin", "naukri"] } }),
        JobDone.countDocuments({ ...q, via: { $in: ["company", "you"] }, confirmed: { $ne: false } })
    ]);
    return { easy, company, total: easy + company };
}

async function view(owner) {
    const s = await settingsFor(owner);
    const co = await JobAutopilotSettings.findOne({ owner }).lean();
    const midnight = new Date(Math.floor((Date.now() + 19800000) / 86400000) * 86400000 - 19800000);   // today in India
    const asked = await LiQuestion.find({ owner, status: "pending" }).sort({ updatedAt: -1 }).limit(50).lean();
    const jobs = new Map((await LiJob.find({ owner, _id: { $in: asked.flatMap((q) => q.jobs || []) } }).select("title company location jobUrl applyUrl about").lean()).map((j) => [String(j._id), j]));
    const resume = await CandidateResume.findOne({ owner, primary: true }).lean();
    const tablet = await HomeDevice.findOne({ owner, kind: "hub" }).lean();
    const profile = s.profile || {};
    return {
        counts: { today: await counts(owner, midnight), lifetime: await counts(owner) },
        questions: asked.map((q) => ({ id: String(q._id), text: q.text, kind: q.kind, options: q.options || [], suggestion: q.suggestion || "",
            jobs: (q.jobs || []).map((id) => jobs.get(String(id))).filter(Boolean).slice(0, 4).map(jobContext) })),
        basics: BASICS.map(([key, label, kind]) => ({ key, label, kind, value: profile[key] === undefined || profile[key] === null ? "" : profile[key] })),
        waiting: (await JobApplication.find({ owner, status: "awaiting_approval", "approval.approvedAt": null }).sort({ updatedAt: -1 }).limit(20).lean())
            .map((a) => ({ id: String(a._id), company: a.company, title: a.title, location: a.location || "", url: a.applyUrl || a.url, hash: (a.progress || {}).reviewHash || "" })),
        resume: resume ? { fileName: resume.fileName, skills: (((resume.parsed || {}).skills || {}).listed || []).slice(0, 40), at: resume.createdAt } : null,
        roles: (s.searches || []).filter((x) => x.on !== false).map((x) => x.keywords),
        suggestedRoles: profile.suggestedRoles || [],
        settings: { enabled: s.enabled, from: s.from, to: s.to, dailyLimit: s.dailyLimit, lastStatus: s.lastStatus || "" },
        tablet: tablet ? { name: tablet.name, online: home.isOnline(tablet, Date.now()) } : null,
        test: await require("../utils/linkedin").testView(owner)
    };
}

router.get("/friend/me", auth, async (req, res) => {
    try {
        const a = req.account, base = { username: a.username, role: a.role, mustChange: a.mustChange };
        if (a.role === "admin") {
            const applicants = [];
            for (const him of await Account.find({ role: "friend" }).sort({ username: 1 })) {
                applicants.push({ username: him.username, ...(await tenant.as(him.username, async () => ({ counts: { today: await counts(him._id, new Date(Math.floor((Date.now() + 19800000) / 86400000) * 86400000 - 19800000)), lifetime: await counts(him._id) } }))) });
            }
            return res.json({ ...base, applicants });
        }
        if (a.mustChange) return res.json(base);
        res.json({ ...base, ...(await tenant.as(a.username, () => view(a._id))) });
    } catch (e) { fail(res, e, "Could not read your page."); }
});

/** The admin adds another applicant: their own tables, their own profile from their resume and answers. */
router.post("/friend/admin/users", writeLimiter, small, auth, async (req, res) => {
    try {
        if (req.account.role !== "admin") return res.status(403).json({ error: "Admin only." });
        const username = str((req.body || {}).username, 30).toLowerCase(), password = String((req.body || {}).password || "");
        if (!/^[a-z0-9]{2,30}$/.test(username)) return res.status(400).json({ error: "User name: 2 to 30 small letters or numbers." });
        if (password.length < 8) return res.status(400).json({ error: "Use a password of at least 8 characters." });
        if (await Account.exists({ username: new RegExp(`^${username}$`, "i") })) return res.status(409).json({ error: "That name is taken." });
        await Account.create({ username, passHash: await bcrypt.hash(password, 10), role: "friend", mustChange: true });
        res.status(201).json({ ok: true });
    } catch (e) { fail(res, e, "Could not add the user."); }
});

router.post("/friend/admin/reset", writeLimiter, small, auth, async (req, res) => {
    try {
        if (req.account.role !== "admin") return res.status(403).json({ error: "Admin only." });
        const password = String((req.body || {}).password || "");
        if (password.length < 8) return res.status(400).json({ error: "Use at least 8 characters." });
        const username = str((req.body || {}).username, 30);
        await Account.updateOne({ role: "friend", username }, { $set: { passHash: await bcrypt.hash(password, 10), mustChange: true }, $inc: { version: 1 } });
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not reset."); }
});

/** Job roles that fit a resume: the models' list, else what the resume itself says. */
async function suggestRoles(parsed, text) {
    const fallback = [...new Set([...(parsed.experience || []).map((e) => e.title), parsed.headline].filter(Boolean).map((x) => String(x).slice(0, 60)))];
    try {
        const r = await require("../utils/aiAssistant").complete(
            "From this resume, list 8 job titles this person should search for. Reply as JSON: {\"roles\": [\"...\"]}. Only titles the resume supports.",
            String(text).slice(0, 6000), { maxTokens: 300, consumer: "linkedin", only: "local" });   // the resume text holds name, phone, e-mail: never a cloud model
        const m = /\{[\s\S]*\}/.exec(String((r && r.text) || ""));
        const roles = m ? JSON.parse(m[0]).roles : null;
        if (Array.isArray(roles) && roles.length) return roles.map((x) => str(x, 60)).filter(Boolean).slice(0, 10);
    } catch (e) { console.log("[friend] role suggestion failed:", e.message); }
    return fallback.slice(0, 8);
}

/** "Why should we hire you", "why us", "about yourself": written once from their own resume, for their own forms. */
async function writtenAnswers(text) {
    try {
        const r = await require("../utils/aiAssistant").complete(
            "Write three job-application answers in the first person for the person with this resume. Use ONLY what the resume says: invent no employer, skill, number, certificate or project. Plain, natural, 50 to 80 words each. Reply as JSON: {\"whyMe\": \"why should we hire you\", \"whyUs\": \"why do you want to join, without naming a company\", \"about\": \"tell us about yourself\"}.",
            String(text).slice(0, 7000), { maxTokens: 600, consumer: "linkedin", only: "local" });
        const d = JSON.parse((/\{[\s\S]*\}/.exec(String((r && r.text) || "")) || ["{}"])[0]);
        return Object.fromEntries(["whyMe", "whyUs", "about"].filter((k) => typeof d[k] === "string" && d[k].trim()).map((k) => [k, d[k].trim().slice(0, 900)]));
    } catch (e) { console.log("[friend] written answers failed:", e.message); return {}; }
}

router.post("/friend/resume", writeLimiter, big, auth, ownData, async (req, res) => {
    try {
        const owner = req.account._id;
        const fileName = str((req.body || {}).fileName, 160);
        const buf = Buffer.from(String((req.body || {}).data || ""), "base64");
        const { readResume, parseResume } = require("../utils/jobs/resumeParse");
        let read;
        try { read = readResume(buf, fileName); } catch (e) { return res.status(400).json({ error: e.message }); }
        const parsed = parseResume(read.text);
        const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
        await settingsFor(owner);
        await CandidateResume.updateMany({ owner }, { $set: { primary: false } });
        await CandidateResume.updateOne({ owner, sha256 }, { $set: { owner, sha256, fileName, data: buf, size: buf.length, kind: read.kind, primary: true, enabled: true, text: read.text.slice(0, 60000), parsed, parsedAt: new Date(),
            mime: read.kind === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } }, { upsert: true });
        // Facts the resume states fill the empty answers only; what he typed himself is never overwritten.
        const c = parsed.contact || {}, edu = (parsed.education || [])[0] || {};
        const [first, ...rest] = String(c.name || "").split(/\s+/);
        const found = { firstName: first, lastName: rest.join(" "), fullName: c.name, email: c.email, phone: c.phone, linkedin: c.linkedin, github: c.github, degree: edu.degree, university: edu.institution,
            currentTitle: ((parsed.experience || [])[0] || {}).title, currentCompany: ((parsed.experience || [])[0] || {}).company,
            headline: parsed.headline, resumeSummary: parsed.summary, certifications: (parsed.certifications || []).map((x) => (typeof x === "string" ? x : x.name)).filter(Boolean), keySkills: ((parsed.skills || {}).listed || []).join(", "),
            skillYears: Object.fromEntries(((parsed.skills || {}).listed || []).map((k) => [String(k).toLowerCase().replace(/[.$]/g, ""), 1])) };
        const s = await LiSettings.findOne({ owner }).lean();
        const have = s.profile || {};
        const set = {};
        for (const [k, v] of Object.entries(found)) if (v && (have[k] === undefined || have[k] === null || have[k] === "")) set[`profile.${k}`] = v;
        set["profile.suggestedRoles"] = await suggestRoles(parsed, read.text);
        // What the models answer from: this resume's own work and projects, and the written answers made from them.
        set["profile.workHistory"] = (parsed.experience || []).map((e) => [e.title, e.company].filter(Boolean).join(" at ")).filter(Boolean).slice(0, 6).join("; ");
        set["profile.projectList"] = (parsed.projects || []).map((x) => `${x.name}${x.stack ? ` (${x.stack})` : ""}: ${(x.bullets || [])[0] || ""}`).slice(0, 6).join(" | ").slice(0, 900);
        set["profile.writtenAnswers"] = await writtenAnswers(read.text);
        await LiSettings.updateOne({ owner }, { $set: set });
        res.json(await view(owner));
    } catch (e) { fail(res, e, "Could not read the resume."); }
});

router.post("/friend/profile", writeLimiter, small, auth, ownData, async (req, res) => {
    try {
        const owner = req.account._id, b = (req.body || {}).values || {};
        await settingsFor(owner);
        const set = {};
        for (const [key, , kind] of BASICS) {
            if (b[key] === undefined) continue;
            const v = str(b[key], 200);
            if (kind === "number") set[`profile.${key}`] = v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
            else if (kind === "yesno") set[`profile.${key}`] = /^(yes|true)$/i.test(v) ? true : /^(no|false)$/i.test(v) ? false : null;
            else set[`profile.${key}`] = v || null;
        }
        // "Python 2, React 1" becomes years per skill; the rest the form rules do not know is told to the model as it is.
        if (b.skillExperience) for (const m of String(b.skillExperience).matchAll(/([A-Za-z][A-Za-z0-9+#. ]*?)\s*[:=-]?\s*(\d+(?:\.\d+)?)(?=\s*(?:years?|yrs?|y)?\s*(?:,|;|\n|$))/gi)) set[`profile.skillYears.${m[1].trim().toLowerCase().replace(/[.$]/g, "")}`] = Number(m[2]);
        if (b.certificationsText) set["profile.certifications"] = String(b.certificationsText).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 20);
        if (b.firstName || b.lastName) set["profile.fullName"] = `${str(b.firstName, 60)} ${str(b.lastName, 60)}`.trim();
        if (b.city) set["profile.homeArea"] = [str(b.city, 60).toLowerCase()];
        await LiSettings.updateOne({ owner }, { $set: set });
        const saved = (await LiSettings.findOne({ owner }).lean()).profile || {};
        const extra = BASICS.filter(([k]) => MORE_FACTS.test(k) && ![undefined, null, ""].includes(saved[k]))
            .map(([k, label]) => `${label}: ${saved[k] === true ? "yes" : saved[k] === false ? "no" : saved[k]}`);
        await LiSettings.updateOne({ owner }, { $set: { "profile.moreFacts": extra.join("\n").slice(0, 3000) } });
        res.json(await view(owner));
    } catch (e) { fail(res, e, "Could not save your answers."); }
});

router.post("/friend/roles", writeLimiter, small, auth, ownData, async (req, res) => {
    try {
        const owner = req.account._id;
        const roles = [...new Set((Array.isArray((req.body || {}).roles) ? req.body.roles : []).map((x) => str(x, 60)).filter(Boolean))].slice(0, 40);
        await settingsFor(owner);
        await LiSettings.updateOne({ owner }, { $set: { searches: roles.map((keywords) => ({ keywords, location: "India", on: true })), searchIndex: 0 } });
        res.json(await view(owner));
    } catch (e) { fail(res, e, "Could not save the roles."); }
});

// Nobody can really apply to ten jobs in a minute: at least 1 hour, 5 jobs a day, and 3 minutes of the window for each job
// (an Easy Apply takes about a minute, 9 in 10 within 95 s, and the search before it about another).
const MIN_JOBS = 5, MIN_WINDOW = 60, MINUTES_A_JOB = 3;
function paceProblem(from, to, limit) {
    const at = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const minutes = (at(to) - at(from) + 1440) % 1440;
    if (minutes < MIN_WINDOW) return "Keep at least 1 hour between the start and end times.";
    if (limit < MIN_JOBS) return `Apply to at least ${MIN_JOBS} jobs a day.`;
    if (minutes < limit * MINUTES_A_JOB) return `${limit} jobs need at least ${limit * MINUTES_A_JOB} minutes. Make the window longer or the number smaller.`;
    return "";
}

router.post("/friend/settings", writeLimiter, small, auth, ownData, async (req, res) => {
    try {
        const owner = req.account._id, b = req.body || {}, set = {}, co = {};
        const s = await settingsFor(owner);
        for (const k of ["from", "to"]) if (/^([01]\d|2[0-3]):[0-5]\d$/.test(b[k] || "")) { set[k] = b[k]; co[k === "from" ? "companyFrom" : "companyTo"] = b[k]; }
        if (Number.isFinite(Number(b.dailyLimit))) set.dailyLimit = Math.min(50, Math.max(MIN_JOBS, Number(b.dailyLimit)));
        const bad = paceProblem(set.from || s.from, set.to || s.to, set.dailyLimit || s.dailyLimit);
        if (bad && (set.from || set.to || set.dailyLimit || b.enabled)) return res.status(400).json({ error: bad });
        if (typeof b.enabled === "boolean") {
            if (b.enabled) {
                const missing = [!await CandidateResume.exists({ owner }) && "upload a resume", !(s.searches || []).length && "pick job roles", ["firstName", "email", "phone", "totalExperienceYears"].some((k) => [undefined, null, ""].includes((s.profile || {})[k])) && "answer the basic questions (name, email, phone, experience)", !await HomeDevice.exists({ owner, kind: "hub" }) && "link your tablet"].filter(Boolean);
                if (missing.length) return res.status(400).json({ error: `First ${missing.join(", ")}.` });
            }
            set.enabled = b.enabled;
            co.companyOn = b.enabled;          // off stops both: Easy Apply and the company-site forms
        }
        await LiSettings.updateOne({ owner }, { $set: set });
        if (Object.keys(co).length) await JobAutopilotSettings.updateOne({ owner }, { $set: co });
        res.json(await view(owner));
    } catch (e) { fail(res, e, "Could not save."); }
});

router.post("/friend/applications/:id", writeLimiter, small, auth, ownData, async (req, res) => {
    try {
        const owner = req.account._id, b = req.body || {}, apps = require("../utils/jobs/applications");
        if (!/^[a-f0-9]{24}$/.test(req.params.id)) return res.status(404).json({ error: "Unknown application." });
        if (b.action === "submit") await apps.approve(owner, req.params.id, String(b.hash || ""), "web");
        else if (b.action === "skip") await apps.setStatus(owner, req.params.id, "withdrawn", { note: "skipped on the jobs page" });
        else return res.status(400).json({ error: "Choose submit or skip." });
        res.json(await view(owner));
    } catch (e) { if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message }); fail(res, e, "Could not do that."); }
});

router.post("/friend/pair-code", writeLimiter, small, auth, ownData, async (req, res) => {
    try {
        const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        const code = Array.from({ length: 8 }, () => abc[crypto.randomInt(abc.length)]).join("");
        req.account.pairCode = code;
        req.account.pairExpires = new Date(Date.now() + 30 * 60 * 1000);
        await req.account.save();
        res.json({ code, minutes: 30 });
    } catch (e) { fail(res, e, "Could not make a code."); }
});

router.post("/friend/questions/:id", writeLimiter, small, auth, ownData, async (req, res) => {
    try {
        const owner = req.account._id;
        const r = await require("../utils/liBrain").teach(owner, req.params.id, str((req.body || {}).answer, 1500), "web");
        if (!r) return res.status(404).json({ error: "That question is gone." });
        if (r.error) return res.status(400).json({ error: r.error });
        await require("../utils/linkedin").releaseAnswered(owner);
        res.json(await view(owner));
    } catch (e) { fail(res, e, "Could not save the answer."); }
});

/** His tablet types the code from his page: a device of his is made and given its token. Another code falls through to yours. */
router.post("/home/agent/link", loginLimiter, small, async (req, res, next) => {
    try {
        const code = str((req.body || {}).code, 20).toUpperCase().replace(/[^A-Z0-9]/g, "");
        const a = code.length === 8 && await Account.findOne({ role: "friend", pairCode: code, pairExpires: { $gt: new Date() } });
        if (!a) return next();
        const name = str((req.body || {}).name, 60);
        if (name.toLowerCase() !== a.username.toLowerCase()) return res.status(400).json({ error: "Type your user name, the one you sign in with, in the name box." });
        const token = home.newToken();
        const device = await tenant.as(a.username, async () => {
            await HomeDevice.deleteMany({ owner: a._id, kind: "hub" });
            return HomeDevice.create({ owner: a._id, name, kind: "hub", tokenHash: home.hashToken(token), tokenHint: token.slice(-4) });
        });
        a.pairCode = ""; a.pairExpires = null; await a.save();
        res.status(201).json({ token, deviceId: String(device._id), name, device: { id: String(device._id), name, kind: "hub" } });
    } catch (e) { fail(res, e, "Could not link."); }
});

/** The newest build of the friend's app: the same releases as the Hub's, its own file. */
router.get("/friend/apk", async (_req, res) => {
    try {
        const r = await require("./mobileUpdates")._latest.side("hub");
        res.redirect(302, `https://github.com/${process.env.STASHR_UPDATE_REPOSITORY || "Tanushh18/stashr-Home-Automation"}/releases/download/${encodeURIComponent(r.tagName)}/stashr-hub-friend.apk`);
    } catch (e) { fail(res, e, "The app is not available yet."); }
});

/** Test the LinkedIn apply flow: one opening is found and its form filled to the end, never sent. */
router.post("/friend/test-linkedin", writeLimiter, small, auth, ownData, async (req, res) => {
    try { res.json(await tenant.as(req.account.username, () => require("../utils/linkedin").testRun(req.account._id, (req.body || {}).count))); }
    catch (e) { fail(res, e, "Could not start the test."); }
});

/** The same test from his app (the tablet's own token). POST starts it, GET tells how it went. */
const testOfTablet = (start) => async (req, res) => {
    try {
        const m = /^Bearer (sh_[a-f0-9]{48})$/.exec(req.headers.authorization || "");
        const flag = m && await flagOfTablet(m[1]);
        if (!flag) return res.status(401).json({ error: "Bad device token." });
        await tenant.as(flag, async () => {
            const d = await HomeDevice.findOne({ tokenHash: home.hashToken(m[1]) }).select("owner").lean();
            const li = require("../utils/linkedin");
            res.json(start ? await li.testRun(d.owner, (req.body || {}).count) : { test: await li.testView(d.owner) });
        });
    } catch (e) { fail(res, e, "Could not run the test."); }
};
router.post("/home/agent/friend/test", writeLimiter, small, testOfTablet(true));
router.get("/home/agent/friend/test", testOfTablet(false));

/** The two numbers his app shows. */
router.get("/home/agent/friend/counts", async (req, res) => {
    try {
        const m = /^Bearer (sh_[a-f0-9]{48})$/.exec(req.headers.authorization || "");
        const flag = m && await flagOfTablet(m[1]);
        if (!flag) return res.status(401).json({ error: "Bad device token." });
        await tenant.as(flag, async () => {
            const d = await HomeDevice.findOne({ tokenHash: home.hashToken(m[1]) }).select("owner").lean();
            const midnight = new Date(Math.floor((Date.now() + 19800000) / 86400000) * 86400000 - 19800000);
            res.json({ today: await counts(d.owner, midnight), lifetime: await counts(d.owner) });
        });
    } catch (e) { fail(res, e, "Could not read the numbers."); }
});

/** Whose tablet holds this token: the applicant's flag, or "" (yours, or nobody's). */
async function flagOfTablet(token) {
    const tokenHash = home.hashToken(token);
    for (const flag of await tenant.flags()) if (await tenant.as(flag, () => HomeDevice.exists({ tokenHash }))) return flag;
    return "";
}

const TABLET_PATHS = /^(\/api)?\/(home\/agent\/(report|unlink|linkedin\/|tablet-queue\/summary|visual-form-tests\/event)|jobs\/worker\/)/;

/** A request from his tablet runs on his tables from here on. */
async function tabletTenant(req, res, next) {
    const m = /^Bearer (sh_[a-f0-9]{48})$/.exec(req.headers.authorization || "");
    if (!m) return next();
    try {
        const flag = await flagOfTablet(m[1]);
        if (!flag) return next();
        // Their tablet may only do the jobs work: nothing of the home (dashboard, photos, map, camera, assistant …) is reachable.
        if (!TABLET_PATHS.test(req.path)) return res.status(403).json({ error: "This tablet is for jobs only." });
        return tenant.as(flag, next);
    } catch (e) { return fail(res, e, "Could not check the device."); }
}

module.exports = router;
module.exports.tabletTenant = tabletTenant;
module.exports.BASICS = BASICS;

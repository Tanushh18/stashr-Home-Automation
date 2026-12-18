/*
 * The application tracker's state machine, the laptop worker's work queue, and the submit fence.
 *
 *   create(owner, postingId, opts)        idempotent: the same apply URL is one application; the same opening found on another source
 *                                         (or already applied to through LinkedIn / Naukri) is refused as a duplicate
 *   claim(owner, worker)                  the next ready_to_apply application, leased to one worker for LEASE_MS
 *   progress(owner, id, worker, report)   what the worker filled on a page (values of sensitive fields are masked before storing)
 *   reachedReview(...)                    the form is complete and the worker is on the final page: auto-submit only if every rule passes
 *   approve(owner, id, hash)              you approved exactly the reviewed state (the hash of fields + answers + resume)
 *   submitIntent(owner, id, worker, hash) THE FENCE: an atomic, one-time switch to "submitting" right before Submit is clicked
 *   submitted / unconfirmed / fail        the outcome, with evidence
 *   recover(now)                          leases that expired go back in line; an interrupted submit becomes submission_unconfirmed
 *   setStatus(owner, id, status)          your own moves (interview, rejected, offer...)
 */
const mongoose = require("mongoose");
const JobApplication = require("../../models/jobApplication");
const JobPosting = require("../../models/jobPosting");
const JobAutopilotSettings = require("../../models/jobAutopilotSettings");
const LiJob = require("../../models/liJob");
const LiQuestion = require("../../models/liQuestion");
const { canonicalUrl, sha, fingerprint, normTitle, normCompany } = require("./text");
const { resumeForJob, resumeList, pickResume } = require("./profile");
const done = require("./done");
const formFailures = require("../formFailures");

const LEASE_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const MAX_LOGS = 200;
const ACTIVE = ["shortlisted", "matching", "ready_to_apply", "filling", "needs_input", "awaiting_approval", "submitting"];
const DONE = ["submitted", "submission_unconfirmed", "assessment_received", "interview", "offer_received", "selected"];

/** Allowed moves. `user` moves come from the website; `worker` moves from the laptop worker; `system` from the scheduler. */
const MOVES = {
    discovered: { user: ["shortlisted", "ready_to_apply", "withdrawn"] },
    shortlisted: { user: ["matching", "ready_to_apply", "withdrawn"] },
    matching: { user: ["ready_to_apply", "shortlisted", "withdrawn"], system: ["ready_to_apply", "shortlisted"] },
    ready_to_apply: { user: ["shortlisted", "withdrawn"], worker: ["filling"] },
    filling: { worker: ["needs_input", "awaiting_approval", "submitting", "failed", "ready_to_apply"], system: ["ready_to_apply", "failed"], user: ["withdrawn"] },
    needs_input: { user: ["ready_to_apply", "withdrawn"], system: ["ready_to_apply"] },
    awaiting_approval: { user: ["ready_to_apply", "withdrawn"], worker: ["submitting", "filling", "failed", "needs_input"], system: ["ready_to_apply"] },
    submitting: { worker: ["submitted", "submission_unconfirmed", "failed"], system: ["submission_unconfirmed"] },
    submitted: { user: ["assessment_received", "interview", "rejected", "offer_received", "withdrawn"], system: ["assessment_received", "interview", "rejected", "offer_received"] },
    submission_unconfirmed: { user: ["submitted", "assessment_received", "interview", "rejected", "withdrawn", "ready_to_apply"], system: ["submitted", "assessment_received", "interview", "rejected", "offer_received"] },
    assessment_received: { user: ["interview", "rejected", "offer_received", "withdrawn"], system: ["interview", "rejected", "offer_received"] },
    interview: { user: ["offer_received", "rejected", "selected", "withdrawn", "assessment_received"], system: ["offer_received", "rejected", "assessment_received"] },
    offer_received: { user: ["selected", "rejected", "withdrawn"], system: [] },
    selected: { user: ["withdrawn"] },
    rejected: { user: ["interview", "withdrawn"] },
    withdrawn: { user: ["shortlisted"] },
    failed: { user: ["ready_to_apply", "withdrawn"], system: ["ready_to_apply"] }
};
const canMove = (from, to, actor) => Boolean(((MOVES[from] || {})[actor] || []).includes(to));

const err = (status, message, code = "") => Object.assign(new Error(message), { status, code });
const eventLog = require("../eventLog");
const logLine = (level, step, msg) => { eventLog.record("company-apply", `${step}: ${msg}`, level); return { at: new Date(), level, step: String(step).slice(0, 40), msg: String(msg).slice(0, 500) }; };

/** Masks values the tracker should not keep in plain text (contact details, money, eligibility). */
function maskValue(field) {
    const v = String(field.value ?? "");
    if (!v || v === "null") return "";      // the tablet's JSON reader writes a missing value as the word "null"
    if (["identity"].includes(field.category) && /@|\d{6,}/.test(v)) return v.replace(/^(.{2}).*(.{2})$/, "$1…$2");
    if (field.sensitive || ["compensation", "legal"].includes(field.category)) return "•••";
    return v.slice(0, 200);
}

/** The hash you approve: everything that would be sent (labels, values, resume). A change after approval needs approval again. */
function reviewHash({ fields = [], resumeSha = "" }) {
    const norm = fields.filter((f) => f.action === "fill" || f.action === "upload_resume").map((f) => `${f.key}|${f.label}|${f.action}|${f.value ?? ""}`).sort();
    return sha(JSON.stringify([norm, resumeSha])).slice(0, 24);
}

async function log(id, level, step, msg) {
    await JobApplication.updateOne({ _id: id }, { $push: { logs: { $each: [logLine(level, step, msg)], $slice: -MAX_LOGS } } });
}

/** Moves an application, checking the move is allowed for the actor. `extra` is merged into $set. Atomic on the current status. */
async function move(owner, id, to, actor, { extra = {}, note = "", from = null } = {}) {
    const app = await JobApplication.findOne({ _id: id, owner }).select("status").lean();
    if (!app) throw err(404, "Unknown application.");
    const cur = from || app.status;
    if (cur !== app.status) throw err(409, `The application is ${app.status}, not ${cur}.`, "stale");
    if (!canMove(cur, to, actor)) throw err(409, `Cannot move from ${cur} to ${to} (${actor}).`, "bad_move");
    const res = await JobApplication.findOneAndUpdate({ _id: id, owner, status: cur },
        { $set: { status: to, statusAt: new Date(), ...extra }, $push: { logs: { $each: [logLine("info", "status", `${cur} → ${to}${note ? `: ${note}` : ""}`)], $slice: -MAX_LOGS } } },
        { returnDocument: "after" });
    if (!res) throw err(409, "The application changed meanwhile; reload.", "stale");
    if (res.posting && ["submitted", "submission_unconfirmed"].includes(to)) await JobPosting.updateOne({ _id: res.posting }, { $set: { status: "applied" } });
    return res;
}

/** Already applied (or applying) to the same opening, here or through the LinkedIn / Naukri appliers? -> the reason, or "". */
async function duplicateOf(owner, { company, title, location, applyUrl }, exceptId = null) {
    // The same role at the same company is one application, whatever city it is listed in.
    if (await done.isDone(owner, company, title, exceptId)) return `Already applied: ${title} at ${company}.`;
    const tracked = await JobApplication.find({ owner, status: { $in: [...ACTIVE, ...DONE] }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select("_id status company title").limit(2000).lean();
    const same = tracked.find((a) => done.keyFor(a.company, a.title) === done.keyFor(company, title));
    if (same) return `Already tracked (${same.status}): ${same.title} at ${same.company}.`;
    const key = canonicalUrl(applyUrl);
    if (key) {
        const byUrl = await JobApplication.findOne({ owner, idempotencyKey: sha(`${owner}|${key}`), ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select("_id status").lean();
        if (byUrl) return `This apply page is already tracked (${byUrl.status}).`;
    }
    // The tablet appliers key jobs by title + company; an applied LinkedIn / Naukri job is the same opening.
    const li = await LiJob.findOne({ owner, key: require("../linkedin").keyOf(title, company), status: { $in: ["applied", "applying", "acked"] } }).select("platform status").lean();
    if (li) return `Already applied through ${li.platform} (${li.status}).`;
    const loose = await LiJob.find({ owner, status: "applied" }).select("title company").limit(2000).lean();
    if (loose.some((j) => normCompany(j.company) === normCompany(company) && normTitle(j.title) === normTitle(title))) return "Already applied to this role at this company through LinkedIn / Naukri.";
    return "";
}

async function create(owner, postingId, { mode = "assisted", status = "ready_to_apply", force = false, categories = {} } = {}) {
    const p = await JobPosting.findOne({ _id: postingId, owner }).lean();
    if (!p) throw err(404, "Unknown posting.");
    const target = p.dupOf ? await JobPosting.findOne({ _id: p.dupOf, owner }).lean() || p : p;
    const applyUrl = target.applyUrl || target.url;
    const key = canonicalUrl(applyUrl);
    if (!key) throw err(400, "The posting has no apply URL.");
    const idempotencyKey = sha(`${owner}|${key}`);
    const existing = await JobApplication.findOne({ owner, idempotencyKey }).lean();
    if (existing) return { application: existing, created: false };
    if (!force) {
        const dup = await duplicateOf(owner, target);
        if (dup) throw err(409, dup, "duplicate");
        // CAPTCHA / bot-check / sign-in sites are left alone (you apply there yourself).
        const left = await require("./siteGate").blockedReason(owner, target);
        if (left) throw err(409, left, "site_left_alone");
    }
    const resume = await resumeForJob(owner, target.title, categories, target.location, target.workplace);
    try {
        const doc = await JobApplication.create({
            owner, posting: target._id, company: target.company, title: target.title, location: target.location, country: target.country,
            url: target.url, applyUrl, ats: target.ats, source: target.source, status, mode, idempotencyKey,
            dedupeKey: fingerprint(target), matchScore: target.matchScore, matchWhy: target.match ? target.match.why : "",
            resume: resume ? resume._id : null, resumeFileName: resume ? resume.fileName : "",
            nextAction: status === "ready_to_apply" ? "Waiting for its turn" : "Review and queue",
            logs: [logLine("info", "created", `Tracked from ${target.source} (${target.ats}); score ${target.matchScore ?? "n/a"}`)]
        });
        await JobPosting.updateOne({ _id: target._id }, { $set: { status: "applying" } });
        return { application: doc.toObject(), created: true };
    } catch (e) {
        if (e && e.code === 11000) return { application: await JobApplication.findOne({ owner, idempotencyKey }).lean(), created: false };
        throw e;
    }
}

/** The next application for this worker: one at a time per account, oldest first; a lease stops two workers taking the same one. */
async function claim(owner, worker, { now = Date.now(), ats = null, id = null } = {}) {
    const busy = await JobApplication.findOne({ owner, status: { $in: ["filling", "submitting"] }, "lease.until": { $gt: new Date(now) }, "lease.worker": { $ne: worker } }).select("_id").lean();
    if (busy) return null;
    // An approved application waiting for its submit, or one this worker was filling (a restart), comes first.
    const q = { owner, $or: [
        { status: "ready_to_apply", attempts: { $lt: MAX_ATTEMPTS } },
        { status: "awaiting_approval", "approval.approvedAt": { $ne: null }, "submission.intentAt": null },
        { status: "filling", "lease.worker": worker }
    ] };
    if (ats) q.ats = { $in: ats };
    if (id) q._id = id;                       // the one the server sent to the tablet (utils/jobs/tablet.js)
    const app = await JobApplication.findOneAndUpdate(q,
        { $set: { "lease.worker": worker, "lease.until": new Date(now + LEASE_MS) }, $inc: { attempts: 1 } },
        { sort: { status: 1, updatedAt: 1 }, returnDocument: "after" });
    if (!app) return null;
    if (app.status === "ready_to_apply") {
        await JobApplication.updateOne({ _id: app._id }, { $set: { status: "filling", statusAt: new Date(now), nextAction: worker === "tablet" ? "Filling on the tablet" : "Filling on the laptop" }, $push: { logs: { $each: [logLine("info", "status", `ready_to_apply → filling (worker ${worker}, attempt ${app.attempts})`)], $slice: -MAX_LOGS } } });
        app.status = "filling";
    }
    return app.toObject();
}

async function leased(owner, id, worker) {
    const app = await JobApplication.findOne({ _id: id, owner });
    if (!app) throw err(404, "Unknown application.");
    if (app.lease.worker !== worker) throw err(409, "This application is leased to another worker.", "not_leased");
    return app;
}

async function heartbeat(owner, id, worker, now = Date.now()) {
    const r = await JobApplication.updateOne({ _id: id, owner, "lease.worker": worker }, { $set: { "lease.until": new Date(now + LEASE_MS) } });
    return r.matchedCount > 0;
}

/** The worker's report of one page: fields with what was filled, errors, the step. */
async function progress(owner, id, worker, report = {}) {
    const app = await leased(owner, id, worker);
    const fields = (report.fields || []).slice(0, 120).map((f) => ({
        key: String(f.key || "").slice(0, 120), label: String(f.label || "").slice(0, 200), kind: String(f.kind || ""), required: Boolean(f.required), section: String(f.section || "").slice(0, 80),
        // Kept whole for your own website; Telegram masks it when it writes its message (maskValue).
        value: String(f.value ?? "") === "null" ? "" : String(f.value ?? "").slice(0, 200), category: String(f.category || ""), sensitive: Boolean(f.sensitive), source: String(f.source || ""), confidence: Number(f.confidence) || 0, verified: Boolean(f.verified), ok: f.ok !== false, note: String(f.note || f.reason || "").slice(0, 200)
    }));
    const set = {
        "progress.step": String(report.step || "").slice(0, 80), "progress.stepIndex": Number(report.stepIndex) || 0, "progress.fields": fields,
        "progress.filled": fields.filter((f) => f.ok && f.value).length, "progress.required": fields.filter((f) => f.required).length,
        "progress.missingRequired": (report.missingRequired || []).slice(0, 40).map((x) => String(x).slice(0, 160)),
        "progress.validationErrors": (report.validationErrors || []).slice(0, 40).map((x) => String(x).slice(0, 200)),
        "progress.resumeUploaded": Boolean(report.resumeUploaded), "progress.resumeShownAs": String(report.resumeShownAs || "").slice(0, 160),
        "progress.blockers": (report.blockers || []).slice(0, 20).map((b) => ({ kind: String(b.kind || ""), text: String(b.text || "").slice(0, 200) })),
        "progress.at": new Date(), "lease.until": new Date(Date.now() + LEASE_MS)
    };
    await JobApplication.updateOne({ _id: app._id }, { $set: set, $addToSet: { "progress.stepsSeen": String(report.step || "").slice(0, 80) }, $push: { logs: { $each: [logLine((report.validationErrors || []).length ? "warn" : "info", "page", `${report.step || "page"}: ${set["progress.filled"]} filled, ${set["progress.missingRequired"].length} required missing${set["progress.validationErrors"].length ? `, errors: ${set["progress.validationErrors"].slice(0, 3).join("; ")}` : ""}`)], $slice: -MAX_LOGS } } });
    return { ok: true };
}

/** Why automatic submission is not allowed for this application ([] = allowed). Every rule from the spec, checked on the server. */
const DAILY_SUBMITS = 100;   // applications sent in one day, at most

// The owner's test of 12 Dec 2026 ("10-12 company-site jobs submitted without Telegram approval for this test"): until midnight,
// until 12 are confirmed (and never more than 20 sent) applications go without asking. A company whose site gave no confirmation
// three times comes back to you. It ends by itself. What is filled must still be checkable (see testBlockers).
const NO_APPROVAL_TEST = { from: Date.parse("2026-12-12T18:25:00+05:30"), until: Date.parse("2026-12-12T20:45:00+05:30"), max: process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT ? 0 : 12, maxSent: 20 };
async function testRunActive(owner, company, now = Date.now()) {
    if (now < NO_APPROVAL_TEST.from || now >= NO_APPROVAL_TEST.until || !NO_APPROVAL_TEST.max) return false;
    const q = { owner, "submission.auto": true, "submission.intentAt": { $gte: new Date(NO_APPROVAL_TEST.from) } };
    const [sent, confirmed, unclear] = await Promise.all([JobApplication.countDocuments(q), JobApplication.countDocuments({ ...q, status: "submitted" }), JobApplication.countDocuments({ ...q, company, status: "submission_unconfirmed" })]);
    return sent < NO_APPROVAL_TEST.maxSent && confirmed < NO_APPROVAL_TEST.max && unclear < 3;
}
const OPEN_QUESTION = /\b(why|describe|tell us|summary|summari[sz]e|reason|interest|motivat|about (you|yourself)|cover|explain)/i;
const SKILL_CLAIM = /hands[- ]on|experience (with|in|of|owning|building)|proficien|familiar|which of the following|have you (built|used|owned|led|managed)/i;
/** What still needs you even in the test run: AI-written answers that are not free text, and claims of hands-on skill. */
function testBlockers(fields) {
    const b = [];
    for (const f of fields.filter((x) => x.action === "fill")) {
        const label = String(f.label || ""), value = String(f.value ?? "");
        if (!f.verified && !(OPEN_QUESTION.test(label) && value.length > 40) && !/privacy|terms|consent|acknowledge|agree/i.test(label)) b.push(`"${label.slice(0, 80)}" was answered by the AI model (needs your review)`);
        else if (SKILL_CLAIM.test(label) && !/^(no|none|0|not applicable|n\/a)\b/i.test(value) && !/^\d+(\.\d+)?$/.test(value)) b.push(`"${label.slice(0, 80)}" claims hands-on experience (needs your review)`);
    }
    return b;
}

/** The truth guard over what is actually in the form: anything untrue stops the submission. Your own edits stand. */
async function wrongFacts(app, fields) {
    const truth = require("../truth"), li = require("../linkedin");
    const profile = li.profileOf(await li.settingsOf(app.owner));
    const mine = new Set((app.overrides || []).map((o) => String(o.label || "").replace(/\*/g, "").trim().toLowerCase()));
    const b = [];
    for (const f of fields) {
        const value = String(f.value ?? "");
        if (f.action !== "fill" || !value || /•|…/.test(value) || mine.has(String(f.label || "").replace(/\*/g, "").trim().toLowerCase())) continue;
        const g = truth.check(f.label, value, profile);
        if (!g.ok) b.push(`Wrong information: "${String(f.label).slice(0, 60)}" = "${value.slice(0, 40)}" (${g.why})`);
    }
    return b;
}

async function autoSubmitBlockers(app, settings, { fields = [], answerBlockers = [], missingRequired = [], validationErrors = [], resumeUploaded = false } = {}) {
    const b = [];
    const posting = app.posting ? await JobPosting.findById(app.posting).select("matchScore match company source").lean() : null;
    // Jobs from your own LinkedIn searches are sent without asking (your instruction of 12 Dec 2026); the checks on what is in
    // the form (missing or unverified answers, errors, resume, duplicates, excluded company, daily limit) still apply to them.
    const fromLinkedIn = Boolean(posting && posting.source === "linkedin");
    // "Save and submit again" on the website is you asking for this one, like your LinkedIn searches: form checks still apply.
    const asked = fromLinkedIn || Boolean(app.userResubmit);
    // Your "Auto submit" switch on the Jobs page: sent without asking, except what testBlockers still holds back for you.
    // Auto submit is on: every form goes without asking, the ones from your LinkedIn/Naukri searches too (your word of 18 Dec 2026: no approvals).
    // The form checks and the models' own check of every answer against your facts stay; what they doubt goes to needs_input.
    const test = (settings.mode === "auto" && settings.autoSubmitEnabled) || (!asked && await testRunActive(app.owner, app.company));
    if (!asked && !test) {
        if (settings.mode !== "auto") b.push("Mode is assisted.");
        if (!settings.autoSubmitEnabled) b.push("Automatic submission is switched off.");
        if (app.mode !== "auto") b.push("This application was queued for assisted review.");
    }
    if (!asked && (!posting || posting.matchScore === null || posting.matchScore < settings.minScore)) b.push(`Match score ${posting ? posting.matchScore : "n/a"} is below your minimum ${settings.minScore}.`);
    if (posting && (posting.match && posting.match.flags || []).some((f) => ["work_authorisation", "seniority", "prompt_injection", "avoided_title"].includes(f.kind))) b.push("The match has flags that need your eyes (eligibility, seniority, avoided title or suspicious text).");
    if ((settings.preferences.excludedCompanies || []).some((c) => normCompany(c) === normCompany(app.company))) b.push("Company is excluded.");
    const dup = await duplicateOf(app.owner, app, app._id);
    if (dup) b.push(`Duplicate: ${dup}`);
    if (missingRequired.length) b.push(`${missingRequired.length} required field(s) are empty.`);
    if (validationErrors.length) b.push(`The form shows validation errors: ${validationErrors.slice(0, 3).join("; ").slice(0, 240)}`);
    b.push(...await wrongFacts(app, fields));
    if (!resumeUploaded) b.push("The resume upload was not verified on the page.");
    if (!test && fields.some((f) => (f.action === "fill") && !f.verified)) b.push("Some answers are not grounded in verified facts.");
    if (fields.some((f) => f.action === "manual")) b.push("Some fields need you.");
    const off = await notWanted(fromLinkedIn ? { owner: app.owner, location: app.location, source: "linkedin", userResubmit: app.userResubmit } : app, settings);
    if (off) b.push(off);
    // In the test run the review-only notes (consent boxes, AI wording) are replaced by testBlockers; anything else still stops it.
    for (const x of answerBlockers) if (!test || !/needs your review\)?$/.test(x)) b.push(x);
    // Not held for "an AI model answered this" any more (your word of 17 Dec 2026: Auto submit sends without asking): the models' own
    // check of every answer against your facts (verifyQueue / the check inside reachedReview) is the gate.
    const today = new Date(`${new Date(Date.now() + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);   // India's day
    const sentToday = await JobApplication.countDocuments({ owner: app.owner, appliedAt: { $gte: today } });
    if (sentToday >= DAILY_SUBMITS) b.push(`Daily limit of ${DAILY_SUBMITS} reached.`);
    return [...new Set(b)];
}

/**
 * The worker reached the final review page with everything filled. -> { action: "submit" | "wait_approval" | "needs_input", hash, blockers }
 * The worker submits only on "submit"; otherwise it waits (assisted) or stops (needs_input).
 */
async function reachedReview(owner, id, worker, { fields = [], answerBlockers = [], missingRequired = [], validationErrors = [], resumeUploaded = false, resumeSha = "", pendingQuestions = [], settings, waitMs = 0 }) {
    const app = await leased(owner, id, worker);
    const hash = reviewHash({ fields, resumeSha });
    // What each reviewed answer was (label and hashed value): the same list is the same form, even when the page gave a field a new
    // internal key on this load. Without this an approved application asked for approval again after every refill.
    const parts = fields.filter((f) => f.action === "fill" || f.action === "upload_resume").map((f) => `${sha(String(f.value ?? "")).slice(0, 10)}|${String(f.label || "").slice(0, 80)}`).sort();
    const before = (app.progress && app.progress.reviewParts) || [];
    const approved = Boolean(app.approval && app.approval.approvedAt);
    const same = approved && before.length > 0 && JSON.stringify([...before]) === JSON.stringify(parts);
    if (same && app.approval.approvedHash !== hash) await JobApplication.updateOne({ _id: id }, { $set: { "approval.approvedHash": hash, "progress.reviewHash": hash } });
    if (approved && !same && app.approval.approvedHash !== hash) {
        const old = new Set(before);
        const changed = parts.filter((p) => !old.has(p)).map((p) => p.slice(11));
        await log(id, "warn", "approval", `The form differs from the one you approved: ${changed.join("; ").slice(0, 300) || "fields removed"}`);
    }
    await JobApplication.updateOne({ _id: id }, { $set: { "progress.reviewParts": parts } });
    // What the tablet reported as left empty though required (Yes / No buttons read as filled once, so Submit was pressed and the
    // site refused: 13-14 Dec 2026). The form is not sent with any of these, approved or not.
    const empty = ((app.progress && app.progress.fields) || []).filter((f) => f.required && f.ok === false && !f.value).map((f) => f.label || f.key);
    missingRequired = [...new Set([...missingRequired, ...empty])];
    if (pendingQuestions.length || missingRequired.length) {
        await move(owner, id, "needs_input", "worker", { from: app.status, extra: { pendingQuestions, "progress.reviewHash": hash, nextAction: pendingQuestions.length ? `Answer ${pendingQuestions.length} question(s)` : `Fill it yourself: ${missingRequired.join("; ")}`.slice(0, 300), "lease.until": null, "lease.worker": "" }, note: `${pendingQuestions.length} question(s) need you` });
        return { action: "needs_input", hash, blockers: missingRequired.map((m) => `Missing: ${m}`) };
    }
    // Already approved for exactly this state: go.
    if (approved && (same || app.approval.approvedHash === hash)) return { action: "submit", hash, blockers: [] };
    const blockers = await autoSubmitBlockers(app.toObject(), settings, { fields, answerBlockers, missingRequired, validationErrors, resumeUploaded });
    if (!blockers.length && !(app.progress && app.progress.verifiedHash === hash)) {
        // The rule checks passed. The models still read the form against your facts, in a queue (verifyQueue), and only then does it go: nothing waits on them here.
        const mine = new Set((app.overrides || []).map((o) => String(o.label || "").replace(/\*/g, "").trim().toLowerCase()));
        const items = fields.filter((f) => f.action === "fill" && f.source !== "user" && String(f.value ?? "").trim() && !mine.has(String(f.label || "").replace(/\*/g, "").trim().toLowerCase())).map((f) => ({ label: String(f.label || "").slice(0, 200), value: String(f.value).slice(0, 300) }));
        const was = app.status;
        // The tablet keeps the form open (a newer Hub says so): the models check it now and it is sent in this same run, instead of
        // being filled a second time after hours in the check queue.
        if (waitMs && items.length) {
            const profile = require("../linkedin").profileOf(await require("../linkedin").settingsOf(owner));
            const budget = Math.min(150000, Math.max(20000, waitMs - 40000));
            let timer;
            const v = await Promise.race([
                require("../liBrain").verifyAnswers(items, profile),
                new Promise((r) => { timer = setTimeout(() => r({ checked: false, bad: [] }), budget); })
            ]).catch(() => ({ checked: false, bad: [] }));
            clearTimeout(timer);
            if (v.checked && v.bad.length) {
                await JobApplication.updateOne({ _id: id }, { $set: { "progress.reviewHash": hash, "progress.verifiedHash": hash, "progress.verifyHash": "" } });
                await move(owner, id, "needs_input", "worker", { from: was, extra: { nextAction: `The models doubt: ${v.bad.slice(0, 3).join("; ").slice(0, 200)}`, "lease.until": null, "lease.worker": "" }, note: `The models doubted ${v.bad.length} answer(s): ${v.bad.join("; ").slice(0, 300)}` });
                return { action: "needs_input", hash, blockers: v.bad.map((x) => `Doubted: ${x}`) };
            }
            if (v.checked) {
                await JobApplication.updateOne({ _id: id }, { $set: { "progress.reviewHash": hash, "progress.verifiedHash": hash, "progress.autoGrantedHash": hash } });
                await log(id, "info", "verify", "The models checked every answer: it goes (same run)");
                return { action: "submit", hash, blockers: [], auto: true };
            }
        }
        if (was !== "awaiting_approval") await move(owner, id, "awaiting_approval", "worker", { from: was, extra: { "progress.reviewHash": hash, "approval.approvedAt": null, "approval.approvedHash": "", nextAction: "In the models' check queue" }, note: "Waiting for the models to check every answer" });
        await JobApplication.updateOne({ _id: id }, { $set: { "progress.reviewHash": hash, "progress.verifyHash": hash, "progress.verifyItems": items, "progress.verifyTries": 0 } });
        return { action: "wait_approval", hash, blockers: ["In the models' check queue"] };
    }
    if (!blockers.length) {
        // Auto-submit is granted for exactly this reviewed state; submitIntent(auto) checks the same hash.
        await JobApplication.updateOne({ _id: id }, { $set: { "progress.reviewHash": hash, "progress.autoGrantedHash": hash } });
        return { action: "submit", hash, blockers: [], auto: true };
    }
    // You approve in Telegram (utils/jobs/telegramApproval.js): one message per filled form; a form that changed gets a new one.
    const askAgain = app.status !== "awaiting_approval" || (app.progress && app.progress.reviewHash !== hash);
    if (app.status !== "awaiting_approval") {
        await move(owner, id, "awaiting_approval", "worker", { from: app.status, extra: { "progress.reviewHash": hash, "approval.requestedAt": new Date(), "approval.approvedAt": null, "approval.approvedHash": "", nextAction: "Approve it in Telegram (✅ Submit)" }, note: blockers.slice(0, 3).join(" ") });
    } else await JobApplication.updateOne({ _id: id }, { $set: { "progress.reviewHash": hash } });
    // At most two messages for one application: a form that keeps changing is not asked about again and again.
    const asked = (app.logs || []).filter((l) => /^Approval asked/.test(l.msg || "")).length;
    if (askAgain && asked < 2) require("./telegramApproval").ask(owner, id).catch(() => {});
    return { action: "wait_approval", hash, blockers };
}

/** Answers already used for this application win over newly generated ones (AI wording differs each time); new ones are kept. */
async function keepAnswers(app, answers) {
    const cache = new Map((app.answerCache || []).map((c) => [c.label, c.value]));
    let added = false;
    // Only with something kept from the first fill is it known which optional answers that fill had.
    const locked = Boolean(app.approval && app.approval.approvedAt) && cache.size > 0;
    for (const x of answers) {
        // Legal questions never replay AI wording kept from an earlier fill: only your own answer counts.
        const known = x.label && x.category !== "legal" ? cache.get(String(x.label).slice(0, 200)) : undefined;
        // An approved form is filled as you saw it: a kept AI answer is used even when the model skips it this time, and one it
        // did not give the first time is not added (an optional field stays empty).
        if (known !== undefined && x.action !== "fill") Object.assign(x, { action: "fill", value: known, source: "llm", verified: false });
        else if (locked && known === undefined && x.action === "fill" && x.source === "llm" && !x.required) Object.assign(x, { action: "skip", value: null, reason: "Left empty, as in the form you approved." });
        // Only AI wording is kept: profile facts and your own answers are read fresh, so a corrected one takes effect.
        if (x.action !== "fill" || x.source !== "llm" || !x.label || x.value === null || x.value === undefined) continue;
        const label = String(x.label).slice(0, 200);
        if (cache.has(label)) x.value = cache.get(label);
        else { cache.set(label, String(x.value)); added = true; }
    }
    if (added && !locked) await JobApplication.updateOne({ _id: app._id }, { $set: { answerCache: [...cache].slice(0, 120).map(([label, value]) => ({ label, value })) } });
}

async function approve(owner, id, hash, who = "web") {
    const app = await JobApplication.findOne({ _id: id, owner }).lean();
    if (!app) throw err(404, "Unknown application.");
    if (app.status !== "awaiting_approval") throw err(409, `Only an application awaiting approval can be approved (it is ${app.status}).`);
    if (!hash || hash !== app.progress.reviewHash) throw err(409, "The form changed since you looked at it: reload the review.", "hash_mismatch");
    await JobApplication.updateOne({ _id: id, owner, status: "awaiting_approval" }, { $set: { "approval.approvedAt": new Date(), "approval.approvedHash": hash, "approval.approvedBy": who, tabletSentAt: null, nextAction: "Approved: the worker submits it" }, $push: { logs: { $each: [logLine("info", "approval", `Approved by ${who} (review ${hash})`)], $slice: -MAX_LOGS } } });
    return { ok: true };
}

/**
 * THE FENCE. Succeeds exactly once per application: sets submission.intentAt atomically, only when the state is right and the
 * hash is the approved one (or auto-submit was granted for it by reachedReview). After this the worker may click Submit ONCE.
 */
async function submitIntent(owner, id, worker, { hash, auto = false } = {}) {
    const q = { _id: id, owner, "lease.worker": worker, "submission.intentAt": null, status: { $in: auto ? ["filling", "awaiting_approval"] : ["awaiting_approval"] } };
    if (!auto) { q["approval.approvedAt"] = { $ne: null }; q["approval.approvedHash"] = hash; }
    if (auto) q["progress.autoGrantedHash"] = hash;
    const app = await JobApplication.findOneAndUpdate(q, { $set: { status: "submitting", statusAt: new Date(), "submission.intentAt": new Date(), "submission.intentHash": hash, "submission.intentBy": worker, "submission.auto": Boolean(auto), nextAction: "Submitting" }, $push: { logs: { $each: [logLine("info", "fence", `Submit intent granted (${auto ? "auto" : "approved"}, ${hash})`)], $slice: -MAX_LOGS } } }, { returnDocument: "after" });
    if (!app) {
        const cur = await JobApplication.findOne({ _id: id, owner }).select("status submission approval progress.reviewHash progress.autoGrantedHash").lean();
        const approved = Boolean(cur && cur.approval && cur.approval.approvedAt);
        const why = !cur ? "unknown application"
            : cur.submission && cur.submission.intentAt ? "a submit was already attempted (never repeated)"
            : auto ? (cur.progress && cur.progress.autoGrantedHash === hash ? `status is ${cur.status}` : "automatic submission was not granted for this form")
            : cur.status !== "awaiting_approval" ? `status is ${cur.status}`
            : !approved ? "not approved"
            : "the approved review does not match this form";
        return { ok: false, reason: why };
    }
    // Recorded as soon as Submit may be pressed: whatever happens next, this role is never applied to a second time.
    await done.remember(owner, { company: app.company, title: app.title, location: app.location, url: app.url, ref: app._id, confirmed: false });
    return { ok: true };
}

async function submitted(owner, id, worker, { evidence = {}, confirmed = true } = {}) {
    const app = await leased(owner, id, worker);
    if (app.status !== "submitting") throw err(409, `Not submitting (it is ${app.status}).`);
    const ev = { kind: String(evidence.kind || ""), url: String(evidence.url || "").slice(0, 500), text: String(evidence.text || "").slice(0, 400), applicationId: String(evidence.applicationId || "").slice(0, 80), screenshot: String(evidence.screenshot || "").slice(0, 300) };
    const to = confirmed && (ev.text || ev.applicationId || ev.kind === "url") ? "submitted" : "submission_unconfirmed";
    const coded = to !== "submitted" && CODE_TEXT.test(ev.text);
    // "Candidates may not apply more than 5 times in any 180 day span": the company will take it again after that time; it is saved with a timer.
    const cap = to !== "submitted" && APPLY_CAP.exec(ev.text);
    const waitDays = cap ? Math.min(400, Math.max(1, Number(cap[2] || cap[3]) || 180)) : 0;
    const retryAt = waitDays ? new Date(Date.now() + waitDays * 86400e3) : null;
    // Never confirmed and stopped at a check only you can pass: it waits to be filled again while you are there.
    const held = coded ? "email_code" : "";
    const res = await move(owner, id, to, "worker", { from: "submitting", extra: { waitsForYou: held, ...(retryAt ? { retryAt, error: { category: "apply_limit", message: ev.text, at: new Date() }, nextAction: `The company allows only a few applications in ${waitDays} days: this one is filled again on ${retryAt.toISOString().slice(0, 10)}` } : {}), ...(coded ? { error: { category: "email_code", message: ev.text, at: new Date() } } : {}), "submission.clickedAt": new Date(), "submission.confirmedAt": to === "submitted" ? new Date() : null, "submission.evidence": ev, "submission.outcome": to === "submitted" ? "confirmed" : "unconfirmed", appliedAt: new Date(), followUpAt: new Date(Date.now() + 7 * 86400000), nextAction: to === "submitted" ? "Wait for a reply (follow up in 7 days)" : held ? "Not submitted: waits for you. Press the button on the Jobs page to type the code." : "Check the company site or your email: confirmation was not seen", "lease.worker": "", "lease.until": null }, note: to === "submitted" ? `confirmed by ${ev.kind}` : "no confirmation evidence" });
    if (to === "submitted") {
        await done.remember(owner, { company: app.company, title: app.title, location: app.location, url: app.url, ref: app._id });
        await JobApplication.updateOne({ _id: app._id }, { $set: { waitsForYou: "" } });
    }
    return res;
}

/** What you do next when the worker stops (shown on the Hub). The worker never gets past these checks itself. */
const NEXT_STEP = {
    captcha: "The form has a CAPTCHA: open it and apply yourself (the worker never solves these).",
    captcha_invisible: "The form has a hidden human check: open it and apply yourself.",
    access_denied: "The site's bot protection blocked the browser: apply yourself on the site.",
    login_required: "The site wants you to sign in or create an account: do that yourself on the laptop, then retry.",
    mfa: "The site asked for a sign-in code: enter it yourself, then retry.",
    email_code: "The site sent a code by email: enter it yourself, then retry.",
    already_applied: "The site says you already applied for this job.",
    application_cap: "The site's limit on applications was reached.",
    closed: "The job is no longer open.",
    not_found: "The job page was not found: check the link.",
    error_page: "The page did not open: check the link, then retry.",
    unsupported: "This form is not supported yet: apply yourself.",
    fill_failed: "Some fields could not be filled: see the log, then retry.",
    rejected_on_submit: "The site showed an error after Submit: check the form yourself.",
    already_clicked: "Submit had already been clicked once: check whether it went through."
};
const nextStepFor = (category) => NEXT_STEP[category] || `Needs your attention (${category}).`;

/** The site's own wording for an emailed code, and the tablet's (jobfill.js blockers), which it sends when you are not there. */
const CODE_TEXT = /(verification|security) code|code or link sent to your (email|phone)/i;

/** Only an emailed code is waited for. A CAPTCHA, a sign-in or two-step check takes the job off the list (your word, 16 Dec 2026). */
const HOLD = ["email_code"];
const GONE = ["captcha", "captcha_invisible", "mfa", "login_required", "access_denied"];

/** Stopped at an emailed code but never marked as waiting. */
const UNMARKED = { status: "submission_unconfirmed", waitsForYou: { $in: ["", null] }, $or: [{ "error.category": "email_code" }, { "submission.evidence.text": CODE_TEXT }] };

/** You are here: every job waiting for a code or CAPTCHA goes back in line, one after another. -> how many are waiting */
async function startAssist(owner, now = Date.now()) {
    await JobAutopilotSettings.updateOne({ owner }, { $set: { assistUntil: new Date(now + 30 * 60000) } });
    // Ones stopped at an emailed code before this flag existed wait too.
    await JobApplication.updateMany({ owner, ...UNMARKED }, { $set: { waitsForYou: "email_code" } });
    const q = { owner, waitsForYou: { $in: HOLD }, status: { $in: ["needs_input", "submission_unconfirmed"] }, "emails.0": { $exists: false } };
    const r = await JobApplication.updateMany(q, { $set: { status: "ready_to_apply", statusAt: new Date(now), attempts: 0, tabletSentAt: null, "submission.intentAt": null, "submission.outcome": "", appliedAt: null, nextAction: "Waiting for its turn (you asked)", "lease.worker": "", "lease.until": null } });
    return r.modifiedCount || 0;
}
const waitingForYou = (owner) => JobApplication.countDocuments({ owner, $or: [{ waitsForYou: { $in: HOLD }, status: { $in: ["needs_input", "submission_unconfirmed", "ready_to_apply"] } }, UNMARKED] });

const TRANSIENT = /HTTP 5\d\d|timed? ?out|unable to resolve|failed to connect|connection (reset|refused|abort)|unexpected end of stream/i;

async function fail(owner, id, worker, { category = "error", message = "", retry = false } = {}) {
    const app = await leased(owner, id, worker);
    // A failure after the fence can never be retried automatically: the click may have gone through.
    // The server restarting or the network dropping is not the form's fault: back in line without using up an attempt (six times at most).
    if (app.status === "filling" && category === "crash" && TRANSIENT.test(String(message)) && (app.logs || []).filter((l) => /^released: server unreachable/.test(l.msg || "") || /released: server unreachable/.test(l.msg || "")).length < 6) return release(owner, id, worker, { reason: `server unreachable (${String(message).slice(0, 80)})` });
    // The form refused the Submit (it is still on the screen with its errors): nothing was sent, so it does not count as an application.
    if (app.status === "submitting" && category === "rejected_on_submit") await require("./done").refuse([id]);
    if (app.status === "submitting" && category === "rejected_on_submit") return move(owner, id, "failed", "worker", { from: "submitting", extra: { error: { category, message: String(message).slice(0, 400), at: new Date() }, "submission.intentAt": null, "submission.outcome": "rejected", nextAction: nextStepFor(category), "lease.worker": "", "lease.until": null }, note: `${category}: ${message}` });
    if (app.status === "submitting") return move(owner, id, "submission_unconfirmed", "worker", { from: "submitting", extra: { error: { category, message: String(message).slice(0, 400), at: new Date() }, "submission.outcome": "error", nextAction: "Check whether it was submitted", "lease.worker": "", "lease.until": null }, note: `error during submit: ${message}` });
    // A CAPTCHA / bot check / sign-in / emailed code: never retried, and the site is left alone from now on.
    await formFailures.record(owner, "company", message);
    if (app.status === "filling" && HOLD.includes(category)) return move(owner, id, "needs_input", "worker", { from: "filling", extra: { waitsForYou: category, pendingQuestions: [], attempts: 0, error: { category, message: String(message).slice(0, 400), at: new Date() }, nextAction: "Waits for you: press the button on the Jobs page", "lease.worker": "", "lease.until": null }, note: `waits for you: ${category}` });
    const gate = require("./siteGate");
    const leave = Boolean(gate.LEAVE[category]);
    if (leave) await gate.remember(owner, app.applyUrl || app.url, category);
    const to = retry && !leave && app.attempts < MAX_ATTEMPTS ? "ready_to_apply" : "failed";
    return move(owner, id, to, "worker", { from: app.status, extra: { error: { category, message: String(message).slice(0, 400), at: new Date() }, nextAction: to === "failed" ? nextStepFor(category) + (leave ? " Autopilot leaves this site from now on." : "") : "Retrying", "lease.worker": "", "lease.until": null }, note: `${category}: ${message}` });
}

/** The tablet gave the screen back (a WhatsApp reminder needed it) before Submit: back in line, without using up an attempt. */
async function release(owner, id, worker, { reason = "" } = {}) {
    const app = await leased(owner, id, worker);
    if (app.status !== "filling") return app.toObject();
    return move(owner, id, "ready_to_apply", "worker", { from: "filling", extra: { attempts: Math.max(0, (app.attempts || 1) - 1), tabletSentAt: null, nextAction: "Back in line", "lease.worker": "", "lease.until": null }, note: `released: ${String(reason || "the tablet was needed").slice(0, 200)}` });
}

/** Expired leases go back in line; an interrupted submit is never retried. Questions you answered release their applications. */
const MAX_INPUT_LOOPS = 3;
const UNANSWERED_MS = 12 * 3600 * 1000;
const APPLY_CAP = /(?:more than|over)\s+\d+\s+times\s+in\s+any\s+(\d+)[- ]day|(\d+)\s+days?\s+have\s+passed\s+since\s+submitting/i;
/** Applications a company refused for its apply limit whose waiting time is over: back in line, filled and checked again. */
async function retryDue(now = Date.now()) {
    const due = await JobApplication.updateMany({ status: "submission_unconfirmed", "error.category": "apply_limit", retryAt: { $lte: new Date(now) } },
        { $set: { status: "ready_to_apply", statusAt: new Date(now), retryAt: null, attempts: 0, appliedAt: null, "submission.intentAt": null, "submission.outcome": "", nextAction: "", "lease.worker": "", "lease.until": null, "progress.reviewHash": "", "progress.verifiedHash": "", "progress.autoGrantedHash": "" }, $unset: { error: "" } });
    return due.modifiedCount || 0;
}
const LOOP_NOTE = "Its answers arrived 3 times and the form still asked again: check the answers or fill it yourself";
async function recover(now = Date.now()) {
    const expired = new Date(now);
    await retryDue(now).catch(() => 0);
    // Refused forms saved earlier as "unconfirmed": they were never sent.
    await JobApplication.updateMany({ status: "submission_unconfirmed", "error.category": "rejected_on_submit" }, { $set: { status: "failed", statusAt: expired, "submission.intentAt": null, "submission.outcome": "rejected", appliedAt: null, nextAction: NEXT_STEP.rejected_on_submit } });
    await require("./done").refuse((await JobApplication.find({ status: { $in: ["failed", "withdrawn"] }, "error.category": "rejected_on_submit" }).select("_id").lean()).map((a) => a._id));
    const stuckSubmit = await JobApplication.find({ status: "submitting", "lease.until": { $lt: expired } }).select("_id owner").lean();
    for (const a of stuckSubmit) await move(a.owner, a._id, "submission_unconfirmed", "system", { from: "submitting", extra: { "submission.outcome": "interrupted", nextAction: "The worker stopped while submitting: check whether it went through", "lease.worker": "", "lease.until": null }, note: "lease expired during submit" }).catch(() => {});
    const stuck = await JobApplication.find({ status: "filling", "lease.until": { $lt: expired } }).select("_id owner attempts").lean();
    for (const a of stuck) await move(a.owner, a._id, a.attempts >= MAX_ATTEMPTS ? "failed" : "ready_to_apply", "system", { from: "filling", extra: { "lease.worker": "", "lease.until": null, ...(a.attempts >= MAX_ATTEMPTS ? { error: { category: "worker_lost", message: "The worker stopped reporting 3 times", at: new Date() } } : {}) }, note: "lease expired (worker stopped)" }).catch(() => {});
    // The test run: forms that were waiting for your approval, or failed before today's fixes, get one new pass.
    if (NO_APPROVAL_TEST.max && now >= NO_APPROVAL_TEST.from && now < NO_APPROVAL_TEST.until) {
        const before = new Date(NO_APPROVAL_TEST.from), again = { "lease.worker": "", "lease.until": null, tabletSentAt: null, nextAction: "Waiting for its turn" };
        for (const a of await JobApplication.find({ status: "awaiting_approval", "approval.approvedAt": null, statusAt: { $lt: before } }).select("_id owner").lean())
            await move(a.owner, a._id, "ready_to_apply", "system", { from: "awaiting_approval", extra: again, note: "test run without approval" }).catch(() => {});
        await JobApplication.updateMany({ status: "failed", statusAt: { $lt: before }, "submission.intentAt": null, "error.category": { $in: ["fill_failed", "crash", "worker_lost"] } }, { $set: { ...again, status: "ready_to_apply", statusAt: new Date(now), attempts: 0, error: null } });
    }
    // Applications waiting for answers you have now given.
    const waiting = await JobApplication.find({ status: "needs_input" }).select("_id owner pendingQuestions inputLoops").lean();
    let released = 0;
    for (const a of waiting) {
        const ids = (a.pendingQuestions || []).map((q) => q.questionId).filter(Boolean);
        if (!ids.length) continue;   // a required field nothing can answer: it stays with you (refilling it would loop for ever)
        // Only real answers release it: a question that was dismissed would be asked again by the next fill, for ever.
        const answered = await LiQuestion.countDocuments({ _id: { $in: ids }, status: "answered" });
        // The same form came back with questions after their answers arrived three times: it stays with you instead of looping on the tablet.
        if (answered >= ids.length && (a.inputLoops || 0) >= MAX_INPUT_LOOPS) { await JobApplication.updateOne({ _id: a._id, nextAction: { $ne: LOOP_NOTE } }, { $set: { nextAction: LOOP_NOTE } }); continue; }
        if (answered >= ids.length) { await move(a.owner, a._id, "ready_to_apply", "system", { from: "needs_input", extra: { pendingQuestions: [], attempts: 0, inputLoops: (a.inputLoops || 0) + 1, nextAction: "Waiting for its turn" }, note: "your answers arrived" }).catch(() => {}); released++; }
    }
    // A form nobody can answer does not wait for ever (your instruction of 16 Dec 2026): after UNANSWERED_MS it is left out (kept, marked
    // withdrawn, never sent) when nothing can release it: no question to answer, the same questions again and again, or the models tried
    // and could not. Forms held for your codes (waitsForYou) and forms already sent are not touched.
    const old = await JobApplication.find({ status: "needs_input", "submission.intentAt": null, waitsForYou: { $in: ["", null] }, statusAt: { $lt: new Date(now - UNANSWERED_MS) } }).select("_id pendingQuestions inputLoops").lean();
    let leftOut = 0;
    for (const a of old) {
        const ids = (a.pendingQuestions || []).map((q) => q.questionId).filter(Boolean);
        const stuckFor = !ids.length || (a.inputLoops || 0) >= MAX_INPUT_LOOPS
            || await LiQuestion.exists({ _id: { $in: ids }, $or: [{ status: "ignored" }, { status: "pending", autoResolveAttempts: { $gte: 1 } }] });
        if (!stuckFor) continue;
        const r = await JobApplication.updateOne({ _id: a._id, status: "needs_input" }, {
            $set: { status: "withdrawn", statusAt: new Date(now), nextAction: "Left out automatically: it needs an answer that could not be given" }
        });
        leftOut += r.modifiedCount;
    }
    return { submitInterrupted: stuckSubmit.length, requeued: stuck.length, released, leftOut };
}

async function setStatus(owner, id, to, { note = "" } = {}) {
    const extra = {};
    if (to === "ready_to_apply") Object.assign(extra, { attempts: 0, inputLoops: 0, error: null, "approval.approvedAt": null, "approval.approvedHash": "", nextAction: "Waiting for its turn" });
    if (to === "submitted") Object.assign(extra, { "submission.outcome": "confirmed_by_you", "submission.confirmedAt": new Date() });
    if (to === "withdrawn") Object.assign(extra, { "lease.worker": "", "lease.until": null });
    const moved = await move(owner, id, to, "user", { extra, note: note || "changed on the website" });
    if (to === "submitted") {
        const app = await JobApplication.findOne({ _id: id, owner }).select("company title location url").lean();
        if (app) await done.remember(owner, { company: app.company, title: app.title, location: app.location, url: app.url, ref: app._id });
    }
    return moved;
}

/** After a change to your resumes: jobs still waiting in line get the resume that now fits; those no resume wants leave the line. */
async function reassignResumes(owner, categories = {}) {
    const list = await resumeList(owner);
    let moved = 0, parked = 0;
    for (const a of await JobApplication.find({ owner, status: "ready_to_apply", "submission.intentAt": null }).select("_id title location resume").lean()) {
        const r = pickResume(list, a, categories);
        if (!r && list.length) {
            parked++;
            await move(owner, a._id, "shortlisted", "user", { from: "ready_to_apply", extra: { nextAction: "No resume is switched on for this location" }, note: "location not on any resume" }).catch(() => {});
        } else if (r && String(r._id) !== String(a.resume || "")) {
            moved++;
            await JobApplication.updateOne({ _id: a._id }, { $set: { resume: r._id, resumeFileName: r.fileName } });
        }
    }
    return { moved, parked };
}

/**
 * Your corrections to an application's answers. remember: they become saved answers for later forms too. resubmit: it goes back in
 * line to be filled and sent again (also one already sent or unconfirmed: that is your own click, after a warning on the website).
 */
async function editAnswers(owner, id, { answers = [], remember = false, resubmit = false } = {}) {
    const app = await JobApplication.findOne({ _id: id, owner }).lean();
    if (!app) throw err(404, "Unknown application.");
    if (["filling", "submitting"].includes(app.status)) throw err(409, "The tablet is on this form right now: try again in a few minutes.");
    const fields = new Map(((app.progress && app.progress.fields) || []).map((f) => [f.label, f]));
    const changed = (Array.isArray(answers) ? answers : []).slice(0, 80)
        .map((a) => ({ label: String((a && a.label) || ""), value: String((a && a.value) ?? "").trim().slice(0, 2000) }))
        .filter((a) => fields.has(a.label) && a.value);
    if (!changed.length && !resubmit) throw err(400, "Nothing was changed.");
    const overrides = new Map((app.overrides || []).map((o) => [o.label, o.value]));
    for (const a of changed) overrides.set(a.label, a.value);
    if (remember) {
        const brain = require("../liBrain");
        for (const a of changed) {
            const q = await brain.remember(owner, { label: a.label, kind: fields.get(a.label).kind || "text", options: [] });
            await brain.teach(owner, q._id, a.value, "web");
        }
    }
    const set = { overrides: [...overrides].map(([label, value]) => ({ label, value })) };
    let note = `You corrected ${changed.length} answer(s)`;
    if (resubmit) {
        Object.assign(set, { status: "ready_to_apply", statusAt: new Date(), userResubmit: true, attempts: 0, error: null, tabletSentAt: null, reportedAt: null, answerCache: [], "lease.worker": "", "lease.until": null,
            "submission.intentAt": null, "submission.intentHash": "", "submission.auto": false, "submission.outcome": "", "approval.approvedAt": null, "approval.approvedHash": "",
            "progress.reviewHash": "", "progress.reviewParts": [], "progress.autoGrantedHash": "", nextAction: "Waiting to be filled again with your changes" });
        const before = app.submission && app.submission.intentAt ? `; it was ${app.status.replace(/_/g, " ")} on ${new Date(app.submission.intentAt).toISOString().slice(0, 16)}Z` : "";
        note += `; you asked to submit it again${before}`;
    }
    await JobApplication.updateOne({ _id: id, owner }, { $set: set, $push: { logs: { $each: [logLine("info", "edit", note)], $slice: -MAX_LOGS } } });
    return { changed: changed.length, resubmit };
}

/** Applications that failed leave the list (kept as withdrawn, so the same job is not queued again). LinkedIn's failed ones too. */
async function removeFailed(owner, now = Date.now()) {
    // Forms still waiting at such a check from before go too.
    const stuck = { owner, status: "needs_input", waitsForYou: { $in: GONE }, "submission.intentAt": null };
    if (await JobApplication.exists(stuck)) await JobApplication.updateMany(stuck, { $set: { status: "failed", waitsForYou: "" } });
    // Only when there is something to remove: building the log line records it, and every minute's empty run counted as an error.
    const r = !await JobApplication.exists({ owner, status: "failed", "submission.intentAt": null }) ? {} : await JobApplication.updateMany({ owner, status: "failed", "submission.intentAt": null }, { $set: { status: "withdrawn", statusAt: new Date(now), nextAction: "Removed: it could not be filled" }, $push: { logs: { $each: [logLine("info", "removed", "Removed because it failed")], $slice: -MAX_LOGS } } });
    const li = await require("../../models/liJob").updateMany({ owner, status: "failed" }, { $set: { status: "skipped" } });
    return { company: r.modifiedCount || 0, linkedin: li.modifiedCount || 0 };
}

/** Why an application should not be in line: a place outside your countries, or a title that is none of your roles. "" = it fits. */
async function notWanted(app, settings, source = "") {
    if (app.userResubmit || source === "manual" || app.source === "manual") return "";
    const { elsewhere, roleFits, citizensOnly } = require("./discovery");
    const description = app.description ?? (app.posting ? (await JobPosting.findOne({ _id: app.posting, owner: app.owner }).select("description").lean())?.description : "");
    if (citizensOnly(description, app.location)) return "Needs US citizenship or a security clearance";
    const prefs = settings.preferences || {};
    // A US security clearance is for US citizens only.
    if (/ts\/sci|security clearance|clearance required|polygraph/i.test(app.title || "")) return "Needs a US security clearance";
    if (/\b(korean|japanese|mandarin|chinese|german|french|spanish|portuguese|arabic|thai|vietnamese|italian|dutch|turkish|polish|hebrew)[- ](speaking|speaker)\b/i.test(app.title || "")) return "Needs a language you do not speak";
    // A title written in Korean, Japanese, Chinese, Thai, Arabic or Cyrillic means the form is in that language too.
    if (/[\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(app.title || "")) return "Posted in a language you do not read";
    if (/\b(werkstudent\w*|praktik(um|ant)\w*|\w*entwickler\w*|sachbearbeiter\w*|mitarbeiter\w*|d[ée]veloppeur\w*|ing[ée]nieur\w*|stagiaire)\b/i.test(app.title || "")) return "Posted in a language you do not read";
    // Sales jobs are not your work, whatever else the title says ("AI Sales Specialist").
    if (/\bsales\b/i.test(app.title || "") && !(prefs.targetRoles || []).some((r) => /sales/i.test(r))) return "A sales job";
    if (elsewhere(app.location, (prefs.countries || []).length ? [...prefs.countries] : ["india"], app.title)) return `Outside your countries: ${app.location}`;
    // LinkedIn's company jobs came from your own searches: only the place is checked.
    if (app.source === "linkedin") return "";
    const roles = [...(prefs.targetRoles || [])];
    if (!roles.length) return "";
    for (const r of await resumeList(app.owner)) if (r.enabled !== false) roles.push(...(r.categories || []));
    return roleFits(app.title, roles) ? "" : "Not one of your job titles";
}

/** Takes jobs that do not fit out of the line (those found before the rules were tightened). */
async function dropUnwanted(owner, settings, now = Date.now()) {
    let n = 0;
    const q = { owner, "submission.intentAt": null, status: { $in: ["ready_to_apply", "awaiting_approval", "needs_input"] } };
    for (const a of await JobApplication.find(q).select("owner title location source userResubmit posting").lean()) {
        const why = await notWanted(a, settings);
        if (!why) continue;
        n++;
        await JobApplication.updateOne({ _id: a._id, "submission.intentAt": null }, { $set: { status: "withdrawn", statusAt: new Date(now), nextAction: `Removed: ${why}`, "approval.approvedAt": null }, $push: { logs: { $each: [logLine("info", "removed", why)], $slice: -MAX_LOGS } } });
    }
    return n;
}

/** An acknowledgement ("Thank you for your application") once read as an interview or a rejection: back to submitted. */
async function repairEmailStatus(owner, now = Date.now()) {
    const ACK = /thank(s| you) for (applying|your application)|application (has been )?(received|submitted)/i;
    const NEWS = /interview|shortlist|assessment|offer|regret|unfortunately|not (moving|selected)|update on/i;
    let n = 0;
    // Mail that was never about this application: an advert, or (for a short company name once matched inside other words) a
    // message that does not name the company. A status that rested only on those goes back to what the site itself showed.
    const { PROMO } = require("./emailLink");
    const own = String((await require("../../models/liGmailLink").findOne({ owner }).select("email").lean())?.email || "").toLowerCase();
    for (const a of await JobApplication.find({ owner, status: { $in: ["interview", "assessment_received", "offer_received", "rejected"] }, "emails.0": { $exists: true } }).select("company status emails submission").lean()) {
        const name = String(a.company || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim();
        const short = name.length > 0 && name.length <= 4;
        const named = new RegExp(`(^|[^a-z0-9])${name}([^a-z0-9]|$)`, "i");
        const wrong = a.emails.filter((e) => PROMO.test(`${e.from} ${e.subject}`) || (own && String(e.from || "").toLowerCase().includes(own)) || (short && !named.test(`${e.from} ${e.subject}`)));
        if (!wrong.length) continue;
        const left = a.emails.filter((e) => !wrong.includes(e));
        const set = { emails: left };
        if (left.every((e) => e.eventType === "confirmation")) Object.assign(set, { status: left.length || (a.submission && a.submission.outcome === "confirmed") ? "submitted" : "submission_unconfirmed", statusAt: new Date(now), nextAction: "" });
        await JobApplication.updateOne({ _id: a._id }, { $set: set, $push: { logs: { $each: [logLine("info", "email", `${wrong.length} mail(s) were not about this application: removed`)], $slice: -MAX_LOGS } } });
        await require("../../models/reminder").updateMany({ jobApplicationId: a._id, status: { $in: ["draft", "scheduled"] } }, { $set: { status: "cancelled" } });
        n++;
    }
    for (const a of await JobApplication.find({ owner, status: { $in: ["interview", "rejected"] }, "emails.0": { $exists: true } }).select("status emails submission").lean()) {
        const sent = a.submission && a.submission.intentAt ? +new Date(a.submission.intentAt) : 0;
        if (!sent || !a.emails.every((e) => ACK.test(e.subject) && !NEWS.test(e.subject) && Math.abs(+new Date(e.receivedAt) - sent) < 2 * 3600000)) continue;
        await JobApplication.updateOne({ _id: a._id }, { $set: { status: "submitted", statusAt: new Date(now), nextAction: "", "emails.$[].eventType": "confirmation" }, $push: { logs: { $each: [logLine("info", "email", `was "${a.status}" from an acknowledgement email: back to submitted`)], $slice: -MAX_LOGS } } });
        await require("../../models/reminder").updateMany({ jobApplicationId: a._id, status: { $in: ["draft", "scheduled"] } }, { $set: { status: "cancelled" } });
        n++;
    }
    return n;
}

/** Questions a waiting application needs that were set aside without ever reaching you: open again, to be answered or asked. */
/** Once, after a fix: forms that could not be filled or sent (nothing was ever submitted) are tried again. -> how many */
async function reviveFailed(owner, now = Date.now()) {
    const r = await JobApplication.updateMany(
        { owner, status: "withdrawn", "submission.intentAt": null, "error.category": { $in: ["fill_failed", "no_submit_button", "submit_covered", "unsupported"] }, statusAt: { $gte: new Date(now - 3 * 86400000) } },
        { $set: { status: "ready_to_apply", statusAt: new Date(now), attempts: 0, error: null, tabletSentAt: null, "lease.worker": "", "lease.until": null, "approval.approvedAt": null, nextAction: "Waiting for its turn" }, $push: { logs: { $each: [logLine("info", "status", "Tried again after a fix")], $slice: -MAX_LOGS } } });
    return r.modifiedCount || 0;
}

/** Once: the line is emptied of forms never tried, so it is filled again under today's rules. Nothing sent is touched. -> how many */
async function refreshLine(owner) {
    const q = { owner, status: "ready_to_apply", "submission.intentAt": null, attempts: 0, userResubmit: { $ne: true } };
    const rows = await JobApplication.find(q).select("posting").lean();
    if (!rows.length) return 0;
    const r = await JobApplication.deleteMany({ ...q, _id: { $in: rows.map((a) => a._id) } });
    await JobPosting.updateMany({ owner, _id: { $in: rows.map((a) => a.posting).filter(Boolean) }, status: "applying" }, { $set: { status: "discovered" } });
    return r.deletedCount || 0;
}

/** Once, on your word: everything waiting for you is set aside (forms marked withdrawn, open questions ignored; nothing deleted). */
async function clearWaiting(owner, now = Date.now()) {
    const LiQuestion = require("../../models/liQuestion");
    const forms = await JobApplication.updateMany({ owner, status: { $in: ["needs_input", "awaiting_approval"] }, "submission.intentAt": null },
        { $set: { status: "withdrawn", statusAt: new Date(now), nextAction: "Cleared by you", pendingQuestions: [], "approval.approvedAt": null }, $push: { logs: { $each: [logLine("info", "removed", "Cleared from Waiting for you")], $slice: -MAX_LOGS } } });
    const open = await LiQuestion.find({ owner, status: "pending" }).lean();
    await LiQuestion.updateMany({ _id: { $in: open.map((q) => q._id) } }, { $set: { status: "ignored", ignoredReason: "Cleared by you" } });
    for (const q of open) { try { await require("../linkedin").clearQuestionMessage(owner, q); } catch { /* the Telegram message may be gone */ } }
    return { forms: forms.modifiedCount || 0, questions: open.length };
}

/** Once, on your word (14 Dec 2026): failed and withdrawn forms from before are deleted for good. The applied register, and any form
 *  an email came for, stay. -> how many */
async function purgeOld(owner, before = Date.now()) {
    const r = await JobApplication.deleteMany({ owner, status: { $in: ["failed", "withdrawn"] }, statusAt: { $lt: new Date(before) }, "emails.0": { $exists: false } });
    return r.deletedCount || 0;
}

async function reviveQuestions(owner) {
    const LiQuestion = require("../../models/liQuestion");
    const ids = (await JobApplication.find({ owner, status: "needs_input" }).select("pendingQuestions").lean()).flatMap((a) => (a.pendingQuestions || []).map((p) => p.questionId)).filter(Boolean);
    if (!ids.length) return 0;
    return (await LiQuestion.updateMany({ _id: { $in: ids }, owner, status: "ignored" }, { $set: { status: "pending", ignoredReason: "", source: "telegram", autoResolvingAt: null, askedAt: null, tgMessageId: null }, $unset: { answer: "" } })).modifiedCount;
}

/**
 * The models' check queue: forms the rule checks passed wait here (awaiting_approval, verifyHash set). The local models read each form
 * against your facts; good -> approved for this exact state, so the tablet fills it again and sends it; doubted -> it waits for you.
 * No model answering three times -> the rule checks stand and it goes. 3 forms at a time. -> number checked.
 */
async function verifyQueue(owner, { limit = 3, complete } = {}) {
    const brain = require("../liBrain"), li = require("../linkedin");
    const rows = await JobApplication.find({ owner, status: "awaiting_approval", "approval.approvedAt": null, "progress.verifyHash": { $ne: "" }, $expr: { $ne: ["$progress.verifyHash", "$progress.verifiedHash"] } }).sort({ statusAt: 1 }).limit(limit);
    if (!rows.length) return 0;
    const profile = li.profileOf(await li.settingsOf(owner));
    let n = 0;
    for (const a of rows) {
        const hash = a.progress.verifyHash;
        // One form never holds the queue: the check has 2 minutes, and a form that has waited 30 minutes goes on its rule checks.
        const late = Date.now() - new Date(a.statusAt || 0).getTime() > 30 * 60000;
        const v = await Promise.race([
            brain.verifyAnswers((a.progress.verifyItems || []).map((x) => ({ label: x.label, value: x.value })), profile, complete ? { complete } : {}),
            new Promise((r) => setTimeout(() => r({ checked: false, bad: [], timeout: true }), 120000))
        ]).catch(() => ({ checked: false, bad: [] }));
        if (late && !v.checked) v.tries = 9;
        if (!v.checked && !late && (a.progress.verifyTries || 0) < 2) { await JobApplication.updateOne({ _id: a._id }, { $inc: { "progress.verifyTries": 1 } }); continue; }
        if (v.bad.length) {
            await JobApplication.updateOne({ _id: a._id }, { $set: { "progress.verifiedHash": hash, "progress.verifyHash": "" } });
            await move(owner, a._id, "needs_input", "system", { from: "awaiting_approval", extra: { nextAction: `The models doubt: ${v.bad.slice(0, 3).join("; ").slice(0, 200)}` }, note: `The models doubted ${v.bad.length} answer(s): ${v.bad.join("; ").slice(0, 300)}` });
        } else {
            await JobApplication.updateOne({ _id: a._id }, { $set: { "progress.verifiedHash": hash, "approval.approvedAt": new Date(), "approval.approvedHash": hash, "approval.approvedBy": v.checked ? "models" : "rules", "progress.autoGrantedHash": hash } });
            await log(a._id, "info", "verify", v.checked ? "The models checked every answer: it goes" : "No model could check; the rule checks stand: it goes");
        }
        n++;
    }
    return n;
}

module.exports = { retryDue, APPLY_CAP, verifyQueue, startAssist, waitingForYou, purgeOld, clearWaiting, refreshLine, reviveFailed, reviveQuestions, wrongFacts, repairEmailStatus, notWanted, dropUnwanted, editAnswers, removeFailed, reassignResumes, NO_APPROVAL_TEST, testBlockers, DAILY_SUBMITS, MOVES, ACTIVE, DONE, LEASE_MS, MAX_ATTEMPTS, canMove, move, create, claim, heartbeat, leased, progress, reachedReview, autoSubmitBlockers, keepAnswers, approve, submitIntent, submitted, fail, release, recover, setStatus, duplicateOf, reviewHash, maskValue, log };

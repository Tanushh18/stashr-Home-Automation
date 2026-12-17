const mongoose = require("mongoose");

/*
 * One application in the Stashr Jobs Autopilot tracker. The state machine (allowed moves, who may make them) lives in
 * utils/jobs/applications.js; this is only the record.
 *
 * Statuses (the 14 the tracker shows, plus 3 working states):
 *   discovered shortlisted matching ready_to_apply filling awaiting_approval submitted submission_unconfirmed
 *   assessment_received interview rejected withdrawn offer_received selected
 *   needs_input  the worker stopped: a question only you can answer (pendingQuestions)
 *   submitting   the submit fence was passed; the worker is clicking Submit right now (never retried automatically)
 *   failed       the automation failed (error.category says why); retry puts it back to ready_to_apply
 *
 * Idempotency: `idempotencyKey` (owner + canonical apply URL) is unique, so the same apply page is never tracked twice, and
 * `submission.intentAt` is set exactly once by an atomic update before Submit is clicked: a retry after a crash can never click
 * Submit a second time (it becomes submission_unconfirmed for you to check).
 */
const STATUSES = ["discovered", "shortlisted", "matching", "ready_to_apply", "filling", "needs_input", "awaiting_approval", "submitting",
    "submitted", "submission_unconfirmed", "assessment_received", "interview", "rejected", "withdrawn", "offer_received", "selected", "failed"];

const fieldSchema = new mongoose.Schema({
    key: String, label: String, kind: String, required: Boolean, section: String,
    category: String, sensitive: Boolean,
    value: String,                 // what was filled, whole (the website shows it); Telegram masks it (applications.maskValue)
    source: String,                // profile | resume | bank | seed | llm | user | default | none
    confidence: Number, verified: Boolean, ok: Boolean, note: String
}, { _id: false });

const jobApplicationSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    posting: { type: mongoose.Schema.Types.ObjectId, ref: "JobPosting", default: null, index: true },
    company: { type: String, default: "" },
    title: { type: String, default: "" },
    location: { type: String, default: "" },
    country: { type: String, default: "" },
    url: { type: String, default: "" },
    applyUrl: { type: String, default: "" },
    ats: { type: String, default: "custom" },
    inputLoops: { type: Number, default: 0 },   // how many times answers arrived and the form still asked again (3: it is left with you, so the tablet never loops on one form)
    source: { type: String, default: "" },
    status: { type: String, enum: STATUSES, default: "shortlisted", index: true },
    statusAt: { type: Date, default: Date.now },
    mode: { type: String, enum: ["assisted", "auto"], default: "assisted" },
    idempotencyKey: { type: String, required: true },
    dedupeKey: { type: String, required: true, index: true },
    matchScore: { type: Number, default: null },
    tabletSentAt: { type: Date, default: null },                // when it was last sent to the Hub tablet (utils/jobs/tablet.js)
    matchWhy: { type: String, default: "" },
    resume: { type: mongoose.Schema.Types.ObjectId, ref: "CandidateResume", default: null },
    resumeFileName: { type: String, default: "" },
    generatedResume: { type: mongoose.Schema.Types.ObjectId, ref: "GeneratedResume", default: null },   // the resume written for this job (what was sent)
    retryAt: { type: Date, default: null },            // a company that allows only N applications in D days refused this one: it is filled again at this date
    resumeByModel: { type: Boolean, default: false },   // the resume wording came from a model (checked against the resume); false: rules only
    lease: { worker: { type: String, default: "" }, until: { type: Date, default: null } },
    attempts: { type: Number, default: 0 },
    progress: {
        step: { type: String, default: "" }, stepIndex: { type: Number, default: 0 }, stepsSeen: { type: [String], default: [] },
        fields: { type: [fieldSchema], default: [] }, filled: { type: Number, default: 0 }, required: { type: Number, default: 0 },
        missingRequired: { type: [String], default: [] }, validationErrors: { type: [String], default: [] },
        resumeUploaded: { type: Boolean, default: false }, resumeShownAs: { type: String, default: "" },
        blockers: { type: [{ kind: String, text: String, _id: false }], default: [] },
        verifyHash: { type: String, default: "" }, verifiedHash: { type: String, default: "" }, verifyTries: { type: Number, default: 0 }, verifyItems: { type: [{ label: String, value: String, _id: false }], default: [] },
        reviewHash: { type: String, default: "" }, reviewParts: { type: [String], default: [] }, autoGrantedHash: { type: String, default: "" }, at: { type: Date, default: null }
    },
    // The answers put in on the first fill (field label -> value), used again on every refill so an approved form stays the same.
    answerCache: { type: [{ _id: false, label: String, value: String }], default: [] },
    // Answers you corrected on the website (they win over everything), and whether you asked for it to be sent again.
    overrides: { type: [{ _id: false, label: String, value: String }], default: [] },
    userResubmit: { type: Boolean, default: false },
    reportedAt: { type: Date, default: null },                  // when its full details were sent to Telegram
    pendingQuestions: { type: [{ questionId: mongoose.Schema.Types.ObjectId, text: String, kind: String, options: [String], reason: String, _id: false }], default: [] },
    approval: { requestedAt: Date, approvedAt: Date, approvedHash: String, approvedBy: String, rejectedAt: Date, note: String },
    submission: {
        intentAt: { type: Date, default: null }, intentHash: { type: String, default: "" }, intentBy: { type: String, default: "" },
        auto: { type: Boolean, default: false },   // true: sent by automatic mode; false: you approved this exact form
        clickedAt: Date, confirmedAt: Date,
        evidence: { kind: String, url: String, text: String, applicationId: String, screenshot: String },
        outcome: { type: String, default: "" }      // confirmed | unconfirmed | error
    },
    appliedAt: { type: Date, default: null, index: true },
    followUpAt: { type: Date, default: null },
    nextAction: { type: String, default: "" },
    emails: { type: [{ messageId: String, eventType: String, subject: String, from: String, receivedAt: Date, _id: false }], default: [] },
    error: { category: String, message: String, at: Date },
    waitsForYou: { type: String, default: "" },   // a code or CAPTCHA only you can finish: filled again when you press the button
    logs: { type: [{ at: Date, level: String, step: String, msg: String, _id: false }], default: [] },
    notes: { type: String, default: "", maxlength: 4000 }
}, { timestamps: true, minimize: false });

jobApplicationSchema.index({ owner: 1, idempotencyKey: 1 }, { unique: true });
jobApplicationSchema.index({ owner: 1, status: 1, updatedAt: -1 });
jobApplicationSchema.index({ status: 1, "lease.until": 1 });

const JobApplication = require("../utils/tenant").model("JobApplication", jobApplicationSchema);
JobApplication.STATUSES = STATUSES;
module.exports = JobApplication;

/*
 * Keeps the jobs database small. Runs once a night (claimed in the database, so one server does it) and once on request:
 * errors that were looked at, old logs, finished tablet tasks, old dismissed postings and applications that never went out.
 *
 * NEVER touched: the register of applied roles (JobDone), applications that were submitted or whose Submit was pressed, LinkedIn /
 * Naukri jobs that were applied to, and the resume that went with an application.
 */
const DAY = 86400000;
const EventLog = require("../../models/EventLog");
const LiLog = require("../../models/liLog");
const LiJob = require("../../models/liJob");
const JobApplication = require("../../models/jobApplication");
const JobPosting = require("../../models/jobPosting");
const GeneratedResume = require("../../models/generatedResume");
const TabletTask = require("../../models/tabletTask");
const TelegramNotification = require("../../models/TelegramNotification");

const SENT = ["submitted", "submission_unconfirmed", "assessment_received", "interview", "offer_received", "selected", "rejected", "submitting"];

async function run(owner, now = Date.now(), { resetErrors = false } = {}) {
    const ago = (days) => new Date(now - days * DAY);
    const out = {};
    // Errors and warnings: the ones from before today are resolved (their jobs are retried or put aside); old info lines go.
    out.errorLines = (await EventLog.deleteMany({ level: { $in: ["error", "warn"] }, at: { $lt: resetErrors ? new Date(now) : ago(7) } })).deletedCount;
    out.infoLines = (await EventLog.deleteMany({ level: "info", at: { $lt: ago(14) } })).deletedCount;
    out.runLog = (await LiLog.deleteMany({ owner, at: { $lt: ago(14) } })).deletedCount;
    out.tabletTasks = (await TabletTask.deleteMany({ owner, status: { $in: ["done", "failed"] }, createdAt: { $lt: ago(7) } })).deletedCount;
    out.telegram = (await TelegramNotification.deleteMany({ owner, status: "sent", createdAt: { $lt: ago(14) } })).deletedCount;
    // LinkedIn jobs that were only looked at (skipped / failed / never opened): gone after two weeks. Applied ones stay for good.
    out.linkedinJobs = (await LiJob.deleteMany({ owner, status: { $in: ["skipped", "failed", "found"] }, appliedAt: null, updatedAt: { $lt: ago(14) } })).deletedCount;
    // Company applications that never went out.
    const dead = await JobApplication.find({ owner, status: { $in: ["failed", "withdrawn"] }, "submission.intentAt": null, "emails.0": { $exists: false }, statusAt: { $lt: ago(3) } }).select("_id generatedResume").lean();
    if (dead.length) {
        out.applications = (await JobApplication.deleteMany({ _id: { $in: dead.map((a) => a._id) }, status: { $nin: SENT } })).deletedCount;
        out.resumes = (await GeneratedResume.deleteMany({ owner, application: { $in: dead.map((a) => a._id) } })).deletedCount;
    }
    // Postings nobody is working on: dismissed for two weeks and not tied to any application.
    const used = new Set((await JobApplication.distinct("posting", { owner })).map(String));
    const old = await JobPosting.find({ owner, status: "dismissed", updatedAt: { $lt: ago(14) } }).select("_id").limit(5000).lean();
    const free = old.filter((p) => !used.has(String(p._id))).map((p) => p._id);
    if (free.length) out.postings = (await JobPosting.deleteMany({ _id: { $in: free } })).deletedCount;
    return out;
}

module.exports = { run, SENT };

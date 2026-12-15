/* Aggregate applied-job counts for Telegram. No application-level detail is pushed. */
const JobDone = require("../../models/jobDone");
const done = require("./done");
function indiaDate(now = Date.now()) { return new Date(now + 19800000).toISOString().slice(0, 10); }
function indiaStart(date) { return new Date(date + "T00:00:00+05:30"); }
function esc(s) { return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
async function counts(owner, now = Date.now()) {
    await done.backfill(owner);
    const dayStart = indiaStart(indiaDate(now));
    const weekStart = indiaStart(indiaDate(now - 6 * 86400000));
    const base = { owner, via: { $ne: "refused" } };   // lifetime: the register keeps every role ever applied to
    const [total, today, last7Days, unconfirmed, bySource] = await Promise.all([
        JobDone.countDocuments(base),
        JobDone.countDocuments({ ...base, at: { $gte: dayStart } }),
        JobDone.countDocuments({ ...base, at: { $gte: weekStart } }),
        JobDone.countDocuments({ ...base, confirmed: false }),
        JobDone.aggregate([{ $match: base }, { $group: { _id: "$via", count: { $sum: 1 }, unconfirmed: { $sum: { $cond: [{ $eq: ["$confirmed", false] }, 1, 0] } } } }, { $sort: { count: -1 } }])
    ]);
    return { total, today, last7Days, unconfirmed, bySource, since: done.COUNT_FROM, date: indiaDate(now) };
}
function telegramSummary(s) {
    const labels = { linkedin: "LinkedIn", naukri: "Naukri", company: "Company career sites", you: "Manual / other" };
    const rows = (s.bySource || []).map((x) => "• " + esc(labels[x._id] || x._id || "Other") + ": <b>" + Number(x.count || 0) + "</b>");
    return ["<b>📊 Applied jobs</b>", "Today: <b>" + s.today + "</b>", "Last 7 days: <b>" + s.last7Days + "</b>",
        "Total (lifetime): <b>" + s.total + "</b>", "Awaiting confirmation: <b>" + s.unconfirmed + "</b>",
        "", "<b>By source</b>", ...(rows.length ? rows : ["No applied jobs recorded yet."])].join("\n");
}
async function telegramText(owner, now = Date.now()) { return telegramSummary(await counts(owner, now)); }
/**
 * The tablet's number tiles (router/home.js): applied roles for good (the register), today's, per kind, what waits in each line,
 * and only today's errors. `total` used to be every LinkedIn record the tablet had ever seen (2487), not what was applied.
 */
async function pipeline(owner, day) {
    const JobDone = require("../../models/jobDone"), LiJob = require("../../models/liJob"), JobApplication = require("../../models/jobApplication");
    const base = { owner, via: { $ne: "refused" }, confirmed: { $ne: false } };
    const today = { ...base, at: { $gte: day.start, $lt: day.end } };
    const easyVia = { $in: ["linkedin", "naukri"] }, portalVia = { $in: ["company", "you"] };
    const [easy, company, easyToday, companyToday, easyQueue, companyQueue, failedForms] = await Promise.all([
        JobDone.countDocuments({ ...base, via: easyVia }), JobDone.countDocuments({ ...base, via: portalVia }),
        JobDone.countDocuments({ ...today, via: easyVia }), JobDone.countDocuments({ ...today, via: portalVia }),
        LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] } }),
        JobApplication.countDocuments({ owner, status: { $in: ["ready_to_apply", "filling", "submitting", "awaiting_approval"] } }),
        JobApplication.countDocuments({ owner, "error.at": { $gte: day.start, $lt: day.end } })
    ]);
    let errors = 0;
    try { errors = await require("../eventLog").today(Date.now()); } catch { /* the count is optional */ }
    return { total: easy + company, success: easy + company, todayDone: easyToday + companyToday, easyDone: easy, companyDone: company, easyToday, companyToday,
        incoming: easyQueue + companyQueue, easyQueue, companyQueue, queueTotal: easyQueue + companyQueue, errorsToday: errors, failed: failedForms + errors, failedForms };
}
module.exports = { pipeline, counts, telegramSummary, telegramText, indiaDate, indiaStart };

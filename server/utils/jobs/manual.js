const JobApplication = require("../../models/jobApplication");
const JobPosting = require("../../models/jobPosting");

const COULD_NOT = /could not be filled|captcha|sign.?in|fill it yourself/i;
const linkOf = (...urls) => urls.find((u) => /^https:\/\//i.test(String(u || ""))) || "";

/** Why this application was not sent, in the words recorded when it stopped. */
function whyNot(a) {
    const said = String((a.error && a.error.message) || "").slice(0, 200);
    if (a.status === "needs_input") return `Waiting for your answer: ${[...new Set((a.pendingQuestions || []).map((q) => q.text))].join("; ").slice(0, 300) || "a required question"}`;
    if (a.status === "submission_unconfirmed") return `Submit not confirmed by the site. Check your email before applying again.${said ? ` (${said})` : ""}`;
    return said || a.nextAction || "The tablet could not fill this form";
}

/** Good openings the tablet cannot send, each with its page, for you to apply to by hand (newest first). */
async function manualJobs(owner, minScore = 55) {
    const { NO_TABLET_FORM } = require("./scheduler");
    const [apps, postings] = await Promise.all([
        JobApplication.find({ owner, $or: [{ status: "failed" }, { status: "needs_input" }, { status: "submission_unconfirmed" }, { status: "withdrawn", nextAction: COULD_NOT }] })
            .sort({ updatedAt: -1 }).limit(100).select("title company location url status nextAction error pendingQuestions").lean(),
        JobPosting.find({ owner, dupOf: null, closedAt: null, $or: [{ leftAlone: true }, { status: "discovered", source: { $in: NO_TABLET_FORM }, matchScore: { $gte: minScore } }] })
            .sort({ matchScore: -1 }).limit(100)
            .select("title company location url applyUrl leftAlone").lean()   // not the descriptions: with them this took over 5 seconds
    ]);
    const out = apps.map((a) => ({ id: String(a._id), title: a.title, company: a.company, location: a.location || "", link: linkOf(a.url), why: whyNot(a) }));
    for (const p of postings) out.push({ id: String(p._id), title: p.title, company: p.company, location: p.location || "", link: linkOf(p.applyUrl, p.url),
        why: p.leftAlone ? "CAPTCHA or sign-in site" : "The tablet cannot open this kind of form yet" });
    return out.filter((j) => j.link);
}
module.exports = { manualJobs };

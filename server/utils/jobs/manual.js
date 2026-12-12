const JobApplication = require("../../models/jobApplication");
const JobPosting = require("../../models/jobPosting");

const COULD_NOT = /could not be filled|captcha|sign.?in|fill it yourself/i;
const linkOf = (...urls) => urls.find((u) => /^https:\/\//i.test(String(u || ""))) || "";

/** Good openings the tablet cannot send, each with its page, for you to apply to by hand (newest first). */
async function manualJobs(owner, minScore = 55) {
    const { NO_TABLET_FORM } = require("./scheduler");
    const [apps, postings] = await Promise.all([
        JobApplication.find({ owner, $or: [{ status: "failed" }, { status: "needs_input" }, { status: "withdrawn", nextAction: COULD_NOT }] })
            .sort({ updatedAt: -1 }).limit(100).select("title company location url status nextAction").lean(),
        JobPosting.find({ owner, dupOf: null, closedAt: null, $or: [{ leftAlone: true }, { status: "discovered", source: { $in: NO_TABLET_FORM }, matchScore: { $gte: minScore } }] })
            .sort({ matchScore: -1 }).limit(100).lean()
    ]);
    const out = apps.map((a) => ({ id: String(a._id), title: a.title, company: a.company, location: a.location || "", link: linkOf(a.url),
        why: a.status === "needs_input" ? "A required answer is missing" : "The tablet could not fill this form" }));
    for (const p of postings) out.push({ id: String(p._id), title: p.title, company: p.company, location: p.location || "", link: linkOf(p.applyUrl, p.url),
        why: p.leftAlone ? "CAPTCHA or sign-in site" : "The tablet cannot open this kind of form yet" });
    return out.filter((j) => j.link);
}
module.exports = { manualJobs };

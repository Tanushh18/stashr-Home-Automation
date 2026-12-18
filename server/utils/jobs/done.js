/* The permanent register of roles applied to (models/jobDone.js). */
const JobDone = require("../../models/jobDone");
const { normCompany, normTitle } = require("./text");

const keyFor = (company, title) => `${normCompany(company)}|${normTitle(title)}`.slice(0, 300);
// The website's numbers and lists start here (13 Dec 2026: everything before it was testing). The register itself keeps everything.
const COUNT_FROM = new Date("2026-12-13T00:00:00+05:30");

/** Writes one applied role. The first time wins; a later confirmation only marks it confirmed. Never throws. */
async function remember(owner, { company, title, location = "", via = "company", url = "", ref = "", at = new Date(), confirmed = true }) {
    if (!company || !title) return;
    try {
        await JobDone.updateOne({ owner, key: keyFor(company, title) }, {
            $setOnInsert: { owner, key: keyFor(company, title), company, title, location, via, url: /^https:\/\//i.test(url) ? url : "", ref: String(ref), at, ...(confirmed ? {} : { confirmed: false }) },
            ...(confirmed ? { $set: { confirmed: true } } : {})
        }, { upsert: true });
    } catch (e) { if (e.code !== 11000) console.log("[jobs] could not record an applied role:", e.message); }
}

/** The company's mail arrived for an application: its entry is a confirmed one. */
async function confirm(owner, ref) {
    await JobDone.updateOne({ owner, ref: String(ref), via: { $ne: "refused" } }, { $set: { confirmed: true } }).catch(() => {});
}

/** The form refused these applications' Submit: nothing was sent, so they are neither counted nor "applied". */
async function refuse(refs) {
    if (refs.length) await JobDone.updateMany({ ref: { $in: refs.map(String) }, confirmed: false }, { $set: { via: "refused" } });
}

/** Has this role at this company been applied to already? `exceptRef`: its own entry does not count (sending one again by hand). */
async function isDone(owner, company, title, exceptRef = null) {
    return Boolean(await JobDone.exists({ owner, key: keyFor(company, title), via: { $ne: "refused" }, ...(exceptRef ? { ref: { $ne: String(exceptRef) } } : {}) }));
}
const doneKeys = async (owner) => new Set((await JobDone.find({ owner, via: { $ne: "refused" } }).select("key").lean()).map((d) => d.key));

/** What was applied before the register existed, read in once per server start. */
const filled = new Set();
async function backfill(owner) {
    if (filled.has(String(owner))) return;
    const JobApplication = require("../../models/jobApplication"), LiJob = require("../../models/liJob");
    const sent = await JobApplication.find({ owner, $or: [{ "submission.intentAt": { $ne: null } }, { status: { $in: ["submitted", "submission_unconfirmed", "assessment_received", "interview", "offer_received", "selected"] } }] })
        .select("company title location url status submission.intentAt updatedAt").sort({ updatedAt: 1 }).lean();
    for (const a of sent) await remember(owner, { company: a.company, title: a.title, location: a.location, via: "company", url: a.url, ref: a._id, at: (a.submission && a.submission.intentAt) || a.updatedAt, confirmed: a.status !== "submission_unconfirmed" });
    const applied = await LiJob.find({ owner, status: "applied" }).select("company title location platform jobUrl appliedAt updatedAt result").sort({ appliedAt: 1 }).lean();
    for (const j of applied) await remember(owner, { company: j.company, title: j.title, location: j.location, via: /by you/.test(j.result || "") ? "you" : j.platform || "linkedin", url: j.jobUrl, ref: j._id, at: j.appliedAt || j.updatedAt });
    filled.add(String(owner));
}

/** Applications to one company in a day, at most: the rest of the day goes to other companies. */
const PER_COMPANY_DAY = 5;   // raised from 3 on 18 Dec 2026 (the daily target): a company that limits applications is held by its own timer (retryAt)

module.exports = { PER_COMPANY_DAY, COUNT_FROM, keyFor, remember, confirm, refuse, isDone, doneKeys, backfill };

/*
 * The Hub tablet fills company-site applications (Settings: applyOn "tablet", the default). Called every minute by the jobs scheduler.
 *
 *   importLinkedIn(owner)  LinkedIn jobs whose Apply button leads to the company's site (LiJob "external" with an applyUrl, seen in
 *                          the last week) join this pipeline as postings, so autoQueue can queue them like the company boards' jobs.
 *   dispatch(owner)        sends the next application waiting to be filled (or approved and waiting for its submit) to the tablet as a
 *                          job_apply command. Only when the tablet is online and free: no LinkedIn / Naukri / WhatsApp screen work
 *                          running, no reminder queued or due in 5 minutes, inside the tablet's working hours (the LinkedIn window),
 *                          one application at a time, and the same one at most every 15 minutes (an older Hub that does not know
 *                          job_apply fails it at once; it is simply sent again later).
 * The tablet claims the application itself (/jobs/worker/claim with its id) and follows the same rules as the laptop worker: it fills
 * and checks every field, stops on CAPTCHAs and sign-in walls, and clicks Submit at most once, only after the server's fence.
 */
const JobApplication = require("../../models/jobApplication");
const LiJob = require("../../models/liJob");
const WaSend = require("../../models/waSend");
const automation = require("../homeAutomation");
const li = require("../linkedin");
const apps = require("./applications");

const RESEND_MS = 15 * 60 * 1000;
const IMPORT_DAYS = 7;

/** -> how many LinkedIn jobs became postings. */
async function importLinkedIn(owner, settings, now = Date.now()) {
    if (settings.importLinkedIn === false) return 0;
    const jobs = await LiJob.find({ owner, platform: { $ne: "naukri" }, status: "external", applyUrl: { $nin: ["", null] }, posting: null, updatedAt: { $gt: new Date(now - IMPORT_DAYS * 86400e3) } }).sort({ updatedAt: -1 }).limit(40).lean();
    if (!jobs.length) return 0;
    const discovery = require("./discovery");
    const { candidateOf } = require("./profile");
    const candidate = await candidateOf(owner);
    let n = 0;
    for (const j of jobs) {
        let p = null;
        try { p = await discovery.addFromLinkedIn(owner, j, { candidate, settings }); } catch (e) { console.log("[jobs] LinkedIn import failed:", e.message); }
        // A LinkedIn link or a broken URL is marked too (with no posting), so it is not looked at every minute.
        await LiJob.updateOne({ _id: j._id }, { $set: { posting: p ? p._id : j._id }, $push: { events: { $each: [{ at: new Date(now), step: "to_company_site", note: p ? "Sent to the company-site applier (Jobs Autopilot)" : "The company-site link could not be used" }], $slice: -80 } } });
        if (p) n++;
    }
    return n;
}

/** -> { sent: applicationId } or { idle: reason } */
/** The switch and today's room (India's day) for company forms. */
async function companyState(owner, now = Date.now()) {
    const s = await require("../../models/jobAutopilotSettings").findOne({ owner }).select("applyOn companyOn companyDailyLimit").lean() || {};
    const day = new Date(`${new Date(now + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);
    const sent = await JobApplication.countDocuments({ owner, "submission.intentAt": { $gte: day } });
    const limit = Math.min(apps.DAILY_SUBMITS, s.companyDailyLimit || apps.DAILY_SUBMITS);
    return { on: s.companyOn !== false, limit, sent, room: Math.max(0, limit - sent), applyOn: s.applyOn || "tablet" };
}

/** Company forms in line or being filled: the tablet is kept for them (reminders still go first). */
async function formsWaiting(owner) {
    const c = await companyState(owner);
    if (c.applyOn !== "tablet" || !c.on || !c.room) return false;
    return Boolean(await JobApplication.exists({ owner, $or: [
        { status: { $in: ["filling", "submitting"] } },
        { status: "ready_to_apply", attempts: { $lt: apps.MAX_ATTEMPTS } },
        { status: "awaiting_approval", "approval.approvedAt": { $ne: null }, "submission.intentAt": null }
    ] }));
}

async function dispatch(owner, settings, now = Date.now()) {
    if ((settings.applyOn || "tablet") !== "tablet") return { idle: "the laptop fills company-site forms" };
    const company = await companyState(owner, now);
    if (!company.on) return { idle: "company applications are switched off" };
    if (!company.room) return { idle: `today's limit of ${company.limit} company applications is reached` };
    if (await JobApplication.exists({ owner, status: { $in: ["filling", "submitting"] }, "lease.until": { $gt: new Date(now) } })) return { idle: "an application is being filled" };
    const next = await JobApplication.findOne({
        owner,
        $or: [
            { status: "ready_to_apply", attempts: { $lt: apps.MAX_ATTEMPTS } },
            { status: "awaiting_approval", "approval.approvedAt": { $ne: null }, "submission.intentAt": null }
        ],
        $and: [{ $or: [{ tabletSentAt: null }, { tabletSentAt: { $lt: new Date(now - RESEND_MS) } }] }]
    }).sort({ status: 1, updatedAt: 1 }).select("_id company title attempts status").lean();
    if (!next) return { idle: "nothing to fill" };

    // No hours for company forms (your instruction of 12 Dec 2026: the tablet may work all day); reminders still go first, below.
    const tablet = await li.tabletOf(owner, now);
    if (!tablet) return { idle: "tablet offline" };
    if (li.tabletBusy(tablet, now)) return { idle: "tablet busy" };
    if (await WaSend.exists({ owner, status: "queued", kind: "reminder" })) return { idle: "a reminder is being sent" };
    const soon = await li.whatsappDueSoon(owner, now);
    if (soon) return { idle: soon };

    if (!await automation.claim(`job-tablet:${next._id}:${next.attempts}:${Math.floor(now / 60000)}`)) return { idle: "another server sent it" };
    const entry = await automation.queue(tablet, "job_apply", { applicationId: String(next._id), company: next.company || "", title: next.title || "" });
    if (!entry) return { idle: "the tablet's queue is full" };
    await JobApplication.updateOne({ _id: next._id }, { $set: { tabletSentAt: new Date(now), nextAction: next.status === "awaiting_approval" ? "Approved: the tablet fills it again and submits" : "Sent to the tablet" } });
    await apps.log(next._id, "info", "tablet", next.status === "awaiting_approval" ? "Sent to the tablet to submit (approved)" : "Sent to the tablet to fill");
    return { sent: String(next._id) };
}

module.exports = { companyState, formsWaiting, importLinkedIn, dispatch, RESEND_MS };

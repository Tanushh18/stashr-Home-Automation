/*
 * The Jobs Autopilot background tick (called every minute by utils/homeSweep.js):
 *   - recovery: expired worker leases go back in line, an interrupted submit becomes submission_unconfirmed, answered questions
 *     release their applications (utils/jobs/applications.recover);
 *   - discovery: each account's due sources are read (scheduled discovery), one run at a time per server;
 *   - auto queue: when switched on, the best new matches above the minimum score become ready_to_apply (assisted unless auto mode);
 *   - follow-ups: a reminder for applications without a reply after a week;
 *   - the tablet: LinkedIn's company-site jobs join the line, and the next application is sent to the Hub (utils/jobs/tablet.js).
 * A database lease (SchedulerLease "jobs-autopilot") keeps two servers from running discovery at the same time; everything survives a
 * restart because all state is in MongoDB.
 */
const mongoose = require("mongoose");
const crypto = require("crypto");
const SchedulerLease = require("../../models/SchedulerLease");
const JobAutopilotSettings = require("../../models/jobAutopilotSettings");
const JobPosting = require("../../models/jobPosting");
const JobApplication = require("../../models/jobApplication");
const apps = require("./applications");
const discovery = require("./discovery");
const emailLink = require("./emailLink");

const tablet = require("./tablet");
const { countryOf } = require("./text");

const LINE_MAX = 40;                     // the most forms waiting in line (filled while the tablet's company hours are closed)
const URGENT_LINE = 15;                  // this many forms ready (or fewer): refilled at once, in bulk
const BATCH = 25;                        // jobs added together in one refill (never one by one)
const LINKEDIN_MIN_SCORE = 0.5;          // LinkedIn's own match (0-1) a company-site job from LinkedIn needs to be queued
const LEASE_ID = "jobs-autopilot";
// The tick runs every minute (utils/homeSweep.js) and renews the lease; a short lease means that after a deploy the new server
// takes over within 2 minutes (a 20-minute lease paused the tablet's job line for up to 20 minutes after every deploy).
const LEASE_MS = 2 * 60 * 1000;
const INSTANCE = crypto.randomUUID();
let discovering = false;

async function lease(now = Date.now()) {
    try {
        const l = await SchedulerLease.findOneAndUpdate({ _id: LEASE_ID, $or: [{ leaseUntil: { $lte: new Date(now) } }, { owner: INSTANCE }] },
            { $set: { owner: INSTANCE, leaseUntil: new Date(now + LEASE_MS), updatedAt: new Date(now) } }, { upsert: true, returnDocument: "after" });
        return l && l.owner === INSTANCE;
    } catch { return false; }
}

const LOW_QUEUE = URGENT_LINE + 1;
// Sites whose application form the tablet cannot open yet: SmartRecruiters ("No application form was found", 12 Dec 2026).
const NO_TABLET_FORM = ["smartrecruiters"];
const REPUTED = /\b(google|alphabet|amazon|microsoft|apple|meta|nvidia|adobe|intel|cisco|oracle|salesforce|sap|ibm|dell|hp|paypal|mastercard|visa|morgan stanley|goldman|jpmorgan|wells fargo|deloitte|pwc|ey|kpmg|accenture|capgemini|infosys|tcs|wipro|hcl|tech mahindra|flipkart|swiggy|zomato|phonepe|razorpay|paytm|cred|meesho|groww|uber|atlassian|databricks|snowflake|mongodb|stripe|datadog|cloudflare|twilio|workday|motorola|bosch|siemens|samsung|walmart|target|linkedin|openai|anthropic|sarvam)\b/i;
const placeRank = (location) => (/gurgaon|gurugram|delhi|noida|\bncr\b|faridabad/i.test(location || "") ? 0 : ["", "india"].includes(countryOf(location || "")) ? 1 : 2);

async function autoQueue(owner, settings, now = Date.now()) {
    if (!settings.autoQueue || settings.companyOn === false) return 0;
    const start = new Date(`${new Date(now + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);   // India's day, like the daily limit
    // New jobs keep joining while fewer than 30 are waiting in line or for your approval; ones that failed or need your answer
    // do not block them. The only ceiling on a day is DAILY_SUBMITS (the sites' own limits on repeat applicants).
    // Your limit counts applications that went through; DAILY_SUBMITS caps every press of Submit.
    const [sent, pressed, inLine] = await Promise.all([
        JobApplication.countDocuments({ owner, "submission.intentAt": { $gte: start }, status: { $ne: "submission_unconfirmed" } }),
        JobApplication.countDocuments({ owner, "submission.intentAt": { $gte: start } }),
        JobApplication.countDocuments({ owner, status: { $in: ["ready_to_apply", "filling", "submitting", "awaiting_approval"] } })
    ]);
    // Never refilled in the middle of the apply hours unless the line is down to 7 (then 10 at once). With the company hours closed
    // (night) the line is topped up to full for the next day, whatever today's count was.
    const hours = await require("./tablet").companyState(owner, now);
    // Only forms the tablet can take count for the refill: ones waiting for you (awaiting approval) used to keep the line "full" with nothing to send (19 Dec 2026).
    const takeable = await JobApplication.countDocuments({ owner, status: { $in: ["ready_to_apply", "filling", "submitting"] } });
    const urgent = takeable <= URGENT_LINE;
    if (hours.open && !urgent) return 0;
    const dayRoom = Math.max(0, Math.min((settings.companyDailyLimit || apps.DAILY_SUBMITS) - sent, apps.DAILY_SUBMITS - pressed));
    const room = hours.open ? Math.max(0, Math.min(dayRoom - inLine, BATCH, LINE_MAX - inLine)) : Math.max(0, LINE_MAX - inLine);
    if (!room) return 0;
    // LinkedIn jobs that apply on the company site first (they came from your own LinkedIn searches; LinkedIn's match is kept as
    // sourceScore because the tablet sees no description there), then the company boards' best matches.
    const fromLinkedIn = await JobPosting.find({ owner, dupOf: null, closedAt: null, status: "discovered", source: "linkedin", sourceScore: { $gte: LINKEDIN_MIN_SCORE } }).sort({ sourceScore: -1, discoveredAt: -1 }).limit(room * 3).select("_id match title company location workplace source").lean();
    const fromBoards = await JobPosting.find({ owner, dupOf: null, closedAt: null, status: "discovered", source: { $nin: ["linkedin", ...NO_TABLET_FORM] }, matchScore: { $gte: settings.minScore } }).sort({ matchScore: -1, postedAt: -1 }).limit(2000).select("_id match title company location workplace source").lean();
    // Your preference, not a rule: Gurgaon and NCR first, then the rest of India, then abroad (each group best first).
    const near = (a, b) => placeRank(a.location) - placeRank(b.location);
    // LinkedIn's company-site jobs first (the tablet has just opened them), then the boards.
    // As many companies as possible: a company's next job waits until those you have applied to less have had theirs.
    const key = (c) => String(c || "").trim().toLowerCase();
    const had = new Map();
    for (const r of await JobApplication.aggregate([{ $match: { owner, status: { $ne: "withdrawn" } } }, { $group: { _id: "$company", n: { $sum: 1 } } }])) had.set(key(r._id), (had.get(key(r._id)) || 0) + r.n);
    const spread = (list) => {
        const seen = new Map();
        return list.map((p, i) => { const c = key(p.company), turn = (had.get(c) || 0) + (seen.get(c) || 0); seen.set(c, (seen.get(c) || 0) + 1); return { p, turn, i }; })
            .sort((a, b) => a.turn - b.turn || a.i - b.i).map((x) => x.p);
    };
    // India first (your instruction of 14 Dec 2026): every India job, from either side, before any abroad.
    const inIndia = (p) => countryOf(p.location || "") === "india";
    // Well-known employers first inside each group (a stable sort keeps the earlier order otherwise).
    const repute = (p) => (REPUTED.test(String(p.company || "")) ? 0 : 1);
    // The boards first (Lever, Greenhouse, Ashby ...: their forms fill and submit far more often than the company pages a Naukri or LinkedIn job leads to), then the LinkedIn/Naukri company-site jobs.
    const best = [true, false].flatMap((home) => [fromBoards, fromLinkedIn].flatMap((list) => spread(list.filter((p) => inIndia(p) === home).sort((a, b) => near(a, b) || repute(a) - repute(b)))));
    const profile = require("./profile");
    const resumes = await profile.resumeList(owner);
    // At most a few forms per company per day, counting those already in line.
    const { PER_COMPANY_DAY } = require("./done");
    const waiting = new Set((await JobApplication.find({ owner, retryAt: { $gt: new Date(now) } }).select("company").lean()).map((x) => key(x.company)));
    const today = new Map();
    for (const a of await JobApplication.find({ owner, $or: [{ "submission.intentAt": { $gte: start } }, { status: { $in: ["ready_to_apply", "filling", "submitting", "awaiting_approval"] } }] }).select("company").lean()) today.set(key(a.company), (today.get(key(a.company)) || 0) + 1);
    let n = 0;
    for (const p of best) {
        if (n >= room) break;
        if (waiting.has(key(p.company))) continue;                       // the company refused for its apply limit: its timer is running
        if ((today.get(key(p.company)) || 0) >= PER_COMPANY_DAY) continue;
        // Only places one of your resumes is sent to.
        if (resumes.length && !profile.pickResume(resumes, p, settings.resumeCategories)) continue;
        // Never a place outside your countries or a title that is none of your roles, however it was found.
        if (await apps.notWanted({ owner, title: p.title, location: p.location, source: p.source, description: p.description || "" }, settings)) { await JobPosting.updateOne({ _id: p._id }, { $set: { status: "dismissed" } }); continue; }
        if ((p.match && p.match.flags || []).some((f) => ["seniority", "avoided_title", "prompt_injection"].includes(f.kind))) continue;   // abroad is wanted too: its visa question is answered Yes (needs sponsorship)
        try { const r = await apps.create(owner, p._id, { mode: settings.mode === "auto" && settings.autoSubmitEnabled ? "auto" : "assisted", categories: settings.resumeCategories }); if (r.created) { n++; today.set(key(p.company), (today.get(key(p.company)) || 0) + 1); } else console.log("[jobs] queue skipped", p.company, "-", String(r.reason || r.code || JSON.stringify(r)).slice(0, 120)); }
        catch (e) {
            if (!["duplicate", "site_left_alone"].includes(e.code)) console.log("[jobs] queue refused", p.company, "-", e.code || "", String(e.message).slice(0, 140));
            if (e.code === "duplicate") await JobPosting.updateOne({ _id: p._id }, { $set: { status: "applied" } });
            else if (e.code === "site_left_alone") await JobPosting.updateOne({ _id: p._id }, { $set: { status: "dismissed", leftAlone: true } });   // CAPTCHA / sign-in site: left for you
        }
    }
    return n;
}

let ticking = false;
async function tickAll(now = Date.now()) {
    if (mongoose.connection.readyState !== 1) return { skipped: "database" };
    if (ticking) return { skipped: "previous tick still running" };   // a slow tick must not pile up behind itself
    ticking = true;
    try { return await tickOnce(now); } finally { ticking = false; }
}

async function tickOnce(now) {
    const out = { recovered: await apps.recover(now) };
    if (!(await lease(now))) return { ...out, skipped: "lease" };
    // Your accounts, then the friend's (his own tables): the same work for both, never mixed.
    const tenant = require("../tenant");
    for (const onTables of [(run) => run(), ...(await tenant.flags()).map((flag) => (run) => tenant.as(flag, run))]) await onTables(async () => {
        if (tenant.isFriend()) await apps.recover(now);        // your own tables were recovered above
        const accounts = await JobAutopilotSettings.find({}).lean();
        for (const s of accounts) {
            // Top up the company line to its full available capacity before dispatching the next application.
            try { await tablet.importLinkedIn(s.owner, s, now); await autoQueue(s.owner, s, now); } catch (e) { console.log("[jobs] company queue top-up failed:", e.message); }
            // Resumes written while the forms wait in line (a model never holds a submission): not awaited.
            require("./resumePrep").prewarm(s.owner).catch((e) => console.log("[jobs] resume prewarm:", e.message));
            try { const r = await tablet.dispatch(s.owner, s, now); if (r.sent) out.sentToTablet = (out.sentToTablet || 0) + 1; } catch (e) { console.log("[jobs] tablet dispatch failed:", e.message); }
            try { out.followUps = (out.followUps || 0) + await emailLink.followUps(s.owner, now); } catch (e) { console.log("[jobs] follow-ups failed:", e.message); }
            try { await apps.dropUnwanted(s.owner, s, now); } catch (e) { console.log("[jobs] removing unwanted ones:", e.message); }
            try { await apps.repairEmailStatus(s.owner, now); } catch (e) { console.log("[jobs] email status repair:", e.message); }
            try {
                const li = require("../linkedin");
                if (await require("../homeAutomation").claim(`jobs-clear-waiting-14dec:${s.owner}`)) console.log("[jobs] waiting cleared:", JSON.stringify(await apps.clearWaiting(s.owner, now)));
                if (await require("../homeAutomation").claim(`jobs-purge-14dec:${s.owner}`)) console.log("[jobs] old forms deleted:", await apps.purgeOld(s.owner, now));
                await apps.reviveQuestions(s.owner);
                if (await require("../homeAutomation").claim(`jobs-retry-questions-15dec-b:${s.owner}`)) await require("../../models/liQuestion").updateMany({ owner: s.owner, status: "pending" }, { $set: { autoRetryAt: null, autoResolvingAt: null, askedAt: null } });
                await apps.verifyQueue(s.owner).catch((e) => console.log("[jobs] model check queue:", e.message));
                // Once, on your word (14 Dec 2026): privacy and consent boxes are accepted without asking. The switch on the Jobs page turns it off.
                if (!tenant.isFriend() && await require("../homeAutomation").claim(`jobs-consent-14dec:${s.owner}`)) { await require("../../models/jobAutopilotSettings").updateOne({ owner: s.owner }, { $set: { autoAcceptPrivacyConsent: true } }); s.autoAcceptPrivacyConsent = true; console.log("[jobs] privacy consents are accepted automatically"); }
                // Once: the waiting line is built again with India first (14 Dec 2026).
                if (await require("../homeAutomation").claim(`jobs-india-first-14dec:${s.owner}`)) console.log("[jobs] line emptied to put India first:", await apps.refreshLine(s.owner));
                // Once, after the change of countries (14 Dec 2026): the waiting line is built again.
                if ((s.sourcesVersion || 0) >= 14 && await require("../homeAutomation").claim(`jobs-refresh-14dec:${s.owner}`)) console.log("[jobs] line emptied to fill again:", await apps.refreshLine(s.owner));
                if (await require("../homeAutomation").claim(`jobs-revive-14dec:${s.owner}`)) console.log("[jobs] tried again:", await apps.reviveFailed(s.owner, now));
                li.schedulePendingQuestionSweep(s.owner, now);   // the models keep trying, one question at a time, LinkedIn on or off
                await li.askNext(s.owner);
            } catch (e) { console.log("[jobs] waiting questions:", e.message); }
            try {
                // 15 Dec 2026, once: the errors counted so far were looked at and are cleared; then every night the database is tidied.
                const auto = require("../homeAutomation"), cleanup = require("./cleanup");
                if (await auto.claim(`jobs-reset-15dec:${s.owner}`)) console.log("[jobs] errors cleared, database tidied:", JSON.stringify(await cleanup.run(s.owner, now, { resetErrors: true })), JSON.stringify(await apps.reviveFailed(s.owner, now)));
                // Once: forms already filled with "No" to a Bengaluru question are filled again with the new answer.
                if (await auto.claim(`jobs-bengaluru-yes-15dec:${s.owner}`)) console.log("[jobs] Bengaluru answers cleared from forms in line:", (await require("../../models/jobApplication").updateMany({ owner: s.owner, status: { $in: ["needs_input", "ready_to_apply", "awaiting_approval"] }, "answerCache.label": /bengaluru|bangalore/i }, { $pull: { answerCache: { label: /bengaluru|bangalore/i } } })).modifiedCount);
                // Once (15 Dec 2026): questions the models gave up on are tried again now that they may answer pay, employer and notice questions from your saved facts.
                if (await auto.claim(`jobs-retry-questions-15dec:${s.owner}`)) console.log("[jobs] waiting questions given back to the models:", (await require("../../models/liQuestion").updateMany({ owner: s.owner, status: "pending" }, { $set: { autoRetryAt: null, autoResolvingAt: null, askedAt: null } })).modifiedCount);
                const local = new Date(now + 19800000), hhmm = local.toISOString().slice(11, 16);
                if (hhmm >= "02:00" && hhmm < "05:00" && await auto.claim(`jobs-cleanup:${s.owner}:${local.toISOString().slice(0, 10)}`)) console.log("[jobs] nightly cleanup:", JSON.stringify(await cleanup.run(s.owner, now)));
            } catch (e) { console.log("[jobs] cleanup failed:", e.message); }
            try { await require("./done").backfill(s.owner); } catch (e) { console.log("[jobs] applied register:", e.message); }
            try { await apps.removeFailed(s.owner, now); } catch (e) { console.log("[jobs] removing failed ones:", e.message); }
            // Job updates stay in Stashr. Telegram returns aggregate counts only when /jobs is requested.
        }
    });
    if (!discovering) {
        discovering = true;
        (async () => {
            try {
                for (const s of await JobAutopilotSettings.find({}).lean()) {     // your accounts only: the friend has no company boards
                    if (!s.discovery || !s.discovery.enabled) continue;
                    // Refresh known company feeds first: probing new company names can make several slow ATS requests
                    // and must never delay jobs already available from the configured sources.
                    const waiting = await JobApplication.countDocuments({ owner: s.owner, status: { $in: ["ready_to_apply", "filling", "submitting", "awaiting_approval"] } });
                    const res = await discovery.runDue(s.owner, { now, staleMin: waiting < LOW_QUEUE ? 60 : null });
                    // Queue immediately after discovery; do not wait for best-effort company-name probing.
                    const fresh = await JobAutopilotSettings.findOne({ owner: s.owner }).lean();
                    const queued = await autoQueue(s.owner, fresh, now);
                    if (res.length || queued) {
                        console.log(`[jobs] discovery: ${res.filter((r) => r.ok).length}/${res.length} sources ok, ${res.reduce((a, r) => a + (r.added || 0), 0)} new, ${queued} queued`);
                    }
                    // Company discovery is supplementary and can be slow; run only after the ready queue has been topped up.
                    try {
                        const found = await require("./companyBot").run(s.owner, { settings: fresh || s });
                        if (found.added) console.log(`[jobs] company finder: ${found.added} new board(s) from ${found.probed} name(s)`);
                    } catch (e) { console.log("[jobs] company finder:", e.message); }
                }
            } catch (e) { console.log("[jobs] discovery failed:", e.message); }
            finally { discovering = false; }
        })();
    }
    return out;
}

module.exports = { URGENT_LINE, BATCH, LINE_MAX, NO_TABLET_FORM, tickAll, autoQueue, lease, LINKEDIN_MIN_SCORE };

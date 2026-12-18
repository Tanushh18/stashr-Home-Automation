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
const JobAutopilotSettings = require("../../models/jobAutopilotSettings");
const LiJob = require("../../models/liJob");
const automation = require("../homeAutomation");
const li = require("../linkedin");
const apps = require("./applications");

const RESEND_MS = 5 * 60 * 1000;     // an application the tablet never took (an old Hub, a crash) is sent again after 5 minutes
const IMPORT_DAYS = 7;
const REFILL_TRIGGER = 8;                 // trigger when fewer than 8 company applications remain
const refillTasks = new Map();             // one background refill per account at a time

/** -> how many LinkedIn and Naukri jobs (whose apply is on the company's site) became postings. */
async function importLinkedIn(owner, settings, now = Date.now()) {
    if (settings.importLinkedIn === false) return 0;
    const jobs = await LiJob.find({ owner, status: "external", applyUrl: { $nin: ["", null] }, posting: null, updatedAt: { $gt: new Date(now - IMPORT_DAYS * 86400e3) } }).sort({ updatedAt: -1 }).limit(40).lean();
    if (!jobs.length) return 0;
    const discovery = require("./discovery");
    const { candidateOf } = require("./profile");
    const candidate = await candidateOf(owner);
    let n = 0;
    // Naukri's company-site jobs only when the title is one of the roles searched there (the same gate as the apply from the list).
    const nkRoles = ((await require("../../models/nkSettings").findOne({ owner }).select("searches").lean()) || {}).searches || [];
    const roleList = nkRoles.filter((x) => x.on !== false && x.keywords).map((x) => x.keywords);
    for (const j of jobs) {
        let p = null;
        const offRole = j.platform === "naukri" && roleList.length && !discovery.roleFits(j.title, roleList);
        try { p = offRole ? null : await discovery.addFromLinkedIn(owner, j, { candidate, settings }); } catch (e) { console.log("[jobs] LinkedIn import failed:", e.message); }
        // A LinkedIn link or a broken URL is marked too (with no posting), so it is not looked at every minute.
        await LiJob.updateOne({ _id: j._id }, { $set: { posting: p ? p._id : j._id }, $push: { events: { $each: [{ at: new Date(now), step: "to_company_site", note: p ? "Sent to the company-site applier (Jobs Autopilot)" : "The company-site link could not be used" }], $slice: -80 } } });
        if (p) n++;
    }
    return n;
}

/** -> { sent: applicationId } or { idle: reason } */
/** The switch and today's room (India's day) for company forms. */
async function companyState(owner, now = Date.now()) {
    const s = await require("../../models/jobAutopilotSettings").findOne({ owner }).select("applyOn companyOn companyDailyLimit companyFrom companyTo ratioCompany ratioEasy mode autoSubmitEnabled").lean() || {};
    const day = new Date(`${new Date(now + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);
    // Only applications that went through use up your limit; one with no confirmation does not.
    const sent = await JobApplication.countDocuments({ owner, "submission.intentAt": { $gte: day }, status: { $ne: "submission_unconfirmed" } });
    const limit = Math.min(apps.DAILY_SUBMITS, s.companyDailyLimit || apps.DAILY_SUBMITS);
    const from = s.companyFrom || "00:00", to = s.companyTo || "23:59";
    const at = new Date(now + 19800000).toISOString().slice(11, 16);
    const open = from <= to ? at >= from && at <= to : at >= from || at <= to;
    return { on: s.companyOn !== false, limit, sent, room: Math.max(0, limit - sent), applyOn: s.applyOn || "tablet", from, to, open,
        ratioCompany: s.ratioCompany || 1, ratioEasy: s.ratioEasy || 1, autoSubmit: Boolean(s.autoSubmitEnabled && s.mode === "auto"), autoConsent: Boolean(s.autoAcceptPrivacyConsent) };
}

/**
 * Start a non-blocking company-job refill immediately before the tablet selects its next application.
 * The existing one-hour low-queue source freshness rule is preserved; the current application is never
 * held up by feed/network latency.
 */
async function refillBeforeNextApply(owner, settings, now = Date.now(), company = {}) {
    if (!settings || settings.autoQueue === false || settings.companyOn === false ||
        !settings.discovery || settings.discovery.enabled === false ||
        !company.on || company.applyOn !== "tablet" || !company.open || !company.room) {
        return { triggered: false };
    }

    const waiting = await JobApplication.countDocuments({
        owner, status: { $in: ["ready_to_apply", "filling", "submitting", "awaiting_approval"] }
    });
    if (waiting >= REFILL_TRIGGER) return { triggered: false, waiting };

    const key = String(owner);
    const existing = refillTasks.get(key);
    if (existing) return { triggered: false, waiting, inProgress: true, completion: existing };

    const task = (async () => {
        try {
            const results = await require("./discovery").runDue(owner, { now, staleMin: 60 });
            const latest = await JobAutopilotSettings.findOne({ owner }).lean() || settings;
            const queued = await require("./scheduler").autoQueue(owner, latest, now);
            const added = results.reduce((sum, result) => sum + (result.added || 0), 0);
            console.log(`[jobs] pre-apply refill: ${waiting} in line, ${added} new postings, ${queued} queued`);
            return { results, queued };
        } catch (e) {
            console.log("[jobs] pre-apply refill failed:", e.message);
            return { error: e.message };
        } finally {
            if (refillTasks.get(key) === task) refillTasks.delete(key);
        }
    })();

    refillTasks.set(key, task);
    return { triggered: true, waiting, completion: task };
}

const TURN_SEARCH_MS = 5 * 60000;

/**
 * Your ratio of company to Easy Apply applications: is it Easy Apply's turn? -> true (one is ready to send), "search" (your ratio
 * wants Easy Apply but none is in line: the tablet looks for some before the next company form) or false. Never holds company
 * forms more than 10 minutes.
 */
async function easyTurn(owner, now = Date.now()) {
    const c = await companyState(owner, now);
    const s = await li.settingsOf(owner);
    if (!s.enabled) return false;
    const day = new Date(now + 19800000).toISOString().slice(0, 10);
    const LiJob = require("../../models/liJob");
    const done = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day, status: "applied" });
    if (done >= s.dailyLimit || c.sent * c.ratioEasy <= done * c.ratioCompany) return false;
    // Easy Apply keeps its turn only when it can really run soon. Its own gap / window can be many minutes away: holding the tablet idle for
    // that (up to 10 minutes after every company form) cut the company forms to about one per 10 minutes.
    if (!li.inWindow(s, new Date(now + 19800000).getUTCHours() * 60 + new Date(now + 19800000).getUTCMinutes())) return false;
    let turn = true;
    if (!await LiJob.exists({ owner, platform: { $ne: "naukri" }, status: { $in: ["queued", "found"] }, easyApply: true })) {
        if (s.lastSearchAt && now - new Date(s.lastSearchAt).getTime() < TURN_SEARCH_MS) return false;
        turn = "search";
    } else if (s.nextAt && new Date(s.nextAt).getTime() > now + 2 * 60000) return false;
    return await JobApplication.exists({ owner, tabletSentAt: { $gte: new Date(now - 10 * 60000) } }) ? turn : false;
}

/** Company forms in line or being filled: the tablet is kept for them (reminders still go first). */
async function formsWaiting(owner) {
    const c = await companyState(owner);
    if (c.applyOn !== "tablet" || !c.on || !c.room || !c.open) return false;
    return Boolean(await JobApplication.exists({ owner, $or: [
        { status: { $in: ["filling", "submitting"] } },
        { status: "ready_to_apply", attempts: { $lt: apps.MAX_ATTEMPTS } },
        { status: "awaiting_approval", "approval.approvedAt": { $ne: null }, "submission.intentAt": null }
    ] }));
}

/**
 * The best application to send next, so the tablet's time goes to forms that go through: an approved one first (it only has to submit),
 * then by how well that kind of form (its ATS) did in the last 14 days and fewer earlier tries first. A company whose forms fail is NOT
 * pushed down: the cause is found and fixed instead (only a CAPTCHA or a sign-in wall leaves a site alone, elsewhere). Oldest first among equals. Pure given the history; never returns nothing for a non-empty list.
 */
async function pickBest(owner, rows, now = Date.now()) {
    const since = new Date(now - 14 * 86400e3);
    const OK = ["submitted", "interview", "assessment_received", "offer_received", "rejected"];
    const byAts = await JobApplication.aggregate([{ $match: { owner, updatedAt: { $gte: since }, $or: [{ status: { $in: OK } }, { "error.category": { $exists: true, $ne: null } }] } },
        { $group: { _id: { ats: "$ats", ok: { $in: ["$status", OK] } }, n: { $sum: 1 } } }]);
    const stat = {};
    for (const r of byAts) { const k = r._id.ats || "custom"; (stat[k] = stat[k] || { ok: 0, bad: 0 })[r._id.ok ? "ok" : "bad"] += r.n; }
    // A company you have applied to lately goes after one you have not (more companies, not the same one again and again).
    const already = new Map((await JobApplication.aggregate([{ $match: { owner, "submission.intentAt": { $gte: since } } }, { $group: { _id: "$company", n: { $sum: 1 } } }])).map((r) => [r._id, r.n]));
    const score = (a) => {
        if (a.waitsForYou) return 1000;   // you are waiting at the Jobs page for this one
        if (a.status === "awaiting_approval") return 10;
        const st = stat[a.ats || "custom"] || { ok: 0, bad: 0 };
        const rate = (st.ok + 1) / (st.ok + st.bad + 2);
        // A form that already came back with questions after their answers arrived goes after the others (never forever: it is released again).
        const home = require("./text").countryOf(a.location || "") === "india" ? 3 : 1;   // India first
        return home * rate * Math.pow(0.5, (a.attempts || 0)) * Math.pow(0.4, a.inputLoops || 0) / (1 + (already.get(a.company) || 0));
    };
    return rows.map((a) => ({ a, v: score(a) })).sort((x, y) => y.v - x.v || new Date(x.a.updatedAt || 0) - new Date(y.a.updatedAt || 0))[0].a;
}

async function dispatch(owner, settings, now = Date.now()) {
    const r = await dispatchInner(owner, settings, now);
    // Remember the decision (only when it changed or is older than a minute) so the dashboard can say why the tablet is idle.
    try {
        const last = (settings && settings.lastDispatch) || {};
        const same = (last.idle || "") === (r.idle || "") && Boolean(last.sent) === Boolean(r.sent) && last.at && now - new Date(last.at).getTime() < 60000;
        if (!same) await require("../../models/jobAutopilotSettings").updateOne({ owner }, { $set: { lastDispatch: { at: new Date(now), sent: r.sent || "", idle: r.idle || "" } } });
    } catch { /* a status note must never stop the tablet */ }
    return r;
}

async function dispatchInner(owner, settings, now) {
    if ((settings.applyOn || "tablet") !== "tablet") return { idle: "the laptop fills company-site forms" };
    const paused = await require("../../models/jobAutopilotSettings").findOne({ owner }).select("applyPausedUntil").lean();
    if (paused && paused.applyPausedUntil && new Date(paused.applyPausedUntil).getTime() > now) return { idle: "applying is paused" };
    const company = await companyState(owner, now);
    if (!company.on) return { idle: "company applications are switched off" };
    if (!company.open) return { idle: `outside the company hours ${company.from}–${company.to}` };
    // While you are there to type codes, those jobs go ahead of Easy Apply's turn.
    const helping = settings.assistUntil && new Date(settings.assistUntil).getTime() > now && await JobApplication.exists({ owner, status: "ready_to_apply", waitsForYou: { $ne: "" }, attempts: { $lt: apps.MAX_ATTEMPTS } });
    if (!helping && await easyTurn(owner, now)) return { idle: "Easy Apply's turn (your ratio)" };
    if (!company.room) return { idle: `today's limit of ${company.limit} company applications is reached` };
    // Naukri's turn: it is ready and the last company form was sent before its last turn (the two alternate; stuck-safe after 8 minutes).
    const lastSent = await JobApplication.findOne({ owner, tabletSentAt: { $ne: null } }).sort({ tabletSentAt: -1 }).select("tabletSentAt").lean();
    if (lastSent && await require("../naukri").wantsTurn(owner, now, lastSent.tabletSentAt)) return { idle: "Naukri's turn" };
    if (await JobApplication.exists({ owner, status: { $in: ["filling", "submitting"] }, "lease.until": { $gt: new Date(now) } })) return { idle: "an application is being filled" };

    // Refill the line at <=7 before choosing the next application, including when the line is empty.
    try { await refillBeforeNextApply(owner, settings, now, company); }
    catch (e) { console.log("[jobs] pre-apply refill check failed:", e.message); }

    const first = async (extra) => {
        const rows = await JobApplication.find({
            ...extra,
            owner,
            $or: [
                { status: "ready_to_apply", attempts: { $lt: apps.MAX_ATTEMPTS } },
                { status: "awaiting_approval", "approval.approvedAt": { $ne: null }, "submission.intentAt": null }
            ],
            $and: [{ $or: [{ tabletSentAt: null }, { tabletSentAt: { $lt: new Date(now - RESEND_MS) } }] }]
        }).sort({ status: 1, updatedAt: 1 }).limit(40).select("_id company title attempts status ats updatedAt inputLoops location waitsForYou").lean();
        return rows.length ? (await pickBest(owner, rows, now)) : null;
    };
    // A job just read from LinkedIn goes before the company boards' line.
    const next = await first({ source: "linkedin" }) || await first({});
    if (!next) return { idle: "nothing to fill" };

    // Company hours default to the whole day; reminders still go first, below.
    const tablet = await li.tabletOf(owner, now);
    if (!tablet) return { idle: "tablet offline" };
    if (li.tabletBusy(tablet, now)) return { idle: "tablet busy" };
    const busy = await li.whatsappInLine(owner, now);
    if (busy) return { idle: busy };
    const soon = await li.whatsappDueSoon(owner, now);
    if (soon) return { idle: soon };
    // One after another: a WhatsApp message that is due goes before the next form.
    if ((await require("../waSender").tickOwner(owner, now)).did === "queued") return { idle: "a WhatsApp message goes first" };

    if (!await automation.claim(`job-tablet:${next._id}:${next.attempts}:${Math.floor(now / 60000)}`)) return { idle: "another server sent it" };
    const entry = await automation.queue(tablet, "job_apply", { applicationId: String(next._id), company: next.company || "", title: next.title || "" });
    if (!entry) return { idle: "the tablet's queue is full" };
    await JobApplication.updateOne({ _id: next._id }, { $set: { tabletSentAt: new Date(now), nextAction: next.status === "awaiting_approval" ? "Approved: the tablet fills it again and submits" : "Sent to the tablet" } });
    await apps.log(next._id, "info", "tablet", next.status === "awaiting_approval" ? "Sent to the tablet to submit (approved)" : "Sent to the tablet to fill");
    return { sent: String(next._id) };
}

const kicking = new Set();
/**
 * Sends the next application to the tablet right after one finished, instead of waiting for the next minute's tick. The tablet's
 * command is still marked "sent" for a few seconds after the Hub reports the application, so this tries again a few times (3 s,
 * 10 s, 25 s, 50 s) while the only thing in the way is "tablet busy" / "an application is being filled". Never throws.
 */
function kick(owner, settings = null, { delays = [3000, 10000, 25000, 50000], dispatchFn = dispatch } = {}) {
    const key = String(owner);
    if (kicking.has(key)) return;
    kicking.add(key);
    (async () => {
        try {
            const cfg = settings || await require("../../models/jobAutopilotSettings").findOne({ owner }).lean() || {};
            for (const wait of delays) {
                await new Promise((r) => setTimeout(r, wait));
                const r = await dispatchFn(owner, cfg, Date.now());
                if (r.sent) return;
                if (!/busy|being filled|another server|WhatsApp/.test(r.idle || "")) return;   // nothing to wait for: the next tick decides
            }
        } catch (e) { console.log("[jobs] kick failed:", e.message); }
        finally { kicking.delete(key); }
    })();
}

module.exports = { pickBest, kick, easyTurn, companyState, formsWaiting, importLinkedIn, dispatch, refillBeforeNextApply, REFILL_TRIGGER, RESEND_MS };

/**
 * Who has the tablet: Naukri, company forms and LinkedIn Easy Apply take turns, one turn each, in the order of who waited longest.
 * A system with nothing to do (off, outside its hours, limit reached, in its gap, no form waiting) is left out and does not hold a turn.
 * Stuck-safe: a system that was picked and did not start within 5 minutes is passed over for the next one.
 * Each system asks mine(owner, "naukri" | "company" | "easy") before it takes the tablet.
 */
const LiJob = require("../models/liJob");

const STUCK_MS = 5 * 60 * 1000;
const picked = new Map();   // owner -> { who, since }

const ms = (d) => (d ? new Date(d).getTime() : 0);

async function easyState(owner, now) {
    const li = require("./linkedin");
    const s = await li.settingsOf(owner);
    if (!s.enabled) return null;
    const local = require("./homeAutomation").localParts(now, s.timezone);
    if (!li.inWindow(s, local.minutes)) return null;
    if (s.nextAt && ms(s.nextAt) > now) return null;
    const done = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: local.date, status: "applied" });
    if (done >= (Number(s.dailyLimit) || 30)) return null;
    const lastJob = await LiJob.findOne({ owner, platform: { $ne: "naukri" }, status: { $in: ["applied", "applying"] } }).sort({ updatedAt: -1 }).select("updatedAt").lean();
    return { last: Math.max(ms(s.lastSearchAt), ms(lastJob && lastJob.updatedAt)) };
}

async function companyState(owner) {
    const jt = require("./jobs/tablet");
    if (!await jt.formsWaiting(owner)) return null;
    const JobApplication = require("../models/jobApplication");
    const last = await JobApplication.findOne({ owner, tabletSentAt: { $ne: null } }).sort({ tabletSentAt: -1 }).select("tabletSentAt").lean();
    return { last: ms(last && last.tabletSentAt) };
}

async function naukriState(owner, now) {
    const nk = require("./naukri");
    const r = await nk.canRun(owner, now);
    return r ? { last: r.last } : null;
}

/** -> "naukri" | "company" | "easy" | null (nobody has work). */
async function whoseTurn(owner, now = Date.now()) {
    const [naukri, company, easy] = await Promise.all([naukriState(owner, now), companyState(owner), easyState(owner, now)]);
    const all = [["naukri", naukri], ["company", company], ["easy", easy]].filter(([, v]) => v).sort((a, b) => a[1].last - b[1].last).map(([k]) => k);
    if (!all.length) { picked.delete(String(owner)); return null; }
    const key = String(owner), prev = picked.get(key);
    let pick = all[0];
    if (prev && prev.who === pick && now - prev.since > STUCK_MS && all.length > 1) pick = all[1];
    if (!prev || prev.who !== pick) picked.set(key, { who: pick, since: now });
    return pick;
}

/** May this system use the tablet now? True when it is its turn, or when nobody else has work. */
async function mine(owner, who, now = Date.now()) {
    try { const t = await whoseTurn(owner, now); return !t || t === who; }
    catch (e) { console.log("[turns] failed:", e.message); return true; }
}

module.exports = { whoseTurn, mine };

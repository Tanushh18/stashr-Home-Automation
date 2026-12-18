/**
 * Who has the tablet. Each system has its own hours (its slot). In a slot the system takes the tablet; two systems whose slots overlap
 * take turns, the one that waited longest first. When the systems in their slot have no work (off, limit reached, in a gap, resting
 * because its last searches found nothing good, no form waiting), another system whose slot is closed may run instead, so the tablet
 * never idles, and one that waited a minute goes anyway (no system starves). WhatsApp's hours are kept free of all of them.
 * Stuck-safe: a system picked and not started within 5 minutes is passed over. Each system asks mine() before it takes the tablet,
 * and grantedOutside() when its own hours are closed. A company queue with 10+ forms ready counts as having waited 4 minutes longer, so it gets more turns.
 */
const LiJob = require("../models/liJob");

const STUCK_MS = 5 * 60 * 1000;
const STARVE_MS = 60 * 1000;   // a system with work whose slot is closed still gets the tablet when it has waited this long
const FULL_QUEUE = 10;                 // this many company forms ready: the queue is full
const FULL_BOOST_MS = 4 * 60 * 1000;   // a full company queue counts as having waited this much longer, so it takes more of the turns
const picked = new Map();   // owner -> { who, since }

const ms = (d) => (d ? new Date(d).getTime() : 0);

async function easyState(owner, now) {
    const li = require("./linkedin");
    const s = await li.settingsOf(owner);
    if (!s.enabled) return null;
    if (s.dryUntil && ms(s.dryUntil) > now) return null;
    const local = require("./homeAutomation").localParts(now, s.timezone);
    if (s.nextAt && ms(s.nextAt) > now) return null;
    const done = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: local.date, status: "applied" });
    if (done >= (Number(s.dailyLimit) || 30)) return null;
    const lastJob = await LiJob.findOne({ owner, platform: { $ne: "naukri" }, status: { $in: ["applied", "applying"] } }).sort({ updatedAt: -1 }).select("updatedAt").lean();
    return { last: Math.max(ms(s.lastSearchAt), ms(lastJob && lastJob.updatedAt)), inSlot: li.inWindow(s, local.minutes) };
}

async function companyState(owner, now) {
    const jt = require("./jobs/tablet");
    if (!await jt.formsWaiting(owner, { anyHour: true })) return null;
    const JobApplication = require("../models/jobApplication");
    const last = await JobApplication.findOne({ owner, tabletSentAt: { $ne: null } }).sort({ tabletSentAt: -1 }).select("tabletSentAt").lean();
    const c = await jt.companyState(owner, now);
    const ready = await JobApplication.countDocuments({ owner, status: "ready_to_apply" });
    return { last: ms(last && last.tabletSentAt) - (ready >= FULL_QUEUE ? FULL_BOOST_MS : 0), inSlot: c.open };
}

async function whatsappHours(owner, now) {
    const wa = await require("./waSender").settingsOf(owner);
    const local = require("./homeAutomation").localParts(now, wa.timezone);
    return Boolean(wa.from && wa.to && require("./linkedin").inWindow({ from: wa.from, to: wa.to }, local.minutes));
}

/** -> { who: "naukri" | "company" | "easy" | null, fallback: true when that system's own hours are closed }. */
async function whoseTurn(owner, now = Date.now()) {
    if (await whatsappHours(owner, now)) return { who: null, fallback: false };
    const [naukri, company, easy] = await Promise.all([require("./naukri").canRun(owner, now), companyState(owner, now), easyState(owner, now)]);
    const all = [["naukri", naukri], ["company", company], ["easy", easy]].filter(([, v]) => v);
    const key = String(owner);
    if (!all.length) { picked.delete(key); return { who: null, fallback: false }; }
    const inSlot = all.filter(([, v]) => v.inSlot);
    // The slot holders have the tablet, but a system outside its slot that has waited STARVE_MS (the longest first) is not left waiting for ever.
    const starved = inSlot.length ? all.filter(([, v]) => !v.inSlot && now - v.last > STARVE_MS).sort((a, b) => a[1].last - b[1].last) : [];
    const pool = (starved.length ? [starved[0]] : inSlot.length ? inSlot : all).sort((a, b) => a[1].last - b[1].last);
    const prev = picked.get(key);
    let pick = pool[0];
    if (prev && prev.who === pick[0] && now - prev.since > STUCK_MS && pool.length > 1) pick = pool[1];
    if (!prev || prev.who !== pick[0]) picked.set(key, { who: pick[0], since: now });
    return { who: pick[0], fallback: !pick[1].inSlot };
}

/** May this system use the tablet now? True when it is its turn, or when nobody has work. */
async function mine(owner, who, now = Date.now()) {
    try { const t = await whoseTurn(owner, now); return !t.who || t.who === who; }
    catch (e) { console.log("[turns] failed:", e.message); return true; }
}

/** Its own hours are closed, but the systems in theirs have nothing good to do: this one goes. */
async function grantedOutside(owner, who, now = Date.now()) {
    try { const t = await whoseTurn(owner, now); return t.who === who && t.fallback; }
    catch { return false; }
}

module.exports = { whoseTurn, mine, grantedOutside };

/** A Telegram note every ~75 minutes (07:00-23:30 IST): how many applications went out today, in total and by system. */
const NkSettings = require("../models/nkSettings");
const LiJob = require("../models/liJob");
const JobApplication = require("../models/jobApplication");

const EVERY_MS = 75 * 60 * 1000;

const istDayStart = (now) => new Date(`${new Date(now + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);
const istMinutes = (now) => { const d = new Date(now + 19800000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

/** Today's counts (IST day) for one owner. */
async function counts(owner, now = Date.now()) {
    const day = istDayStart(now);
    const nk = (status) => LiJob.countDocuments({ owner, platform: "naukri", status, updatedAt: { $gte: day } });
    const [nkApplied, nkSite, nkSkipped, easy, company, ready, needsInput] = await Promise.all([
        nk("applied"), nk("external"), nk("skipped"),
        LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: "applied", updatedAt: { $gte: day } }),
        JobApplication.countDocuments({ owner, "submission.intentAt": { $gte: day }, status: { $ne: "submission_unconfirmed" } }),
        JobApplication.countDocuments({ owner, status: "ready_to_apply" }),
        JobApplication.countDocuments({ owner, status: "needs_input" }),
    ]);
    return { nkApplied, nkSite, nkSkipped, easy, company, ready, needsInput, total: nkApplied + easy + company };
}

function text(c, before, hours) {
    const d = (k) => (before ? `  (+${Math.max(0, c[k] - (before[k] || 0))})` : "");
    return [
        `<b>Aaj ki applications: ${c.total}</b>${before ? `  (+${Math.max(0, c.total - (before.total || 0))} pichhle ${hours} ghante mein)` : ""}`,
        `Naukri (app mein): ${c.nkApplied}${d("nkApplied")}`,
        `LinkedIn Easy: ${c.easy}${d("easy")}`,
        `Company forms: ${c.company}${d("company")}`,
        `Naukri se company-site links: ${c.nkSite}${d("nkSite")}, skip: ${c.nkSkipped}`,
        `Company queue: ${c.ready} ready, ${c.needsInput} needs input`,
    ].join("\n");
}

async function tickAll(now = Date.now()) {
    const mins = istMinutes(now);
    if (mins < 7 * 60 || mins > 23 * 60 + 30) return;
    const User = require("../models/schema");
    for (const s of await NkSettings.find({ enabled: true }).select("owner reportAt reportSnap").lean()) {
        try {
            if (s.reportAt && now - new Date(s.reportAt).getTime() < EVERY_MS) continue;
            const c = await counts(s.owner, now);
            const hours = s.reportAt ? Math.round((now - new Date(s.reportAt).getTime()) / 360000) / 10 : 0;
            const user = await User.findById(s.owner);
            if (!user) continue;
            const sent = await require("./telegramBot").notifyUser(user, text(c, s.reportAt ? s.reportSnap : null, hours), { category: "home" });
            if (sent !== false) await NkSettings.updateOne({ owner: s.owner }, { $set: { reportAt: new Date(now), reportSnap: c } });
        } catch (e) { console.log("[jobReport] failed:", e.message); }
    }
}

module.exports = { tickAll, counts, text };

/*
 * Sites Autopilot leaves alone. A posting whose site shows a CAPTCHA, a bot check, a sign-in wall or an emailed code is not
 * attempted again: the site is remembered (per company on shared job boards, so one company's CAPTCHA on Lever does not stop
 * every Lever job) and its postings are skipped with "apply yourself". Workday always needs an account, so it is left alone
 * from the start. settings.leaveBlockedSites = false turns this off.
 *
 *   siteKey(url)                      "lever:acme", "greenhouse:acme", "ashby:acme", "smartrecruiters:Acme", or the host
 *   blockedReason(owner, posting)     why this posting is left alone, or null
 *   remember(owner, url, category)    a run hit one of the blockers: leave that site from now on
 */
const JobAutopilotSettings = require("../../models/jobAutopilotSettings");

const LEAVE = { captcha: "a CAPTCHA", access_denied: "bot protection", login_required: "a sign-in", mfa: "two-step verification", email_code: "an emailed code" };
const SIGN_IN_ATS = { workday: "Workday needs an account and a sign-in", amazon: "Amazon needs its own account and a sign-in" };

function siteKey(url) {
    let u; try { u = new URL(String(url || "")); } catch { return ""; }
    const host = u.host.toLowerCase();
    const seg = (u.pathname.split("/").filter(Boolean)[0] || "").toLowerCase();
    if (/greenhouse\.io$/.test(host)) return `greenhouse:${(u.searchParams.get("for") || (seg === "embed" ? "" : seg)).toLowerCase()}`;
    if (host === "jobs.lever.co") return `lever:${seg}`;
    if (host === "jobs.ashbyhq.com") return `ashby:${seg}`;
    if (host === "jobs.smartrecruiters.com") return `smartrecruiters:${seg}`;
    return host;
}

async function settingsOf(owner) { return JobAutopilotSettings.findOne({ owner }).select("leaveBlockedSites blockedSites").lean(); }

async function blockedReason(owner, posting) {
    const s = await settingsOf(owner);
    if (s && s.leaveBlockedSites === false) return null;
    if (SIGN_IN_ATS[posting.ats]) return `${SIGN_IN_ATS[posting.ats]}: Autopilot leaves it. Apply yourself on the site if you want this job.`;
    const key = siteKey(posting.applyUrl || posting.url);
    const hit = key && ((s && s.blockedSites) || []).find((b) => b.key === key);
    return hit ? `This site asked for ${LEAVE[hit.category] || "something only you can do"} before (${hit.at ? new Date(hit.at).toISOString().slice(0, 10) : "earlier"}): Autopilot leaves it. Apply yourself on the site if you want this job.` : null;
}

async function remember(owner, url, category) {
    if (!LEAVE[category]) return false;
    const key = siteKey(url);
    if (!key) return false;
    const r = await JobAutopilotSettings.updateOne({ owner, "blockedSites.key": { $ne: key } }, { $push: { blockedSites: { $each: [{ key, category, at: new Date() }], $slice: -500 } } });
    return r.modifiedCount > 0;
}

module.exports = { siteKey, blockedReason, remember, LEAVE, SIGN_IN_ATS };

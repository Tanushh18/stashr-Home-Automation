/*
 * Approving a filled company-site application in Telegram (until the Hub / website screens exist).
 *
 * When the tablet (or the laptop) has filled a form and stopped before Submit, you get one message: the job, the site, every answer
 * it put in (sensitive ones masked, as stored: applications.maskValue), the resume, and two buttons:
 *   ✅ Submit   approves exactly this filled form (its review hash); the server then sends it to the tablet again, which fills it
 *               the same way and taps Submit once (applications.submitIntent is the fence). A form that changed needs a new message.
 *   ⏭ Skip     withdraws the application; nothing is sent.
 * Buttons carry "ja:<application id>:<first 10 characters of the review hash>:s|x".
 */
const JobApplication = require("../../models/jobApplication");
const apps = require("./applications");

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const HASH_LEN = 10;

/** The message text for one application waiting for approval (pure: tested). */
function approvalText(app) {
    const p = app.progress || {};
    const host = (() => { try { return new URL(app.applyUrl || app.url).hostname; } catch { return ""; } })();
    const lines = (p.fields || []).filter((f) => f.ok !== false && f.value && !/^(skip|manual)$/.test(f.action || "")).slice(0, 30)
        .map((f) => `• ${esc(String(f.label).slice(0, 70))}: <b>${esc(apps.maskValue(f).slice(0, 80))}</b>`);
    const more = (p.fields || []).filter((f) => f.ok !== false && f.value).length - lines.length;
    return `📝 <b>Ready to submit</b> (the tablet filled it and stopped before Submit)\n${esc(app.title)} at <b>${esc(app.company)}</b>${host ? `\n🌐 ${esc(host)}` : ""}` +
        `\n\n${lines.join("\n") || "(no answers stored)"}${more > 0 ? `\n…and ${more} more` : ""}` +
        `\n📎 Resume: ${p.resumeUploaded ? esc(p.resumeShownAs || app.resumeFileName || "attached") : "<b>not attached</b>"}` +
        `\n\nTap ✅ Submit to send exactly this form (the tablet fills it again the same way and taps Submit once), or ⏭ Skip.`;
}

const SITE = "https://stashr.tanush.qd.je/linkedin";
/** Everything one sent application carried (pure: tested). Sensitive values stay masked, as stored. */
function reportText(app) {
    const s = app.submission || {}, ok = app.status === "submitted";
    const head = `${ok ? "✅ <b>Submitted</b>" : "⚠️ <b>Sent, but not confirmed</b>"}\n${esc(app.title)} at <b>${esc(app.company)}</b>${app.location ? `\n📍 ${esc(app.location)}` : ""}` +
        `\n📎 ${esc(app.resumeFileName || "resume")}\n🔗 ${esc(app.applyUrl || app.url)}` + (ok ? "" : `\n${esc(app.nextAction || "")}`);
    const rows = ((app.progress && app.progress.fields) || []).filter((f) => f.value && f.ok !== false).map((f) => `• ${esc(String(f.label).replace(/\s+/g, " ").slice(0, 80))}: <b>${esc(apps.maskValue(f).slice(0, 160))}</b>`);
    const said = s.evidence && s.evidence.text ? `\n\n🧾 The site said: ${esc(String(s.evidence.text).replace(/\s+/g, " ").slice(0, 200))}` : "";
    const tail = `${said}\n\n✏️ Something wrong? Edit and send again: ${SITE}?application=${app._id}`;
    let body = "";
    for (const r of rows) { if (head.length + body.length + r.length + tail.length > 3900) { body += "\n…more on the website"; break; } body += `\n${r}`; }
    return `${head}\n${body || "\n(no answers stored)"}${tail}`;
}

/** Sends the details of up to `limit` applications sent since 12 Dec 2026 that you have not had yet. Never throws. */
async function reportDue(owner, limit = 3) {
    // Silent mode: application details are not pushed to Telegram; /jobs returns aggregates on request.
    return 0;
    let sent = 0;
    try {
        const User = require("../../models/schema");
        const tb = require("../telegramBot");
        const user = await User.findById(owner).select("telegram telegramHookId dataKey name");
        const state = user && await tb.readState(user);
        if (!state || !state.chatId || !state.botToken) return 0;
        const due = await JobApplication.find({ owner, reportedAt: null, status: { $in: ["submitted", "submission_unconfirmed"] }, "submission.intentAt": { $gte: new Date("2026-12-12T00:00:00+05:30") } }).sort({ "submission.intentAt": 1 }).limit(limit).lean();
        for (const app of due) {
            const claimed = await JobApplication.updateOne({ _id: app._id, reportedAt: null }, { $set: { reportedAt: new Date() } });
            if (!claimed.modifiedCount) continue;
            const r = await tb.send(state.botToken, state.chatId, reportText(app));
            if (r && r.ok) sent++; else await JobApplication.updateOne({ _id: app._id }, { $set: { reportedAt: null } });
        }
    } catch (e) { console.log("[jobs] Telegram report failed:", e.message); }
    return sent;
}

/** The tablet is stopped at a code or a CAPTCHA and shows its screen on the Jobs page. Never throws. */
async function needHelp(owner, app) {
    // Tablet progress, CAPTCHAs and job details are shown on the Stashr Jobs page only.
    return false;
    try {
        const User = require("../../models/schema");
        const tb = require("../telegramBot");
        const user = await User.findById(owner).select("telegram telegramHookId dataKey name");
        const state = user && await tb.readState(user);
        if (state && state.chatId && state.botToken) await tb.send(state.botToken, state.chatId, `${app.company}: the tablet needs you (a code or a CAPTCHA). Open the Jobs page on Stashr within 3 minutes.`);
    } catch (e) { console.log("[jobs] Telegram help message failed:", e.message); }
}

/** Sends the approval message for an application waiting for approval. Never throws; -> whether it was sent. */
async function ask(owner, id) {
    // Approval is handled on the Stashr Jobs page; Telegram stays count-only.
    return false;
    try {
        const app = await JobApplication.findOne({ _id: id, owner }).lean();
        if (!app || app.status !== "awaiting_approval" || !app.progress || !app.progress.reviewHash) return false;
        const User = require("../../models/schema");
        const tb = require("../telegramBot");
        const user = await User.findById(owner).select("telegram telegramHookId dataKey name");
        if (!user) return false;
        const state = await tb.readState(user);
        if (!state || !state.chatId || !state.botToken) return false;
        const h = app.progress.reviewHash.slice(0, HASH_LEN);
        const r = await tb.send(state.botToken, state.chatId, approvalText(app), { reply_markup: { inline_keyboard: [[{ text: "✅ Submit", callback_data: `ja:${app._id}:${h}:s` }, { text: "⏭ Skip", callback_data: `ja:${app._id}:${h}:x` }]] } });
        if (r && r.ok) await apps.log(app._id, "info", "approval", "Approval asked in Telegram");
        return Boolean(r && r.ok);
    } catch (e) { console.log("[jobs] Telegram approval message failed:", e.message); return false; }
}

/** A tap on ✅ Submit / ⏭ Skip. -> the reply to show in the chat. */
async function answer(owner, { id, hash, choice }) {
    const app = await JobApplication.findOne({ _id: id, owner }).lean();
    if (!app) return "That application is gone.";
    const what = `${app.title} at ${app.company}`;
    if (choice === "x") {
        if (["submitted", "submitting", "withdrawn"].includes(app.status)) return `${what} is already ${app.status}.`;
        await apps.setStatus(owner, id, "withdrawn", { note: "skipped in Telegram" });
        return `⏭ Skipped: ${what}. Nothing was sent.`;
    }
    if (app.status !== "awaiting_approval") return `${what} is ${app.status.replace(/_/g, " ")} now: nothing to approve.`;
    if (!app.progress || !String(app.progress.reviewHash || "").startsWith(hash)) return `The form of ${what} changed since that message: a new one comes after the tablet fills it again.`;
    await apps.approve(owner, id, app.progress.reviewHash, "telegram");
    return `✅ Approved: ${what}. The tablet fills it again and submits it at its next free moment; you get the result here.`;
}

module.exports = { needHelp, reportText, reportDue, ask, answer, approvalText, HASH_LEN };

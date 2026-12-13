/*
 * Gmail -> the application tracker. The existing Job Apply Gmail monitor (utils/liGmailMonitor.js, the one Gmail connection Stashr
 * has) matches each message to a job by company and title; when the best match is a Jobs Autopilot application it calls onEmail().
 *
 * onEmail classifies the message (confirmation, assessment, interview, offer, rejection, request for documents), ignores marketing
 * and job alerts, moves the application's status forward (never backwards), stores only the subject and sender (no bodies), and creates
 * at most one reminder per message (assessments and interviews), delivered by the existing Telegram reminder scheduler.
 */
const JobApplication = require("../../models/jobApplication");
const Reminder = require("../../models/reminder");
const monitorClassify = () => require("../liGmailMonitor").classify;
const apps = require("./applications");

const MARKETING = /(job alert|jobs? for you|recommended jobs|new jobs matching|newsletter|webinar|unsubscribe from (these|job alerts)|top picks|people also viewed|career fair|hiring event near you|is hiring\b(?!.*your application))/i;
// Adverts that sound like news ("Congrats! You're shortlisted for a credit card"), judged on the sender and the subject.
const PROMO = /@[^>\s]*(offers?|promo|marketing|deals|sampark\.gov)[^>\s]*|credit card|rupay|cashback|pre-?approved|\bloan\b/i;
const CONFIRM = /(application (has been )?(received|submitted)|thank(s| you) for (applying|your application|your interest in)|we (have )?received your application|your application (to|for) .{0,80} (has been|was) (received|submitted))/i;
const DOCS = /(upload (your )?(documents|id proof|certificates)|submit (the|your) (documents|form)|background verification form|additional (documents|information) (required|needed))/i;

/** -> confirmation | assessment | interview | offer | rejected | action | "" */
function classifyFor(subject, snippet, body) {
    const text = `${subject} ${snippet} ${body}`;
    if (MARKETING.test(`${subject} ${snippet}`)) return "";
    const c = monitorClassify()(subject, snippet, body);
    if (c === "action" && DOCS.test(text)) return "documents";
    if (c) return c;
    if (CONFIRM.test(text)) return "confirmation";
    return "";
}

const NEXT = { confirmation: "submitted", assessment: "assessment_received", interview: "interview", offer: "offer_received", rejected: "rejected" };

/** A date-time string the reminder parser accepts ("dd/mm/yy HH:MM") in the account's zone. */
function whenOf(ms, tz) {
    const { zonedParts } = require("../reminders");
    const p = zonedParts(ms, tz);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(p.day ?? p.d)}/${pad(p.month ?? p.mo)}/${String(p.year ?? p.y).slice(2)} ${pad(p.hour ?? p.h)}:${pad(p.minute ?? p.mi)}`;
}

async function createJobReminder(owner, app, { dueAt, title, text, priority = "normal", jobKey }) {
    const reminders = require("../reminders");
    if (jobKey && await Reminder.exists({ owner, jobKey })) return null;
    const tz = await reminders.tzOf(owner);
    const r = await reminders.createScheduled(owner, { contact: "tanush", title: String(title).slice(0, 120), text: String(text).slice(0, 900), when: whenOf(Math.max(dueAt, Date.now() + 2 * 60000), tz) }, "jobs-autopilot", "web");
    if (r.error) throw Object.assign(new Error(r.error), { status: 400 });
    try { await Reminder.updateOne({ _id: r.reminder._id }, { $set: { jobApplicationId: app._id, priority, ...(jobKey ? { jobKey } : {}) } }); }
    catch (e) { if (e && e.code === 11000) { await Reminder.deleteOne({ _id: r.reminder._id }); return null; } throw e; }
    return r.reminder._id;
}

async function onEmail(owner, app, { messageId, subject = "", from = "", snippet = "", body = "", receivedAt = Date.now() }) {
    const type = PROMO.test(`${from} ${subject}`) ? "" : classifyFor(subject, snippet, body);
    if (!type) return { type: "", linked: false };
    const fresh = await JobApplication.findOne({ _id: app._id, owner }).select("status emails company title").lean();
    if (!fresh) return { type, linked: false };
    if ((fresh.emails || []).some((e) => e.messageId === messageId)) return { type, linked: true, duplicate: true };
    await JobApplication.updateOne({ _id: app._id }, { $push: { emails: { $each: [{ messageId, eventType: type, subject: String(subject).slice(0, 180), from: String(from).slice(0, 160), receivedAt: new Date(receivedAt) }], $slice: -50 } } });
    const to = NEXT[type];
    let moved = false;
    if (to && to !== fresh.status && apps.canMove(fresh.status, to, "system")) {
        const extra = to === "submitted" ? { "submission.evidence.kind": "email", "submission.evidence.text": String(subject).slice(0, 300), "submission.outcome": "confirmed_by_email", "submission.confirmedAt": new Date(receivedAt) } : {};
        if (type === "rejected") Object.assign(extra, { nextAction: "" });
        await apps.move(owner, app._id, to, "system", { from: fresh.status, extra, note: `email: ${String(subject).slice(0, 80)}` }).then(() => { moved = true; }).catch(() => {});
    }
    // The company's own mail proves it arrived: the applied list and the count take it as confirmed.
    if (type !== "documents") await require("./done").confirm(owner, app._id);
    let reminder = null;
    const label = `${fresh.title} at ${fresh.company}`;
    if (type === "assessment") reminder = await createJobReminder(owner, fresh, { dueAt: Date.now() + 3 * 3600000, title: `Assessment: ${label}`, text: `An assessment arrived for ${label}: "${String(subject).slice(0, 140)}". Check its deadline in Gmail.`, priority: "high", jobKey: `email:${messageId}` }).catch(() => null);
    if (type === "interview") reminder = await createJobReminder(owner, fresh, { dueAt: Date.now() + 2 * 3600000, title: `Interview: ${label}`, text: `Interview email for ${label}: "${String(subject).slice(0, 140)}". Confirm the slot and prepare.`, priority: "urgent", jobKey: `email:${messageId}` }).catch(() => null);
    if (type === "documents") reminder = await createJobReminder(owner, fresh, { dueAt: Date.now() + 6 * 3600000, title: `Documents: ${label}`, text: `${fresh.company} asked for documents: "${String(subject).slice(0, 140)}".`, priority: "high", jobKey: `email:${messageId}` }).catch(() => null);
    if (type === "offer") reminder = await createJobReminder(owner, fresh, { dueAt: Date.now() + 3600000, title: `Offer: ${label}`, text: `An offer email arrived for ${label}. Read it and reply.`, priority: "urgent", jobKey: `email:${messageId}` }).catch(() => null);
    return { type, linked: true, moved, reminder };
}

/** Follow-up reminders for applications sent a week ago without any reply (one per application). */
async function followUps(owner, now = Date.now()) {
    const due = await JobApplication.find({ owner, status: { $in: ["submitted", "submission_unconfirmed"] }, followUpAt: { $lte: new Date(now) } }).select("_id company title status").limit(20).lean();
    let made = 0;
    for (const a of due) {
        const id = await createJobReminder(owner, a, { dueAt: now + 5 * 60000, title: `Follow up: ${a.title} at ${a.company}`, text: a.status === "submission_unconfirmed" ? `Check whether your application to ${a.company} (${a.title}) went through: Stashr saw no confirmation.` : `No reply yet from ${a.company} for ${a.title} (applied a week ago). Consider a follow-up.`, priority: a.status === "submission_unconfirmed" ? "high" : "normal", jobKey: `followup:${a._id}` }).catch(() => null);
        await JobApplication.updateOne({ _id: a._id }, { $set: { followUpAt: null } });
        if (id) made++;
    }
    return made;
}

module.exports = { PROMO, onEmail, classifyFor, followUps, createJobReminder, whenOf, MARKETING };

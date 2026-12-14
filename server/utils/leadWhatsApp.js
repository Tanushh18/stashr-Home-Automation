/**
 * Shares a ShineOne lead from normal WhatsApp: the home tablet sends the lead details
 * to a person you choose (e.g. Papa, who then calls the lead). The chat is deliberately kept unarchived.
 * Used by the Leads app and Stashr Leads page. Uses the administrator tablet and never archives this recipient chat.
 */
const mongoose = require("mongoose");
const Lead = require("../models/Lead");
const LeadBanner = require("../models/LeadBanner");
const WaSend = require("../models/waSend");
const User = require("../models/schema");
const automation = require("./homeAutomation");
const wa = require("./waSender");
const { ADMINS } = require("./registryDefaults");

const contactSchema = new mongoose.Schema({
    name: { type: String, default: "" },
    phone: { type: String, required: true, unique: true },
    uses: { type: Number, default: 0 },
    lastUsedAt: { type: Date, default: null }
}, { timestamps: true, collection: "leadsharecontacts" });
const ShareContact = mongoose.models.LeadShareContact || mongoose.model("LeadShareContact", contactSchema);

const err = (status, message) => Object.assign(new Error(message), { status });

/** The Stashr account whose tablet sends the messages. */
async function senderOwner() {
    const email = String(process.env.LEADS_WA_OWNER || ADMINS[0] || "").toLowerCase();
    const u = email ? await User.findOne({ email }).select("_id") : null;
    if (!u) throw err(503, "No Stashr account is set to send WhatsApp messages.");
    return u._id;
}

/** The project the lead asked about: the name you gave the ad banner it came from ("Reliance Met City", "Pyramid-86"). */
async function placeOf(l) {
    if (!l || !l.banner) return "";
    const b = await LeadBanner.findOne({ key: l.banner }).select("name adName segment").lean();
    return b ? String(b.name || `${b.segment} ${b.adName}`).trim() : "";
}

/** The lead's details as one WhatsApp message. */
function leadText(l, note = "", place = "") {
    const rows = [
        ["Project", place], ["Name", l.name], ["Phone", l.phone], ["List", l.origin], ["Status", l.status || "New"], ["Category", l.category],
        ["Requirement", l.requirement], ["Budget", l.budget], ["Address", l.address], ["Plot", l.plotInFarukhNagar], ["Notes", l.notes]
    ].filter(([, v]) => v && String(v).trim());
    return [String(note || "").trim(), "*Lead*", ...rows.map(([k, v]) => `${k}: ${String(v).trim()}`)].filter(Boolean).join("\n").slice(0, 900);
}

/** The built-in document recipients are added once, while every existing saved person is retained. */
const DEFAULT_DOCUMENT_RECIPIENT_PHONES = ["9811946056", "9899334123", "8130483894"];

/** Saved people to share with, most used first. */
async function contacts() {
    await Promise.all(DEFAULT_DOCUMENT_RECIPIENT_PHONES.map((number) => {
        const phone = wa.normalizePhone(number);
        return phone ? ShareContact.updateOne(
            { phone },
            { $setOnInsert: { phone, name: "" } },
            { upsert: true }
        ) : Promise.resolve();
    }));
    const list = await ShareContact.find({}).sort({ uses: -1, lastUsedAt: -1, name: 1, phone: 1 }).limit(100).lean();
    return list.map((c) => ({ id: String(c._id), name: c.name, phone: c.phone }));
}
async function removeContact(id) { if (mongoose.isValidObjectId(id)) await ShareContact.deleteOne({ _id: id }); }

/** Queues the lead's details to `phone` on the tablet, saves the person, notes it on the lead. -> { sendId, text, contact } */
async function shareLead(leadId, { phone = "", toName = "", note = "", byName = "", scope = {}, hold = true } = {}, now = Date.now()) {
    const lead = await Lead.findOne({ _id: leadId, ...scope });
    if (!lead) throw err(404, "Lead not found.");
    const to = wa.normalizePhone(phone);
    if (!to) throw err(400, "Enter a valid 10-digit mobile number to send to.");
    const owner = await senderOwner();
    const tablet = await wa.tabletOf(owner, now);
    // Tablet offline or busy: the lead waits in the queue (a batch of one) and goes when the tablet is free, one message at a time.
    const holdIt = async (why) => {
        if (!hold) throw err(409, why);
        const name = String(toName || "").trim().slice(0, 80);
        const b = await Batch.create({ leadIds: [lead._id], phone: to, name, note: String(note || "").slice(0, 300), byName: String(byName || "").slice(0, 80), runAt: new Date(now), gapMin: 1 });
        return { held: true, why, batchId: String(b._id), text: leadText(lead, String(note || "").slice(0, 300), await placeOf(lead)), contact: { id: "", name, phone: to } };
    };
    if (!tablet) return holdIt("The home tablet is offline");
    if (await WaSend.exists({ owner, status: "queued" })) return holdIt("The tablet is sending another message");
    const s = await wa.settingsOf(owner);
    const text = leadText(lead, String(note || "").slice(0, 300), await placeOf(lead));
    const local = automation.localParts(now, s.timezone);
    const name = String(toName || "").trim().slice(0, 80);
    const send = await wa.dispatch({ owner, tablet, sheet: null, recipient: null, phone: to, name, text, kind: "lead", day: local.date, now,
        account: "normal", archiveAfter: false });
    if (!send) return holdIt("The tablet's queue is full");
    const contact = await ShareContact.findOneAndUpdate({ phone: to }, { $set: { lastUsedAt: new Date(now), ...(name ? { name } : {}) }, $inc: { uses: 1 } }, { upsert: true, returnDocument: "after" });
    lead.whatsappHistory.push({ at: new Date(now), templateName: `Shared with ${contact.name || to}`, byName: String(byName || "").slice(0, 80) });
    await lead.save();
    return { sendId: String(send._id), text, contact: { id: String(contact._id), name: contact.name, phone: contact.phone } };
}

const Batch = require("../models/leadShareBatch");
const MAX_BATCH = 50, MAX_AHEAD_MS = 60 * 24 * 3600 * 1000;

const batchOut = (b) => ({ id: String(b._id), total: b.leadIds.length, sent: b.done.length, failed: (b.failed || []).length, phone: b.phone, name: b.name, note: b.note, runAt: b.runAt, gapMin: b.gapMin, status: b.status, lastError: b.lastError || "" });

/** Several leads to one person: at `at` (ISO time) or in `delayMin` minutes, or now; one lead every `gapMin` minutes. */
async function scheduleBatch({ ids = [], phone = "", toName = "", note = "", at = null, delayMin = 0, gapMin = 1, byName = "", scope = {} } = {}, now = Date.now()) {
    const uniq = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter((x) => mongoose.isValidObjectId(x)))];
    if (!uniq.length) throw err(400, "Pick at least one lead.");
    if (uniq.length > MAX_BATCH) throw err(400, `Send at most ${MAX_BATCH} leads at once.`);
    const to = wa.normalizePhone(phone);
    if (!to) throw err(400, "Enter a valid 10-digit mobile number to send to.");
    const found = await Lead.find({ _id: { $in: uniq }, ...scope }).select("_id").lean();
    if (!found.length) throw err(404, "Leads not found.");
    let runAt = now;
    if (at) { runAt = new Date(at).getTime(); if (!Number.isFinite(runAt)) throw err(400, "That time is not valid."); }
    else if (Number(delayMin) > 0) runAt = now + Math.min(Number(delayMin), 60 * 24 * 60) * 60000;
    if (runAt > now + MAX_AHEAD_MS) throw err(400, "Pick a time within the next 60 days.");
    const order = new Map(uniq.map((x, i) => [x, i]));
    const leadIds = found.map((l) => l._id).sort((a, b) => order.get(String(a)) - order.get(String(b)));
    const b = await Batch.create({ leadIds, phone: to, name: String(toName || "").trim().slice(0, 80), note: String(note || "").slice(0, 300), byName: String(byName || "").slice(0, 80), runAt: new Date(Math.max(runAt, now)), gapMin: Math.min(240, Math.max(1, Math.round(Number(gapMin) || 1))) });
    if (b.runAt.getTime() <= now) await tickBatches(now).catch(() => {});
    return batchOut(await Batch.findById(b._id).lean());
}
async function listBatches() { return (await Batch.find({ status: { $in: ["scheduled", "running"] } }).sort({ runAt: 1 }).limit(50).lean()).map(batchOut); }
async function cancelBatch(id) {
    if (!mongoose.isValidObjectId(id)) throw err(404, "Not found.");
    const r = await Batch.updateOne({ _id: id, status: { $in: ["scheduled", "running"] } }, { $set: { status: "cancelled" } });
    if (!r.matchedCount) throw err(404, "That schedule is already finished.");
}
/** Each minute: sends the next lead of every due batch (the tablet takes one message at a time; a busy or offline tablet just waits). */
async function tickBatches(now = Date.now()) {
    const due = await Batch.find({ status: { $in: ["scheduled", "running"] }, runAt: { $lte: new Date(now) } }).sort({ runAt: 1 }).limit(5);
    // Safe mode: nothing while the tablet is offline or a message is on its way, and one lead a minute across every batch.
    if (!due.length) return;
    const owner = await senderOwner().catch(() => null);
    if (!owner || !(await wa.tabletOf(owner, now)) || (await WaSend.exists({ owner, status: "queued" }))) return;
    for (const b of due) {
        if (b.lastSentAt && now - b.lastSentAt.getTime() < b.gapMin * 60000) continue;
        const skip = new Set([...b.done, ...(b.failed || []).map((f) => f.lead)].map(String));
        const next = b.leadIds.find((x) => !skip.has(String(x)));
        if (!next) { b.status = "done"; await b.save(); continue; }
        try {
            await shareLead(next, { phone: b.phone, toName: b.name, note: b.note, byName: b.byName, hold: false }, now);
            b.done.push(next); b.lastSentAt = new Date(now); b.lastError = ""; b.status = "running"; b.attempts = 0;
        } catch (e) {
            b.lastError = e.message || "failed";
            if (e.status === 404) b.failed.push({ lead: next, error: b.lastError });
            // 409 = the tablet is offline or busy: the lead keeps waiting, it is not a failed try.
            else if (e.status !== 409 && ++b.attempts > 60) { b.failed.push({ lead: next, error: b.lastError }); b.attempts = 0; }
        }
        if (b.done.length + b.failed.length >= b.leadIds.length) b.status = "done";
        await b.save();
        if (b.lastSentAt && b.lastSentAt.getTime() === now) break;
    }
}

module.exports = { scheduleBatch, listBatches, cancelBatch, tickBatches, senderOwner, leadText, placeOf, contacts, removeContact, shareLead, ShareContact };

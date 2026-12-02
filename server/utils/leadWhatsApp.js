/**
 * Shares a ShineOne lead on WhatsApp: the home tablet (the same tablet and queue as the WhatsApp sender) sends the lead's details
 * to a person you choose (e.g. Papa, who then calls the lead). The numbers you send to are saved and offered next time.
 * Used by the Leads app and by Stashr's Leads page. The tablet belongs to the Stashr administrator's account.
 */
const mongoose = require("mongoose");
const Lead = require("../models/Lead");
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

/** The lead's details as one WhatsApp message. */
function leadText(l, note = "") {
    const rows = [
        ["Name", l.name], ["Phone", l.phone], ["List", l.origin], ["Status", l.status || "New"], ["Category", l.category],
        ["Requirement", l.requirement], ["Budget", l.budget], ["Address", l.address], ["Plot", l.plotInFarukhNagar], ["Notes", l.notes]
    ].filter(([, v]) => v && String(v).trim());
    return [String(note || "").trim(), "*Lead*", ...rows.map(([k, v]) => `${k}: ${String(v).trim()}`)].filter(Boolean).join("\n").slice(0, 900);
}

/** Saved people to share with, most used first. */
async function contacts() {
    const list = await ShareContact.find({}).sort({ uses: -1, lastUsedAt: -1, name: 1 }).limit(100).lean();
    return list.map((c) => ({ id: String(c._id), name: c.name, phone: c.phone }));
}
async function removeContact(id) { if (mongoose.isValidObjectId(id)) await ShareContact.deleteOne({ _id: id }); }

/** Queues the lead's details to `phone` on the tablet, saves the person, notes it on the lead. -> { sendId, text, contact } */
async function shareLead(leadId, { phone = "", toName = "", note = "", byName = "", scope = {} } = {}, now = Date.now()) {
    const lead = await Lead.findOne({ _id: leadId, ...scope });
    if (!lead) throw err(404, "Lead not found.");
    const to = wa.normalizePhone(phone);
    if (!to) throw err(400, "Enter a valid 10-digit mobile number to send to.");
    const owner = await senderOwner();
    const tablet = await wa.tabletOf(owner, now);
    if (!tablet) throw err(409, "The home tablet is offline, so WhatsApp cannot be sent now.");
    if (await WaSend.exists({ owner, phone: to, status: "queued" })) throw err(409, "A message to this number is already on its way. Try again in a minute.");
    const s = await wa.settingsOf(owner);
    const text = leadText(lead, String(note || "").slice(0, 300));
    const local = automation.localParts(now, s.timezone);
    const name = String(toName || "").trim().slice(0, 80);
    const send = await wa.dispatch({ owner, tablet, sheet: null, recipient: null, phone: to, name, text, kind: "lead", day: local.date, now,
        account: wa.accountsOn(s)[0], archiveAfter: false });
    if (!send) throw err(409, "The tablet's queue is full. Try again in a few minutes.");
    const contact = await ShareContact.findOneAndUpdate({ phone: to }, { $set: { lastUsedAt: new Date(now), ...(name ? { name } : {}) }, $inc: { uses: 1 } }, { upsert: true, returnDocument: "after" });
    lead.whatsappHistory.push({ at: new Date(now), templateName: `Shared with ${contact.name || to}`, byName: String(byName || "").slice(0, 80) });
    await lead.save();
    return { sendId: String(send._id), text, contact: { id: String(contact._id), name: contact.name, phone: contact.phone } };
}

module.exports = { senderOwner, leadText, contacts, removeContact, shareLead, ShareContact };

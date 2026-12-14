const mongoose = require("mongoose");

// A WhatsApp reminder: one message to one of the fixed contacts, sent from the normal WhatsApp on the tablet at a set time.
// status: draft (being made or edited in Telegram, never sent) -> scheduled -> sending (handed to the tablet) -> sent | failed
//         cancelled at any point before it is sent.
const reminderSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    status: { type: String, enum: ["draft", "scheduled", "sending", "sent", "failed", "cancelled", "done"], default: "draft", index: true },
    step: { type: String, enum: ["to", "when", "date", "text", "ready"], default: "to" },   // what is being asked for right now
    contact: { type: String, default: "" },                     // key of the contact (tanush, mom, dad, shineone)
    name: { type: String, default: "" },                        // the contact's name when it was chosen
    phone: { type: String, default: "" },                       // digits with the country code, e.g. 918130483894
    text: { type: String, default: "", maxlength: 900 },
    dueAt: { type: Date, default: null, index: true },
    account: { type: String, enum: ["normal"], default: "normal" },
    createdBy: { type: String, default: "" },                   // who asked for it (the Telegram name, or the website user)
    via: { type: String, enum: ["telegram", "web", "widget", "jarvis", "leads-app"], default: "telegram" },
    sendId: { type: mongoose.Schema.Types.ObjectId, default: null },   // the WhatsApp send on the tablet
    attempts: { type: Number, default: 0 },
    error: { type: String, default: "" },
    sentAt: { type: Date, default: null },
    // reminders and tasks that repeat, and their lead
    title: { type: String, default: "", maxlength: 120 },
    kind: { type: String, enum: ["reminder", "task"], default: "reminder" },
    purpose: { type: String, enum: ["reminder", "lead-follow-up"], default: "reminder", index: true },
    repeatDays: { type: Number, default: 0, min: 0, max: 365 },   // 0 = once; n = again every n days until done or cancelled
    sentCount: { type: Number, default: 0 },
    lastSentAt: { type: Date, default: null },
    history: { type: [{ at: Date, status: String, error: String, _id: false }], default: [] },   // the last 30 sends
    leadId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    leadName: { type: String, default: "" },
    leadPhone: { type: String, default: "" },
    leads: { type: [{ _id: false, id: { type: mongoose.Schema.Types.ObjectId }, name: { type: String, default: "" }, phone: { type: String, default: "" }, sourceType: { type: String, default: "" } }], default: [] },  // every linked lead (leadId = the first)
    withLead: { type: Boolean, default: true },
    digestMonth: { type: String, default: "" },                    // "2026-12": the month's lead follow-ups, listed when it is sent                    // add the lead's details under the message
    doneAt: { type: Date, default: null },
    // Stashr Jobs Autopilot: a reminder tied to one tracked application (assessment deadline, interview, follow-up)
    jobApplicationId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    priority: { type: String, enum: ["low", "normal", "high", "urgent"], default: "normal" },
    jobKey: { type: String, default: undefined }                  // what created it (e.g. "email:<messageId>"): never twice
}, { timestamps: true });
reminderSchema.index({ owner: 1, status: 1, dueAt: 1 });
reminderSchema.index({ "leads.id": 1 });
reminderSchema.index({ owner: 1, jobKey: 1 }, { unique: true, partialFilterExpression: { jobKey: { $type: "string" } } });

module.exports = mongoose.models.Reminder || mongoose.model("Reminder", reminderSchema);

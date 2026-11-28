const mongoose = require("mongoose");

// A WhatsApp reminder: one message to one of the fixed contacts, sent from the normal WhatsApp on the tablet at a set time.
// status: draft (being made or edited in Telegram, never sent) -> scheduled -> sending (handed to the tablet) -> sent | failed
//         cancelled at any point before it is sent.
const reminderSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    status: { type: String, enum: ["draft", "scheduled", "sending", "sent", "failed", "cancelled"], default: "draft", index: true },
    step: { type: String, enum: ["to", "when", "date", "text", "ready"], default: "to" },   // what is being asked for right now
    contact: { type: String, default: "" },                     // key of the contact (tanush, mom, dad, shineone)
    name: { type: String, default: "" },                        // the contact's name when it was chosen
    phone: { type: String, default: "" },                       // digits with the country code, e.g. 918130483894
    text: { type: String, default: "", maxlength: 900 },
    dueAt: { type: Date, default: null, index: true },
    account: { type: String, enum: ["normal"], default: "normal" },
    createdBy: { type: String, default: "" },                   // who asked for it (the Telegram name, or the website user)
    via: { type: String, enum: ["telegram", "web", "widget", "jarvis"], default: "telegram" },
    sendId: { type: mongoose.Schema.Types.ObjectId, default: null },   // the WhatsApp send on the tablet
    attempts: { type: Number, default: 0 },
    error: { type: String, default: "" },
    sentAt: { type: Date, default: null }
}, { timestamps: true });
reminderSchema.index({ owner: 1, status: 1, dueAt: 1 });

module.exports = mongoose.models.Reminder || mongoose.model("Reminder", reminderSchema);

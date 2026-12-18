const mongoose = require("mongoose");

// The record of every message handed to the tablet. The counts on the website and the daily limit are read from here,
// so what the website shows is what actually went out.
const waSendSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    sheet: { type: mongoose.Schema.Types.ObjectId, index: true },
    recipient: { type: mongoose.Schema.Types.ObjectId, index: true },
    phone: { type: String, default: "" },
    name: { type: String, default: "" },
    text: { type: String, default: "" },
    kind: { type: String, enum: ["scheduled", "test", "report", "custom", "lead", "reminder", "document"], default: "scheduled" },
    account: { type: String, enum: ["business", "normal"], default: "business" },   // which WhatsApp sent it
    imageIndex: { type: Number, default: 0 },
    driveFileId: { type: String, default: "" },
    resumeDoc: { type: Boolean, default: false },                       // the document is the user's own resume, written when the tablet asks for it
    resumeTitle: { type: String, default: "" },
    fileName: { type: String, default: "" },
    mimeType: { type: String, default: "" },
    deliveryBatchId: { type: mongoose.Schema.Types.ObjectId, index: true },
    deliveryItemId: { type: String, default: "" },                      // which of the sheet's pictures this message uses
    status: { type: String, enum: ["queued", "sent", "failed"], default: "queued", index: true },
    result: { type: String, default: "" },
    steps: { type: [{ key: String, label: String, state: String, note: String, at: Date, _id: false }], default: [] },   // what happened, in order (see utils/waSteps.js)
    failedWhere: { type: String, default: "" },                    // "server", "tablet" or "whatsapp" when it failed
    device: { type: mongoose.Schema.Types.ObjectId },
    commandId: { type: String, default: "", index: true },
    day: { type: String, default: "", index: true },               // the account's local date, "2026-11-12"
    queuedAt: { type: Date, default: Date.now },
    doneAt: Date
}, { timestamps: true });
waSendSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

module.exports = mongoose.models.WaSend || mongoose.model("WaSend", waSendSchema);

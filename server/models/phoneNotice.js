const mongoose = require("mongoose");

// A notification a phone shared with Jarvis (Stashr Location: "Share notifications with Jarvis", which also needs Android's
// Notification access switched on by the phone's own user). Only the app, title and a short text are kept, codes taken out,
// and only for a day. `key` is Android's notification key, so an update replaces the row and a dismissed one is removed.
const phoneNoticeSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    device: { type: mongoose.Schema.Types.ObjectId, required: true },
    person: { type: String, default: "" },
    key: { type: String, required: true, maxlength: 200 },
    app: { type: String, default: "", maxlength: 60 },
    title: { type: String, default: "", maxlength: 140 },
    text: { type: String, default: "", maxlength: 300 },
    at: { type: Date, default: Date.now }
});
phoneNoticeSchema.index({ at: 1 }, { expireAfterSeconds: 24 * 3600 });
phoneNoticeSchema.index({ owner: 1, device: 1, key: 1 }, { unique: true });
phoneNoticeSchema.index({ owner: 1, at: -1 });

module.exports = mongoose.models.PhoneNotice || mongoose.model("PhoneNotice", phoneNoticeSchema);

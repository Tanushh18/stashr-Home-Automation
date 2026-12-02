const mongoose = require("mongoose");

// One SMS a website (ggnHome, Shine One...) handed to Stashr. The text is kept only until it is sent, so a log never holds an OTP.
// Deleted after 60 days.
const schema = new mongoose.Schema({
    service: { type: String, required: true, index: true },          // which website sent it ("ggnhome", "shine"...)
    mode: { type: String, enum: ["sms", "display"], default: "sms" }, // "display": the phone only shows it (OTP preview)
    phone: { type: String, required: true },
    message: { type: String, default: "" },
    status: { type: String, enum: ["pending", "sending", "sent", "failed", "expired"], default: "pending", index: true },
    delivery: { type: String, default: "" },
    error: { type: String, default: "" },
    attempts: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
    clientRef: { type: String, default: "" },
    deviceId: { type: String, default: "" },
    deviceName: { type: String, default: "" },
    claimedAt: { type: Date, default: null },
    sentAt: { type: Date, default: null }
}, { timestamps: true });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });

module.exports = mongoose.models.SmsMessage || mongoose.model("SmsMessage", schema);

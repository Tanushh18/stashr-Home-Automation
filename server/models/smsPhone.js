const mongoose = require("mongoose");

// One row per phone running the SMS Service app. `role` says which website's messages it may send:
// "ggnhome" (GGN Home only), "shine" (everything else), "both".
const schema = new mongoose.Schema({
    deviceId: { type: String, required: true, unique: true },
    name: { type: String, default: "Android phone" },
    role: { type: String, enum: ["shine", "ggnhome", "both"], default: "both" },
    enabled: { type: Boolean, default: true },
    ready: { type: Boolean, default: true },
    appVersion: { type: String, default: "" },
    lastSeen: { type: Date, default: null },
    lastSentAt: { type: Date, default: null },
    sentTotal: { type: Number, default: 0 },
    failedTotal: { type: Number, default: 0 },
    lastError: { type: String, default: "" }
}, { timestamps: true });

module.exports = mongoose.models.SmsPhone || mongoose.model("SmsPhone", schema);

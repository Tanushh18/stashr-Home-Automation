const mongoose = require("mongoose");

// Dedicated read-only Gmail connection for job-application tracking.
// The refresh token is sealed with the Stashr account data key; message bodies are never stored.
const liGmailLinkSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true, index: true },
    email: { type: String, default: "" },
    enc: { type: String, default: "" },
    enabled: { type: Boolean, default: true },
    scanLockUntil: { type: Date, default: null },
    seenMessageIds: { type: [String], default: [] },
    historyPageToken: { type: String, default: "" },
    rules: { type: Number, default: 0 },     // which reading of the mail the counts come from
    historyBackfillVersion: { type: Number, default: 0 },
    rejectedCount: { type: Number, default: 0 },
    rejectedJobIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    lastScanAt: { type: Date, default: null },
    lastSuccessAt: { type: Date, default: null },
    lastError: { type: String, default: "" }
}, { timestamps: true, minimize: false });

module.exports = mongoose.models.LiGmailLink || mongoose.model("LiGmailLink", liGmailLinkSchema);

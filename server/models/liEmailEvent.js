const mongoose = require("mongoose");

// What Gmail said about an application. A rejection or confirmation is kept as its type only (no subject or text); bodies are never stored.
const liEmailEventSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    jobId: { type: mongoose.Schema.Types.ObjectId, ref: "LiJob", required: true, index: true },
    messageId: { type: String, required: true },
    eventType: { type: String, enum: ["assessment", "interview", "action", "offer", "confirmation", "rejected"], required: true, index: true },
    company: { type: String, default: "" },
    jobTitle: { type: String, default: "" },
    subject: { type: String, default: "" },
    snippet: { type: String, default: "" },
    from: { type: String, default: "" },
    receivedAt: { type: Date, required: true, index: true },
    resolvedAt: { type: Date, default: null }
}, { timestamps: true, minimize: false });

liEmailEventSchema.index({ owner: 1, messageId: 1 }, { unique: true });
liEmailEventSchema.index({ owner: 1, resolvedAt: 1, receivedAt: -1 });

module.exports = mongoose.models.LiEmailEvent || mongoose.model("LiEmailEvent", liEmailEventSchema);

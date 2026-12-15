const mongoose = require("mongoose");

// The answer bank the LinkedIn model learns: every question a form asked, and its answer once known.
const liQuestionSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    text: { type: String, required: true },               // the question as the form shows it
    norm: { type: String, required: true },               // lower-cased, punctuation removed (what matching uses)
    kind: { type: String, enum: ["text", "number", "choice", "select", "check", "multi"], default: "text" },
    options: { type: [String], default: [] },
    answer: { type: String, default: null },
    source: { type: String, enum: ["seed", "profile", "telegram", "web", "llm", "learned"], default: "telegram" },
    suggestion: { type: String, default: "" },       // the local model's guess, offered as a one-tap answer in Telegram (never sent by itself)
    confidence: { type: Number, default: 0 },             // 1 = you said so; the model's own answers start lower and rise as they go out
    status: { type: String, enum: ["pending", "answered", "ignored"], default: "pending", index: true },
    ignoredReason: { type: String, default: "" },
    aiProvider: { type: String, default: "" },
    autoResolvingAt: { type: Date, default: null },
    autoRetryAt: { type: Date, default: null, index: true },
    autoResolveAttempts: { type: Number, default: 0 },
    fact: { type: String, default: null },                // the profile fact this answers (an answer also fills the fact)
    jobs: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    tgMessageId: { type: Number, default: null, index: true },
    askedAt: Date,
    answeredAt: Date,
    uses: { type: Number, default: 0 },
    sentUses: { type: Number, default: 0 },               // in applications that were really sent
    lastUsedAt: Date
}, { timestamps: true });
liQuestionSchema.index({ owner: 1, norm: 1, kind: 1 }, { unique: true });
liQuestionSchema.index({ owner: 1, status: 1, source: 1 });
liQuestionSchema.index({ owner: 1, status: 1, autoRetryAt: 1 });

module.exports = mongoose.models.LiQuestion || mongoose.model("LiQuestion", liQuestionSchema);

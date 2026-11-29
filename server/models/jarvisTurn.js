const mongoose = require("mongoose");

// One model answer of Jarvis: the conversation it saw, whether the tools were offered, and what it answered (text and/or tool
// calls). Groq's answers are the lessons for the in-house model: every night ml/jarvis/buildData.js turns them into training
// examples and the VM fine-tunes stashr-jarvis on them (ml/qwen/nightly.sh). Kept 120 days.
const jarvisTurnSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    messages: { type: mongoose.Schema.Types.Mixed, default: [] },
    withTools: { type: Boolean, default: false },
    content: { type: String, default: "" },
    toolCalls: { type: mongoose.Schema.Types.Mixed, default: [] },         // [{ name, args }]
    provider: { type: String, default: "" },                                // groq or local
    model: { type: String, default: "" },                                   // which model answered (several Groq models take turns)
    brain: { type: String, default: "auto" },
    ms: { type: Number, default: 0 },
    at: { type: Date, default: Date.now }
});
jarvisTurnSchema.index({ at: 1 }, { expireAfterSeconds: 120 * 24 * 3600 });
jarvisTurnSchema.index({ provider: 1, at: -1 });

module.exports = mongoose.models.JarvisTurn || mongoose.model("JarvisTurn", jarvisTurnSchema);

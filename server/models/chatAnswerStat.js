const mongoose = require("mongoose");

const chatAnswerStatSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true, default: "global" },
    modelAnswers: { type: Number, default: 0 },
    groqAnswers: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now }
}, { versionKey: false });

module.exports = mongoose.models.CHAT_ANSWER_STAT || mongoose.model("CHAT_ANSWER_STAT", chatAnswerStatSchema);

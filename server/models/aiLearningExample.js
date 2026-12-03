const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  scope: { type: String, enum: ["stashr", "dealradar", "general"], required: true, index: true },
  prompt: { type: String, required: true, maxlength: 4000 },
  target: { type: String, required: true, maxlength: 6000 },
  source: { type: String, enum: ["manual", "groq-teacher", "user-correction"], default: "manual" },
  provider: { type: String, default: "" },
  model: { type: String, default: "" },
  consent: { type: Boolean, required: true, default: false },
  sanitized: { type: Boolean, required: true, default: false },
  status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending", index: true },
  submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  submittedByEmail: { type: String, default: "" },
  reviewedBy: { type: String, default: "" },
  reviewedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true }
}, { versionKey: false, collection: "ai_learning_examples" });

schema.index({ scope: 1, status: 1, createdAt: -1 });
module.exports = mongoose.models.AiLearningExample || mongoose.model("AiLearningExample", schema);

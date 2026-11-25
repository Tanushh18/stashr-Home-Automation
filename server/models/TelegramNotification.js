const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  category: { type: String, required: true, index: true },
  title: { type: String, default: "", maxlength: 120 },
  body: { type: String, required: true, maxlength: 4000 },
  dedupeKey: { type: String, default: undefined, maxlength: 160 },
  status: { type: String, enum: ["pending","sent","failed","held"], default: "pending", index: true },       // held: a quiet Home thing waiting for the next note (utils/homeFeed.js)
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now, index: true },
  lastError: { type: String, default: "", maxlength: 120 },
  sentAt: { type: Date, default: null },
  // An alert that can be resolved later (a server incident): which thing it is about ("incident:<group>:<service>:<type>"), the Telegram message to edit, and when it was closed.
  ref: { type: String, default: undefined, maxlength: 240 },
  messageId: { type: Number, default: undefined },
  resolvedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, expires: 365 * 24 * 3600 }
}, { versionKey: false, collection: "telegram_notifications" });
schema.index({ owner: 1, dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } } });
schema.index({ owner: 1, status: 1, nextAttemptAt: 1, createdAt: 1 });
schema.index({ owner: 1, ref: 1, resolvedAt: 1 }, { partialFilterExpression: { ref: { $type: "string" } } });
module.exports = mongoose.models.TelegramNotification || mongoose.model("TelegramNotification", schema);

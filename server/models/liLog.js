const mongoose = require("mongoose");

// The LinkedIn auto-apply's detailed run log: every step the tablet took (pages read, answers set, retries, errors with what was on
// screen) and the server's side (answers given per page, what was missing, the result). Kept 60 days, read back with
// GET /linkedin/logs (one job) and /linkedin/logs/summary (results and failures of the last days) to improve the runner.
const liLogSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    job: { type: mongoose.Schema.Types.ObjectId, index: true },
    src: { type: String, enum: ["tablet", "server"], default: "tablet" },
    level: { type: String, enum: ["info", "warn", "error"], default: "info" },
    step: { type: String, default: "" },
    msg: { type: String, default: "" },
    data: { type: mongoose.Schema.Types.Mixed, default: null },
    at: { type: Date, default: Date.now, index: true }
});
liLogSchema.index({ at: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });

module.exports = mongoose.models.LiLog || mongoose.model("LiLog", liLogSchema);

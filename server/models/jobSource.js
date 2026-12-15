const mongoose = require("mongoose");

/*
 * A job feed Stashr Jobs Autopilot reads (utils/jobs/sources.js): a company's public Greenhouse / Lever / Ashby / SmartRecruiters
 * board or Workday career site. `health` is kept by every run so a broken integration shows up on its own (source health monitor):
 *   ok        the last run worked
 *   degraded  the last run failed, earlier ones worked (or it worked but found nothing for 3 runs)
 *   failing   3+ runs in a row failed
 */
const jobSourceSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    type: { type: String, enum: ["greenhouse", "lever", "ashby", "smartrecruiters", "workday", "amazon", "remoteok", "jobicy", "arbeitnow", "remotive", "workable", "recruitee"], required: true },
    board: { type: String, default: "" },               // board token / company slug / company id
    url: { type: String, default: "" },                 // Workday: the career site URL
    company: { type: String, default: "" },
    searchText: { type: String, default: "" },          // Workday / SmartRecruiters: the search sent to the board
    enabled: { type: Boolean, default: true },
    everyMin: { type: Number, default: 360, min: 30, max: 10080 },
    lastRunAt: { type: Date, default: null },
    lastOkAt: { type: Date, default: null },
    lastError: { type: String, default: "" },
    lastErrorCode: { type: String, default: "" },
    consecutiveFailures: { type: Number, default: 0 },
    emptyRuns: { type: Number, default: 0 },
    lastFound: { type: Number, default: 0 },
    lastNew: { type: Number, default: 0 },
    lastMs: { type: Number, default: 0 },
    health: { type: String, enum: ["unknown", "ok", "degraded", "failing"], default: "unknown", index: true },
    history: { type: [{ at: Date, ok: Boolean, found: Number, added: Number, ms: Number, error: String, _id: false }], default: [] }
}, { timestamps: true });
jobSourceSchema.index({ owner: 1, type: 1, board: 1, url: 1 }, { unique: true });

module.exports = mongoose.models.JobSource || mongoose.model("JobSource", jobSourceSchema);

const mongoose = require("mongoose");

// How often each learned model was actually USED in a decision, one row per account per day (utils/modelUse.js).
// counts: { place_arrive, place_leave, auto_fired, auto_agree, auto_disagree, plan_resting, plan_stretch, plan_added_sec, dest_confirmed, dest_blocked, eta_estimate, habit_late }
// Only counters: no places, no people, no coordinates. Gone after 120 days.
const modelUseSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    day: { type: String, required: true },                              // YYYY-MM-DD (UTC)
    counts: { type: mongoose.Schema.Types.Mixed, default: {} },
    expireAt: { type: Date, required: true }
}, { collection: "model_use", minimize: false });
modelUseSchema.index({ owner: 1, day: 1 }, { unique: true });
modelUseSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.ModelUse || mongoose.model("ModelUse", modelUseSchema);

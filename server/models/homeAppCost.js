const mongoose = require("mongoose");

// What the Stashr Location app itself cost one phone on one day (counters it keeps and a battery estimate), so the website can show it and the
// owner can measure whether an update saved battery. One row per phone per day; deleted by the database after 90 days.
const homeAppCostSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    phone: { type: mongoose.Schema.Types.ObjectId, required: true },
    day: { type: String, required: true },            // YYYY-MM-DD (the phone's own day)
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    expireAt: { type: Date, required: true }
});
homeAppCostSchema.index({ phone: 1, day: 1 }, { unique: true });
homeAppCostSchema.index({ owner: 1, day: -1 });
homeAppCostSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.HomeAppCost || mongoose.model("HomeAppCost", homeAppCostSchema);

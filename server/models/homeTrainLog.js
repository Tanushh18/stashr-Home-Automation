const mongoose = require("mongoose");

// Everything the location brain saw and decided, kept so a model can be trained later on this family's own data (utils/homeTrainLog.js).
// One row per fix (what the phone sent, what Stashr decided, and the home Wi-Fi's own opinion as a free "truth" label), and one per decision
// (arrived, left, "arriving in N minutes") with the evidence behind it. Deleted by the database after 365 days.
const homeTrainLogSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    phone: { type: mongoose.Schema.Types.ObjectId },
    at: { type: Date, required: true },
    kind: { type: String, required: true },          // fix | same | glitch | arrived | left | eta_notice | arrival_check | trip
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    expireAt: { type: Date, required: true }
});
homeTrainLogSchema.index({ owner: 1, at: -1 });
homeTrainLogSchema.index({ owner: 1, kind: 1, at: -1 });
homeTrainLogSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.HomeTrainLog || mongoose.model("HomeTrainLog", homeTrainLogSchema);

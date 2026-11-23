const mongoose = require("mongoose");

// Which devices were on the home Wi-Fi at a moment, from the tablet's scan: the history behind "who is home" and "what is on the network",
// kept so a model can be trained on it later (utils/trainingExport.js). Device ids are hashed with a key of this household; no name or address is kept.
// Thinned in utils/lanSnap.js (only when the set changed, or every 30 minutes). Deleted by the database after 120 days.
const lanSnapshotSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    hub: { type: mongoose.Schema.Types.ObjectId, required: true },
    at: { type: Date, required: true },
    up: { type: [String], default: [] },          // hashed ids of the devices that answered
    n: { type: Number, default: 0 },              // how many devices the tablet knows in all
    expireAt: { type: Date, required: true }
});
lanSnapshotSchema.index({ owner: 1, at: 1 });
lanSnapshotSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.LanSnapshot || mongoose.model("LanSnapshot", lanSnapshotSchema);

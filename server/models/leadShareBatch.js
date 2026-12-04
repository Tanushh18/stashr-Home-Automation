const mongoose = require("mongoose");

// Several leads sent together on WhatsApp to one person, now or at a set time, one lead every `gapMin` minutes.
const schema = new mongoose.Schema({
    leadIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    done: { type: [mongoose.Schema.Types.ObjectId], default: [] },      // sent already
    failed: { type: [{ lead: mongoose.Schema.Types.ObjectId, error: String, _id: false }], default: [] },
    phone: { type: String, required: true },
    name: { type: String, default: "" },
    note: { type: String, default: "" },
    byName: { type: String, default: "" },
    runAt: { type: Date, required: true, index: true },
    gapMin: { type: Number, default: 1 },
    lastSentAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: "" },
    status: { type: String, enum: ["scheduled", "running", "done", "cancelled"], default: "scheduled", index: true }
}, { timestamps: true, collection: "leadsharebatches" });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
module.exports = mongoose.models.LeadShareBatch || mongoose.model("LeadShareBatch", schema);

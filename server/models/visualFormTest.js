const mongoose = require("mongoose");

const eventSchema = new mongoose.Schema({
    at: { type: Date, default: Date.now },
    step: { type: Number, default: 0 },
    status: { type: String, default: "info", maxlength: 30 },
    note: { type: String, default: "", maxlength: 300 }
}, { _id: false });

const schema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    device: { type: mongoose.Schema.Types.ObjectId, ref: "HomeDevice", required: true, index: true },
    mode: { type: String, enum: ["demo"], default: "demo" },
    status: { type: String, enum: ["queued", "opening", "observing", "acting", "completed", "failed", "cancelled"], default: "queued", index: true },
    step: { type: Number, default: 0 },
    provider: { type: String, default: "" },
    model: { type: String, default: "" },
    message: { type: String, default: "" },
    lastScreenSummary: { type: String, default: "", maxlength: 600 },
    events: { type: [eventSchema], default: [] },
    completedAt: { type: Date, default: null }
}, { timestamps: true, minimize: false });

module.exports = mongoose.models.VisualFormTest || mongoose.model("VisualFormTest", schema);

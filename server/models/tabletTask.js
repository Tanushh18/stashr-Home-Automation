const mongoose = require("mongoose");

const eventSchema = new mongoose.Schema({
    status: { type: String, default: "queued" },
    note: { type: String, default: "" },
    at: { type: Date, default: Date.now }
}, { _id: false });

const tabletTaskSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    device: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    deviceName: { type: String, default: "" },
    commandId: { type: String, required: true },
    type: { type: String, required: true, index: true },
    args: { type: mongoose.Schema.Types.Mixed, default: {} },
    priority: { type: Number, min: 0, max: 2, index: true },
    source: { type: String, default: "automation" },
    status: { type: String, enum: ["queued", "sent", "done", "failed"], default: "queued", index: true },
    result: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now, index: true },
    sentAt: Date,
    doneAt: Date,
    events: { type: [eventSchema], default: [] }
}, { timestamps: true, minimize: false });

tabletTaskSchema.index({ device: 1, commandId: 1 }, { unique: true });
tabletTaskSchema.index({ owner: 1, createdAt: -1 });
tabletTaskSchema.index({ owner: 1, status: 1, createdAt: -1 });
tabletTaskSchema.index({ owner: 1, status: 1, priority: 1, createdAt: 1 });
tabletTaskSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });

module.exports = mongoose.models.TabletTask || mongoose.model("TabletTask", tabletTaskSchema);

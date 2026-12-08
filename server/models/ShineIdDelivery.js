const mongoose = require("mongoose");

const itemSchema = new mongoose.Schema({
    key: { type: String, required: true },
    driveFileId: { type: String, required: true },
    fileName: { type: String, required: true },
    mimeType: { type: String, default: "application/octet-stream" },
    size: { type: Number, default: null },
    contactId: { type: mongoose.Schema.Types.ObjectId, required: true },
    contactName: { type: String, default: "" },
    phone: { type: String, required: true },
    status: { type: String, enum: ["pending", "queued", "sent", "failed"], default: "pending" },
    sendId: { type: String, default: "" },
    result: { type: String, default: "" },
    queuedAt: Date,
    doneAt: Date
}, { _id: false });

const shineIdDeliverySchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    items: { type: [itemSchema], default: [] },
    status: { type: String, enum: ["queued", "sending", "completed", "completed_with_errors", "failed"], default: "queued", index: true },
    currentSendId: { type: String, default: "" },
    processing: { type: Boolean, default: false },
    startedAt: Date,
    completedAt: Date
}, { timestamps: true });

shineIdDeliverySchema.index({ owner: 1, status: 1, createdAt: 1 });

module.exports = mongoose.models.ShineIdDelivery || mongoose.model("ShineIdDelivery", shineIdDeliverySchema);

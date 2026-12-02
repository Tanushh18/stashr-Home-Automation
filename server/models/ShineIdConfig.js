const mongoose = require("mongoose");

const schema = new mongoose.Schema({
    key: { type: String, default: "shineone-ids", unique: true, index: true },
    folderId: { type: String, required: true },
    resourceKey: { type: String, default: "" },
    folderUrl: { type: String, required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }
}, { timestamps: true, collection: "shineidconfigs" });

module.exports = mongoose.models.ShineIdConfig || mongoose.model("ShineIdConfig", schema, "shineidconfigs");

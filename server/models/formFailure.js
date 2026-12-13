const mongoose = require("mongoose");
// Every form question that could not be filled, counted: what to fix next is read from here.
const schema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    where: { type: String, default: "" },                       // linkedin | company
    label: { type: String, required: true },
    reason: { type: String, default: "" },
    count: { type: Number, default: 0 },
    at: { type: Date, default: Date.now }
}, { collection: "formfailures", versionKey: false });
schema.index({ owner: 1, where: 1, label: 1 }, { unique: true });
module.exports = mongoose.models.FormFailure || mongoose.model("FormFailure", schema);

const mongoose = require("mongoose");
// Every job-apply log line and server failure, kept a year, so errors can be counted and looked at later.
const schema = new mongoose.Schema({
    level: { type: String, enum: ["info", "warn", "error"], default: "info" }, area: { type: String, default: "" },
    msg: { type: String, default: "" }, at: { type: Date, default: Date.now }
}, { collection: "eventlogs", versionKey: false });
schema.index({ at: 1 }, { expireAfterSeconds: 365 * 24 * 3600 });
schema.index({ level: 1, at: -1 });
module.exports = mongoose.models.EventLog || mongoose.model("EventLog", schema);

const mongoose = require("mongoose");
// Every role you have applied to, kept for good: the same company + role is never applied to twice, even after old jobs are cleared.
const schema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    key: { type: String, required: true },                       // company|role, normalised
    company: { type: String, default: "" }, title: { type: String, default: "" }, location: { type: String, default: "" },
    via: { type: String, enum: ["linkedin", "naukri", "company", "you", "refused"], default: "company" },
    url: { type: String, default: "" }, ref: { type: String, default: "" },   // the application or job it came from
    confirmed: { type: Boolean, default: true },                 // false: Submit was pressed, the site did not confirm
    at: { type: Date, default: Date.now }
}, { collection: "jobsdone", versionKey: false });
schema.index({ owner: 1, key: 1 }, { unique: true });
schema.index({ owner: 1, via: 1, at: -1 });
module.exports = mongoose.models.JobDone || mongoose.model("JobDone", schema);

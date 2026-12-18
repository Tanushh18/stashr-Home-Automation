const mongoose = require("mongoose");

/** One row per owner per India-time hour: how many applications each system sent in that hour (written every minute, so the last write of an hour is its total). */
const schema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, index: true, required: true },
    hour: { type: Date, required: true },                 // the start of the hour
    day: { type: String, default: "" },                   // India date, YYYY-MM-DD
    at: { type: String, default: "" },                    // "HH:00" India time
    naukriApplied: { type: Number, default: 0 },          // applied inside Naukri
    naukriSite: { type: Number, default: 0 },             // company-site links Naukri sent to the company queue
    naukriSkipped: { type: Number, default: 0 },
    easy: { type: Number, default: 0 },                   // LinkedIn Easy Apply
    company: { type: Number, default: 0 },                // company forms submitted
    total: { type: Number, default: 0 },                  // naukriApplied + easy + company
}, { timestamps: true });
schema.index({ owner: 1, hour: 1 }, { unique: true });

module.exports = mongoose.models.JobHourly || mongoose.model("JobHourly", schema);

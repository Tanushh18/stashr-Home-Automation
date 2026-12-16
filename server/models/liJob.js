const mongoose = require("mongoose");

// One LinkedIn job the tablet found, and everything that happened to it (the website shows `events` as its timeline).
const liJobSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    platform: { type: String, enum: ["linkedin", "naukri"], default: "linkedin", index: true },
    source: { type: String, enum: ["", "server", "laptop", "tablet"], default: "", index: true },   // who put the job in line: the server, the laptop (LinkedIn public search) or the tablet
    expMin: { type: Number, default: null },              // Naukri's "0-2 Yrs": the least experience the job asks for
    key: { type: String, required: true },                // title + company, lower-cased: the same posting found twice is one job
    title: { type: String, default: "" },
    company: { type: String, default: "" },
    location: { type: String, default: "" },
    posted: { type: String, default: "" },
    about: { type: String, default: "" },                 // the job's own description, shown with its questions
    postedAt: { type: Date, default: null, index: true },
    search: { type: String, default: "" },                // the keywords that found it (used again to open it)
    searchLocation: { type: String, default: "" },
    easyApply: { type: Boolean, default: true },
    applyUrl: { type: String, default: "" },              // the company's own apply page, for jobs that leave LinkedIn / Naukri
    posting: { type: mongoose.Schema.Types.ObjectId, default: null },   // the Jobs Autopilot posting made from that page (utils/jobs/tablet.js)
    jobUrl: { type: String, default: "" },                // the job's own page on LinkedIn (linkedin.com/jobs/view/<id>), when the tablet read it: opens it directly
    score: { type: Number, default: 0 },
    scoreWhy: { type: String, default: "" },
    status: { type: String, enum: ["found", "skipped", "queued", "applying", "acked", "needs_answer", "applied", "ready", "external", "failed"], default: "found", index: true },
    result: { type: String, default: "" },
    attempts: { type: Number, default: 0 },
    commandId: { type: String, default: "", index: true },
    waitingFor: { type: [mongoose.Schema.Types.ObjectId], default: [] },   // questions it needs answered before it is opened again
    answers: { type: [{ q: String, a: String, source: String, _id: false }], default: [] },
    events: { type: [{ at: Date, step: String, note: String, _id: false }], default: [] },
    lastSeenAt: { type: Date, default: null },           // when a search last found it
    day: { type: String, default: "", index: true },      // local date it was applied (or the dry run finished)
    appliedAt: Date
}, { timestamps: true });
liJobSchema.index({ owner: 1, key: 1 }, { unique: true });
liJobSchema.index({ owner: 1, platform: 1, status: 1 });
liJobSchema.index({ owner: 1, day: 1, platform: 1, status: 1 });

module.exports = require("../utils/tenant").model("LiJob", liJobSchema);

const mongoose = require("mongoose");

/*
 * One job opening Stashr Jobs Autopilot discovered (utils/jobs/discovery.js), from a public ATS feed or added by hand.
 * Missing information stays missing: salary, posting date and experience are null when the source does not say.
 * `fingerprint` (company + title + location, normalised) groups the same opening found on several sources; `dupOf` points at the
 * first copy, and only that one is matched and offered.
 */
const jobPostingSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    source: { type: String, enum: ["greenhouse", "lever", "ashby", "smartrecruiters", "workday", "amazon", "remoteok", "jobicy", "arbeitnow", "remotive", "workable", "recruitee", "manual", "linkedin"], required: true },
    sourceScore: { type: Number, default: null },              // a LinkedIn job sent to its company site: LinkedIn's own match (0-1, utils/jobs/tablet.js)
    sourceJobId: { type: String, required: true },
    board: { type: String, default: "" },
    sourceRef: { type: mongoose.Schema.Types.ObjectId, default: null },        // the JobSource that found it
    ats: { type: String, default: "custom" },                                  // who serves the apply page (utils/jobs/sources.atsOfUrl)
    company: { type: String, default: "" },
    title: { type: String, default: "" },
    location: { type: String, default: "" },
    country: { type: String, default: "" },
    workplace: { type: String, enum: ["remote", "hybrid", "onsite", "unknown"], default: "unknown" },
    employmentType: { type: String, default: "" },
    experienceLevel: { type: String, default: "" },
    description: { type: String, default: "", maxlength: 60000 },
    salary: { type: { min: Number, max: Number, currency: String, period: String, text: String, _id: false }, default: null },
    postedAt: { type: Date, default: null, index: true },
    postedAtKind: { type: String, default: "" },                               // what the feed's date means (published, created, updated, relative)
    url: { type: String, default: "" },                                        // the original job page, always kept
    applyUrl: { type: String, default: "" },
    leftAlone: { type: Boolean, default: false },     // CAPTCHA / sign-in site: listed for you to apply by hand
    discoveredAt: { type: Date, default: Date.now, index: true },
    lastSeenAt: { type: Date, default: Date.now },
    closedAt: { type: Date, default: null },                                   // no longer in its feed
    fingerprint: { type: String, required: true, index: true },
    dupOf: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    requirements: { type: mongoose.Schema.Types.Mixed, default: null },       // utils/jobs/jdParse.parseJobDescription
    match: { type: mongoose.Schema.Types.Mixed, default: null },              // utils/jobs/match.matchJob + { profileHash, at }
    matchScore: { type: Number, default: null, index: true },
    status: { type: String, enum: ["discovered", "shortlisted", "dismissed", "applying", "applied"], default: "discovered", index: true }
}, { timestamps: true });

jobPostingSchema.index({ owner: 1, source: 1, sourceJobId: 1 }, { unique: true });
jobPostingSchema.index({ owner: 1, fingerprint: 1 });
jobPostingSchema.index({ owner: 1, dupOf: 1, closedAt: 1, matchScore: -1 });
jobPostingSchema.index({ owner: 1, discoveredAt: -1 });
jobPostingSchema.index({ title: "text", company: "text", location: "text" });

module.exports = mongoose.models.JobPosting || mongoose.model("JobPosting", jobPostingSchema);

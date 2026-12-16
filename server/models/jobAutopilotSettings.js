const mongoose = require("mongoose");
const LiSettings = require("./liSettings");

/*
 * Stashr Jobs Autopilot settings, one per account. The candidate's facts (the answers forms ask for) are NOT here: they stay in
 * LiSettings.profile, the one profile the LinkedIn, Naukri and company-site appliers all share (utils/linkedin.js profileOf).
 *
 * mode
 *   assisted   the laptop worker fills the form, uploads the resume and STOPS on the review page until you approve it
 *   auto       it may submit by itself, but only when every rule in utils/jobs/applications.autoSubmitBlockers passes;
 *              otherwise it falls back to assisted for that application
 */
const jobAutopilotSettingsSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    mode: { type: String, enum: ["assisted", "auto"], default: "assisted" },
    autoSubmitEnabled: { type: Boolean, default: false },        // the explicit switch auto mode needs (mode alone is not enough)
    assistUntil: { type: Date, default: null },   // you are at the Jobs page to type codes until then
    autoAcceptPrivacyConsent: { type: Boolean, default: false },  // may an application's privacy / data-processing box be ticked without review
    dailyLimit: { type: Number, default: 10, min: 0, max: 60 },
    applyPausedUntil: { type: Date, default: null },              // no company form is sent to the tablet before this; the line still fills
    companyOn: { type: Boolean, default: true },                  // your switch on the Jobs page: company career-site forms at all
    companyDailyLimit: { type: Number, default: 100, min: 1, max: 100 },   // company applications sent in one day, at most
    minScore: { type: Number, default: 55, min: 0, max: 100 },    // a job below this is not queued automatically
    countsSince: { type: Date, default: null },   // "Reset counts" on the Jobs page: errors and failed forms are counted from here
    lastDispatch: { at: Date, sent: String, idle: String },   // the last decision of the tablet dispatcher (shown on the dashboard: why the tablet is idle)
    resumeSource: { type: mongoose.Schema.Types.Mixed, default: null },   // your structured resume data: a tailored PDF is written from it for every job (utils/jobs/resumeBuilder.js)
    autoQueue: { type: Boolean, default: true },                  // queue matching jobs without a click (filled, then waiting for your approval in assisted mode)
    sourcesVersion: { type: Number, default: 0 },                 // which default company feeds this account already has
    companyFrom: { type: String, default: "00:00" },              // India time; company forms are sent only inside these hours
    companyTo: { type: String, default: "23:59" },
    ratioCompany: { type: Number, default: 1, min: 1, max: 20 },  // for every N company applications …
    ratioEasy: { type: Number, default: 1, min: 1, max: 20 },     // … M LinkedIn Easy Apply ones
    applyOn: { type: String, enum: ["tablet", "laptop"], default: "tablet" },   // who fills company-site forms: the Hub tablet, or the laptop worker
    importLinkedIn: { type: Boolean, default: true },             // LinkedIn jobs that apply on the company site join this pipeline
    // Sites that asked for a CAPTCHA / bot check / sign-in / emailed code are left alone from then on (utils/jobs/siteGate.js)
    leaveBlockedSites: { type: Boolean, default: true },
    blockedSites: { type: [{ _id: false, key: { type: String, required: true }, category: { type: String, default: "" }, at: { type: Date, default: Date.now } }], default: [] },
    discovery: {
        enabled: { type: Boolean, default: true },
        everyMin: { type: Number, default: 360, min: 30, max: 10080 },
        lastRunAt: { type: Date, default: null },
        maxAgeDays: { type: Number, default: 30, min: 1, max: 365 }   // postings older than this are not kept
    },
    preferences: {
        targetRoles: { type: [String], default: () => LiSettings.DEFAULT_SEARCHES.map((s) => s.keywords) },
        avoidTitleWords: { type: [String], default: () => ["senior", "sr.", "lead", "principal", "staff", "manager", "director", "architect", "head of", "vp"] },
        countries: { type: [String], default: () => ["india"] },
        locations: { type: [String], default: [] },               // cities ("" = anywhere in the countries)
        workplaces: { type: [String], default: () => ["remote", "hybrid", "onsite"] },
        employmentTypes: { type: [String], default: [] },
        excludedCompanies: { type: [String], default: [] },
        salaryMinAnnual: { type: Number, default: null },
        internshipCredit: { type: Number, default: 0.5, min: 0, max: 1 }
    },
    probed: { type: [String], default: [] },                      // company names already looked up on the job boards (utils/jobs/companyBot.js)
    weights: { type: mongoose.Schema.Types.Mixed, default: () => ({ mandatorySkills: 40, preferredSkills: 10, experience: 20, education: 10, title: 15, location: 5 }) },
    resumeCategories: { type: mongoose.Schema.Types.Mixed, default: () => ({ "ai-ml": ["ai", "ml", "machine learning", "genai", "llm", "nlp", "data scientist"], backend: ["backend", "node", "python developer", "software engineer", "api"], data: ["data analyst", "bi", "analytics"] }) },
    worker: {
        lastSeenAt: { type: Date, default: null },
        name: { type: String, default: "" },
        version: { type: String, default: "" },
        state: { type: String, default: "" }
    }
}, { timestamps: true, minimize: false });

module.exports = mongoose.models.JobAutopilotSettings || mongoose.model("JobAutopilotSettings", jobAutopilotSettingsSchema);

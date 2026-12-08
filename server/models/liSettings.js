const mongoose = require("mongoose");

// LinkedIn auto-apply settings, one per account. The tablet does the work; Stashr decides what and when (utils/linkedin.js).
const searchSchema = new mongoose.Schema({
    keywords: { type: String, default: "" },
    location: { type: String, default: "" },
    on: { type: Boolean, default: true }
}, { _id: false });

/** The searches a new account starts with (also merged once into accounts saved before they were added). */
const DEFAULT_SEARCHES = [
    { keywords: "machine learning engineer", location: "Gurugram" },
    { keywords: "AI engineer", location: "Gurugram" },
    { keywords: "data analyst", location: "Gurugram" },
    { keywords: "data scientist", location: "Gurugram" },
    { keywords: "backend developer", location: "Gurugram" },
    { keywords: "machine learning engineer", location: "India" },
    { keywords: "data analyst", location: "India" },
    // From the resume: generative AI / LLM work, Python, MongoDB and Node back-end, BI and MLOps
    { keywords: "AI engineer", location: "India" },
    { keywords: "data scientist", location: "India" },
    { keywords: "backend developer", location: "India" },
    { keywords: "generative AI engineer", location: "India" },
    { keywords: "NLP engineer", location: "Gurugram" },
    { keywords: "python developer", location: "Gurugram" },
    { keywords: "business intelligence analyst", location: "Gurugram" },
    { keywords: "MLOps engineer", location: "India" }
];

const liSettingsSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    enabled: { type: Boolean, default: false },
    submit: { type: Boolean, default: false },            // false: fill every page but stop before "Submit application" (a dry run)
    dailyLimit: { type: Number, default: 15 },
    gapMin: { type: Number, default: 2 },                 // minutes between two applications (random in [gapMin, gapMax])
    gapMax: { type: Number, default: 6 },
    from: { type: String, default: "09:30" },             // India time window when applying is allowed
    to: { type: String, default: "21:30" },
    timezone: { type: String, default: "Asia/Kolkata" },
    learnAt: { type: String, default: "02:30" },          // the nightly learning run
    minScore: { type: Number, default: 0.35 },            // how well a job's title must match the resume to be applied to
    searches: { type: [searchSchema], default: () => DEFAULT_SEARCHES.map((x) => ({ ...x })) },
    searchesMerged: { type: Boolean, default: false },\n    searchesVersion: { type: Number, default: 0 },   // true once the defaults above were merged into this account's searches
    searchStats: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },   // per search: { zero: runs in a row with nothing new in line, at }
    avoid: { type: [String], default: () => ["senior", "sr.", "lead", "principal", "manager", "director", "architect", "head of", "staff", "vp", "mid-senior", "mid level", "mid-level", "team lead", "tech lead"] },
    profile: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },   // facts that answer questions (liSeed.DEFAULT_PROFILE merged with yours)
    nextAt: { type: Date, default: null },                // no new application before this (the random gap)
    lastSearchAt: { type: Date, default: null },
    searchIndex: { type: Number, default: 0 },            // which search runs next
    titleWeights: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },   // learned nightly from what was applied to / skipped by you
    learnedAvoid: { type: [String], default: [] },
    lastLearnDay: { type: String, default: "" },
    lastLearn: { type: mongoose.Schema.Types.Mixed, default: null },
    lastStatus: { type: String, default: "" },          // what the dispatcher is doing or waiting for ("tablet busy", "applying", ...)
    lastStatusAt: Date
}, { timestamps: true });

const LiSettings = mongoose.models.LiSettings || mongoose.model("LiSettings", liSettingsSchema);
LiSettings.DEFAULT_SEARCHES = DEFAULT_SEARCHES;
module.exports = LiSettings;

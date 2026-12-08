const mongoose = require("mongoose");

// LinkedIn auto-apply settings, one per account. The tablet does the work; Stashr decides what and when (utils/linkedin.js).
const searchSchema = new mongoose.Schema({
    keywords: { type: String, default: "" },
    location: { type: String, default: "" },
    on: { type: Boolean, default: true }
}, { _id: false });

/** The searches a new account starts with (also merged once into accounts saved before they were added). */
const DEFAULT_SEARCHES = [
    // Priority 1: AI / ML / GenAI role families and associate/junior variants.
    { keywords: '"AI Engineer" OR "Associate AI Engineer" OR "Junior AI Engineer" OR "AI/ML Engineer"', location: "Gurugram" },
    { keywords: '"Machine Learning Engineer" OR "ML Engineer" OR "Associate ML Engineer" OR "Junior ML Engineer"', location: "Gurugram" },
    { keywords: '"Generative AI Engineer" OR "GenAI Engineer" OR "LLM Engineer" OR "NLP Engineer"', location: "Gurugram" },
    { keywords: '"AI Engineer" OR "Associate AI Engineer" OR "Junior AI Engineer" OR "AI/ML Engineer"', location: "Delhi NCR" },
    { keywords: '"Machine Learning Engineer" OR "ML Engineer" OR "Associate ML Engineer" OR "Junior ML Engineer"', location: "Delhi NCR" },
    { keywords: '"Generative AI Engineer" OR "GenAI Engineer" OR "LLM Engineer" OR "NLP Engineer"', location: "Delhi NCR" },
    { keywords: '"AI Engineer" OR "Associate AI Engineer" OR "Junior AI Engineer" OR "AI/ML Engineer"', location: "India" },
    { keywords: '"Machine Learning Engineer" OR "ML Engineer" OR "Associate ML Engineer" OR "Junior ML Engineer"', location: "India" },
    { keywords: '"Generative AI Engineer" OR "GenAI Engineer" OR "LLM Engineer" OR "NLP Engineer"', location: "India" },
    // Priority 2: Python, backend and entry-level software engineering.
    { keywords: '"Python Developer" OR "Associate Python Developer" OR "Junior Python Developer"', location: "Gurugram" },
    { keywords: '"Backend Developer" OR "Node.js Developer" OR "Associate Software Engineer" OR "Junior Backend Developer"', location: "Gurugram" },
    { keywords: '"Software Engineer" OR "Graduate Engineer Trainee" OR "Software Engineer Trainee" OR "Technology Analyst"', location: "Gurugram" },
    { keywords: '"Python Developer" OR "Associate Python Developer" OR "Junior Python Developer"', location: "Delhi NCR" },
    { keywords: '"Backend Developer" OR "Node.js Developer" OR "Associate Software Engineer" OR "Junior Backend Developer"', location: "Delhi NCR" },
    { keywords: '"Software Engineer" OR "Graduate Engineer Trainee" OR "Software Engineer Trainee" OR "Technology Analyst"', location: "Delhi NCR" },
    { keywords: '"Python Developer" OR "Associate Python Developer" OR "Junior Python Developer"', location: "India" },
    { keywords: '"Backend Developer" OR "Node.js Developer" OR "Associate Software Engineer" OR "Junior Backend Developer"', location: "India" },
    { keywords: '"Software Engineer" OR "Graduate Engineer Trainee" OR "Software Engineer Trainee" OR "Technology Analyst"', location: "India" },
    // Priority 3: analytics, data science and cloud operations.
    { keywords: '"Data Analyst" OR "Associate Data Analyst" OR "Junior Data Analyst" OR "BI Analyst"', location: "Gurugram" },
    { keywords: '"Data Scientist" OR "Associate Data Scientist" OR "Junior Data Scientist"', location: "Gurugram" },
    { keywords: '"MLOps Engineer" OR "Cloud Support Associate" OR "Junior Cloud Engineer" OR "Azure Administrator"', location: "Gurugram" },
    { keywords: '"Data Analyst" OR "Associate Data Analyst" OR "Junior Data Analyst" OR "BI Analyst"', location: "Delhi NCR" },
    { keywords: '"Data Scientist" OR "Associate Data Scientist" OR "Junior Data Scientist"', location: "Delhi NCR" },
    { keywords: '"MLOps Engineer" OR "Cloud Support Associate" OR "Junior Cloud Engineer" OR "Azure Administrator"', location: "Delhi NCR" },
    { keywords: '"Data Analyst" OR "Associate Data Analyst" OR "Junior Data Analyst" OR "BI Analyst"', location: "India" },
    { keywords: '"Data Scientist" OR "Associate Data Scientist" OR "Junior Data Scientist"', location: "India" },
    { keywords: '"MLOps Engineer" OR "Cloud Support Associate" OR "Junior Cloud Engineer" OR "Azure Administrator"', location: "India" }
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
    searchesMerged: { type: Boolean, default: false },
    searchesVersion: { type: Number, default: 0 },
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

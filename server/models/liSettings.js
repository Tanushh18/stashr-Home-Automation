const mongoose = require("mongoose");

// LinkedIn auto-apply settings, one per account. The tablet does the work; Stashr decides what and when (utils/linkedin.js).
const searchSchema = new mongoose.Schema({
    keywords: { type: String, default: "" },
    location: { type: String, default: "" },
    on: { type: Boolean, default: true }
}, { _id: false });

/**
 * The searches a new account starts with (also merged once into accounts saved before they were added).
 * ONE job role per search: LinkedIn's app returns nothing for a long `"A" OR "B" OR "C"` query, so the tablet searches the
 * roles one at a time and the dispatcher moves on to the next role as soon as one gives too little (utils/linkedin.js).
 * Most wanted first; the order is the order they are searched in.
 */
const DEFAULT_ROLES = [
    // Priority 1: AI / ML / GenAI role families and associate/junior variants.
    "AI Engineer", "Machine Learning Engineer", "Generative AI Engineer",
    "Associate AI Engineer", "Junior AI Engineer", "AI/ML Engineer",
    "ML Engineer", "Associate ML Engineer", "Junior ML Engineer",
    "GenAI Engineer", "LLM Engineer", "NLP Engineer",
    // Priority 2: Python, backend and entry-level software engineering.
    "Python Developer", "Backend Developer", "Software Engineer",
    "Associate Python Developer", "Junior Python Developer", "Node.js Developer",
    "Associate Software Engineer", "Junior Backend Developer", "Graduate Engineer Trainee",
    "Software Engineer Trainee", "Technology Analyst",
    // Priority 3: analytics, data science and cloud operations.
    "Data Analyst", "Data Scientist", "MLOps Engineer",
    "Associate Data Analyst", "Junior Data Analyst", "BI Analyst",
    "Associate Data Scientist", "Junior Data Scientist",
    "Cloud Support Associate", "Junior Cloud Engineer", "Azure Administrator"
];
const DEFAULT_SEARCHES = DEFAULT_ROLES.map((keywords) => ({ keywords, location: "" }));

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
    testAt: { type: Date, default: null },                // the applicant's "test the LinkedIn flow" run (filled, never sent)
    testRole: { type: String, default: "" }, testCount: { type: Number, default: 1 },
    nextAt: { type: Date, default: null },                // no new application before this (the random gap)
    lastSearchAt: { type: Date, default: null },
    dryUntil: { type: Date, default: null },                // its last searches found nothing good: it rests until then and the other systems get the tablet
    emptyRuns: { type: Number, default: 0 },
    applyPausedUntil: { type: Date, default: null },      // no application is started before this; the queues are still filled
    tabletSearch: { type: Boolean, default: true },       // false: the tablet never searches just to fill the queue (the server does)
    easyBrowse: { type: Boolean, default: false },        // Easy Apply without a queue: the tablet searches a role and applies to each matching opening there and then
    serverSearch: { type: Boolean, default: false },      // true: the server fills the line from LinkedIn's public search (utils/liGuest.js); the tablet only applies
    guestAt: { type: Date, default: null },               // the server's last public search
    guestTurn: { type: Number, default: 0 },              // even: Easy Apply search, odd: all jobs (company sites too)
    guestPausedUntil: { type: Date, default: null },      // LinkedIn refused a request: nothing is asked before this
    guestBackoff: { type: Number, default: 0 },           // minutes of the last pause
    searchIndex: { type: Number, default: 0 },            // which search runs next
    titleWeights: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },   // learned nightly from what was applied to / skipped by you
    learnedAvoid: { type: [String], default: [] },
    lastLearnDay: { type: String, default: "" },
    batchRefill: { type: Boolean, default: true },   // a line of 7 or fewer is refilled by a batch of searches before the next application (false: apply first)
    lineDay: { type: String, default: "" },                    // the local day whose start put aside earlier days' jobs (utils/linkedin.js refreshLine)
    lastLearn: { type: mongoose.Schema.Types.Mixed, default: null },
    lastStatus: { type: String, default: "" },          // what the dispatcher is doing or waiting for ("tablet busy", "applying", ...)
    lastStatusAt: Date
}, { timestamps: true });

const LiSettings = require("../utils/tenant").model("LiSettings", liSettingsSchema);
LiSettings.DEFAULT_SEARCHES = DEFAULT_SEARCHES;
module.exports = LiSettings;

const mongoose = require("mongoose");

// Naukri auto-apply settings (one per account). The answers, the profile, the learning and the tablet rules are LinkedIn's
// (LiSettings / LiQuestion / utils/linkedin.js): only what is Naukri's own lives here.
const searchSchema = new mongoose.Schema({
    keywords: { type: String, default: "" },
    location: { type: String, default: "" },
    on: { type: Boolean, default: true }
}, { _id: false });

const nkSettingsSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    enabled: { type: Boolean, default: false },
    submit: { type: Boolean, default: false },            // false: open each job and read it, never press Apply (Naukri has no review page)
    dailyLimit: { type: Number, default: 15 },
    gapMin: { type: Number, default: 3 },
    gapMax: { type: Number, default: 8 },
    from: { type: String, default: "09:30" },
    to: { type: String, default: "21:30" },
    timezone: { type: String, default: "Asia/Kolkata" },
    minScore: { type: Number, default: 0.35 },
    searches: { type: [searchSchema], default: () => ([
        { keywords: '"AI Engineer" OR "Associate AI Engineer" OR "Junior AI Engineer" OR "AI/ML Engineer"', location: "Gurugram" },
        { keywords: '"Machine Learning Engineer" OR "ML Engineer" OR "Associate ML Engineer" OR "Junior ML Engineer"', location: "Gurugram" },
        { keywords: '"Generative AI Engineer" OR "GenAI Engineer" OR "LLM Engineer" OR "NLP Engineer"', location: "Gurugram" },
        { keywords: '"Python Developer" OR "Associate Python Developer" OR "Junior Python Developer"', location: "Gurugram" },
        { keywords: '"Backend Developer" OR "Node.js Developer" OR "Associate Software Engineer" OR "Junior Backend Developer"', location: "Gurugram" },
        { keywords: '"Software Engineer" OR "Graduate Engineer Trainee" OR "Software Engineer Trainee" OR "Technology Analyst"', location: "Gurugram" },
        { keywords: '"Data Analyst" OR "Associate Data Analyst" OR "Junior Data Analyst" OR "BI Analyst"', location: "Gurugram" },
        { keywords: '"Data Scientist" OR "Associate Data Scientist" OR "Junior Data Scientist"', location: "Gurugram" },
        { keywords: '"MLOps Engineer" OR "Cloud Support Associate" OR "Junior Cloud Engineer" OR "Azure Administrator"', location: "Gurugram" },
        { keywords: '"AI Engineer" OR "Associate AI Engineer" OR "Junior AI Engineer" OR "AI/ML Engineer"', location: "Delhi NCR" },
        { keywords: '"Python Developer" OR "Associate Python Developer" OR "Junior Python Developer"', location: "Delhi NCR" },
        { keywords: '"Backend Developer" OR "Node.js Developer" OR "Associate Software Engineer" OR "Junior Backend Developer"', location: "Delhi NCR" },
        { keywords: '"Data Analyst" OR "Associate Data Analyst" OR "Junior Data Analyst" OR "BI Analyst"', location: "Delhi NCR" },
        { keywords: '"AI Engineer" OR "Associate AI Engineer" OR "Junior AI Engineer" OR "AI/ML Engineer"', location: "India" },
        { keywords: '"Machine Learning Engineer" OR "ML Engineer" OR "Associate ML Engineer" OR "Junior ML Engineer"', location: "India" },
        { keywords: '"Python Developer" OR "Associate Python Developer" OR "Junior Python Developer"', location: "India" },
        { keywords: '"Backend Developer" OR "Node.js Developer" OR "Associate Software Engineer" OR "Junior Backend Developer"', location: "India" },
        { keywords: '"Data Analyst" OR "Associate Data Analyst" OR "Junior Data Analyst" OR "BI Analyst"', location: "India" }
    ]) },
    searchesVersion: { type: Number, default: 0 },
    nextAt: { type: Date, default: null },
    lastSearchAt: { type: Date, default: null },
    searchIndex: { type: Number, default: 0 },
    searchStats: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },   // per search: { zero: runs in a row with nothing new in line, at }
    lastStatus: { type: String, default: "" },
    lastStatusAt: Date
}, { timestamps: true });

module.exports = mongoose.models.NkSettings || mongoose.model("NkSettings", nkSettingsSchema);

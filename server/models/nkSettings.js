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
    minScore: { type: Number, default: 0.25 },
    searches: { type: [searchSchema], default: () => ([
        { keywords: "machine learning engineer", location: "Gurugram" },
        { keywords: "python developer", location: "Gurugram" },
        { keywords: "data analyst", location: "Gurugram" },
        { keywords: "data scientist", location: "Gurugram" },
        { keywords: "backend developer", location: "Gurugram" },
        { keywords: "AI engineer", location: "Gurugram" },
        { keywords: "software engineer", location: "Gurugram" }
    ]) },
    nextAt: { type: Date, default: null },
    lastSearchAt: { type: Date, default: null },
    searchIndex: { type: Number, default: 0 },
    searchStats: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },   // per search: { zero: runs in a row with nothing new in line, at }
    lastStatus: { type: String, default: "" },
    lastStatusAt: Date
}, { timestamps: true });

module.exports = mongoose.models.NkSettings || mongoose.model("NkSettings", nkSettingsSchema);

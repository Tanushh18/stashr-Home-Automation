const mongoose = require("mongoose");
const LiSettings = require("./liSettings");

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
    // ONE job role per search (the same roles as LinkedIn's), searched one at a time: see models/liSettings.js.
    searches: { type: [searchSchema], default: () => LiSettings.DEFAULT_SEARCHES.map((x) => ({ ...x })) },
    searchesVersion: { type: Number, default: 0 },
    browse: { type: Boolean, default: false },            // true: the tablet applies from the results list, with no queue (Hub 1.26.23+)
    emptyRuns: { type: Number, default: 0 },              // browse runs in a row that applied to nothing and sent no company-site link
    dryUntil: { type: Date, default: null },              // few jobs lately: Naukri rests until then and the other systems get the tablet
    reportAt: { type: Date, default: null },
    reportSnap: { type: Object, default: null },
    nextAt: { type: Date, default: null },
    lastSearchAt: { type: Date, default: null },
    searchIndex: { type: Number, default: 0 },
    searchStats: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },   // per search: { zero: runs in a row with nothing new in line, at }
    lastStatus: { type: String, default: "" },
    lastStatusAt: Date
}, { timestamps: true });

module.exports = require("../utils/tenant").model("NkSettings", nkSettingsSchema);

// People who use the Leads app (/leads-app). Separate from Stashr accounts: they sign in with a mobile number and MPIN, like the
// old Tasks app (its users were copied here with their _id and mpinHash, so the same MPIN still works).
// `origins` are the lead lists (Lead.origin) they may see; set from Stashr (ShineOne Estate > Leads app users).
const mongoose = require("mongoose");

const schema = new mongoose.Schema({
    name: { type: String, default: "" },
    mobileNumber: { type: String, required: true, unique: true },      // 10 digits
    mpinHash: { type: String, required: true },                       // bcrypt
    isAdmin: { type: Boolean, default: false },                        // sees every list
    blocked: { type: Boolean, default: false },
    approved: { type: Boolean, default: true },                        // false: registered in the app, waiting for you in Stashr
    origins: { type: [String], default: [] },
    refreshTokens: { type: [{ _id: false, hash: String, at: Date, device: String, usedAt: Date }], default: [] },   // one per signed-in device
    failedLoginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null }
}, { timestamps: true, collection: "leadappusers" });

module.exports = mongoose.models.LeadAppUser || mongoose.model("LeadAppUser", schema);

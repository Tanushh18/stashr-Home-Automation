const mongoose = require("mongoose");

// Logins of the friend's jobs page (/jobs/apply). `role` "admin" may manage; only "friend" owns jobs, a resume and questions.
const schema = new mongoose.Schema({
    username: { type: String, required: true, unique: true },
    passHash: { type: String, required: true },
    role: { type: String, enum: ["friend", "admin"], default: "friend" },
    mustChange: { type: Boolean, default: true },
    version: { type: Number, default: 0 },          // raised on a password change: older sessions stop working
    pairCode: { type: String, default: "" },        // the 8 letters typed once into the friend's Stashr Hub
    pairExpires: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.models.FriendAccount || mongoose.model("FriendAccount", schema, "yashasvi_accounts");

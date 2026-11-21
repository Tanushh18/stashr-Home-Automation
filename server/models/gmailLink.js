const mongoose = require("mongoose");

// The Gmail connection for Money: statement e-mails from the bank are read, their PDF is opened with the saved password and checked
// like an uploaded statement. The refresh token and the PDF password live only inside `enc`, sealed with the account's data key.
const gmailLinkSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    email: { type: String, default: "" },                     // the Google account that was connected
    enc: { type: String, default: "" },                       // sealed { refreshToken, password }
    sender: { type: String, default: "fedmail@federal.bank.in" },   // only mail from this address is looked at
    auto: { type: Boolean, default: true },                   // look by itself (about every 6 hours)
    seen: { type: [String], default: [] },                    // Gmail message ids already handled (newest 300)
    lastRunAt: { type: Date, default: null },
    lastResult: { type: mongoose.Schema.Types.Mixed, default: null }   // numbers and a message only, never statement rows
}, { timestamps: true, minimize: false });

module.exports = mongoose.models.GmailLink || mongoose.model("GmailLink", gmailLinkSchema);

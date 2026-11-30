const mongoose = require("mongoose");

// Jarvis's activity log: every action it took for the owner (a phone rung, the Mac locked, a message sent, a setting switched),
// where the request came from, whether it waited for a "yes", and whether it worked. Read-only questions are not logged.
// Arguments are cut short and never hold passwords (Jarvis refuses those). Kept 60 days; the Jarvis page shows the last ones.
const jarvisActionSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    action: { type: String, required: true, maxlength: 60 },
    area: { type: String, default: "", maxlength: 30 },
    detail: { type: String, default: "", maxlength: 200 },
    source: { type: String, default: "", maxlength: 20 },          // tablet, website, telegram
    confirmed: { type: Boolean, default: false },
    ok: { type: Boolean, default: true },
    result: { type: String, default: "", maxlength: 200 },
    at: { type: Date, default: Date.now }
});
jarvisActionSchema.index({ at: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });
jarvisActionSchema.index({ owner: 1, at: -1 });

module.exports = mongoose.models.JarvisAction || mongoose.model("JarvisAction", jarvisActionSchema);

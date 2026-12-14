const mongoose = require("mongoose");

// The tablet is stopped at a code or a CAPTCHA: its screen is shown to you on the Jobs page, and your taps and typing go back to it.
// One per account, and gone ten minutes after the tablet last spoke.
const schema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    application: { type: mongoose.Schema.Types.ObjectId, required: true },
    company: { type: String, default: "", maxlength: 200 },
    title: { type: String, default: "", maxlength: 300 },
    kind: { type: String, default: "", maxlength: 40 },
    text: { type: String, default: "", maxlength: 400 },
    image: { type: String, default: "", maxlength: 900000 },     // JPEG, base64
    w: { type: Number, default: 0 },
    h: { type: Number, default: 0 },
    actions: { type: [{ type: { type: String }, x: Number, y: Number, text: String, key: String, _id: false }], default: [] },
    updatedAt: { type: Date, default: Date.now, expires: 600 }
}, { versionKey: false });

module.exports = mongoose.models.JobAssist || mongoose.model("JobAssist", schema);

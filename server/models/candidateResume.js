const mongoose = require("mongoose");

/*
 * One resume version (PDF or DOCX) and what Stashr read from it (utils/jobs/resumeParse.js). The file itself is kept (at most 5 MB)
 * so the laptop worker can upload exactly this version to an application and verify the name the form shows.
 * `categories` are the job titles this version is for ("Python Developer", "Java Developer") and `locations` the cities it is
 * sent to (none = anywhere). The matcher picks the version that fits a job's title and place, else the primary one.
 */
const candidateResumeSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    label: { type: String, default: "", maxlength: 80 },
    fileName: { type: String, required: true, maxlength: 160 },
    mime: { type: String, enum: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"], required: true },
    size: { type: Number, required: true },
    sha256: { type: String, required: true },
    data: { type: Buffer, required: true, select: false },
    kind: { type: String, enum: ["pdf", "docx"], required: true },
    primary: { type: Boolean, default: false },
    categories: { type: [String], default: [] },
    locations: { type: [String], default: [] },
    enabled: { type: Boolean, default: true },
    text: { type: String, default: "", select: false, maxlength: 60000 },
    parsed: { type: mongoose.Schema.Types.Mixed, default: null },
    parsedAt: { type: Date, default: null },
    parseError: { type: String, default: "" }
}, { timestamps: true });
candidateResumeSchema.index({ owner: 1, sha256: 1 }, { unique: true });

module.exports = mongoose.models.CandidateResume || mongoose.model("CandidateResume", candidateResumeSchema);

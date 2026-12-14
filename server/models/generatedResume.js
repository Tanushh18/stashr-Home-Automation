const mongoose = require("mongoose");

/*
 * The resume written for ONE application (utils/jobs/resumeBuilder.js): the PDF that was uploaded to that company's form and the
 * LaTeX it came from, kept so you can open exactly what was sent when an interview call comes.
 */
const generatedResumeSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    application: { type: mongoose.Schema.Types.ObjectId, required: true },
    company: { type: String, default: "" },
    title: { type: String, default: "" },
    category: { type: String, default: "" },
    matched: { type: [String], default: [] },
    fileName: { type: String, required: true, maxlength: 160 },
    mime: { type: String, default: "application/pdf" },
    kind: { type: String, default: "pdf" },
    size: { type: Number, required: true },
    sha256: { type: String, required: true },
    data: { type: Buffer, required: true, select: false },
    latex: { type: String, default: "", select: false }
}, { timestamps: true });
generatedResumeSchema.index({ owner: 1, application: 1 }, { unique: true });

module.exports = mongoose.models.GeneratedResume || mongoose.model("GeneratedResume", generatedResumeSchema);

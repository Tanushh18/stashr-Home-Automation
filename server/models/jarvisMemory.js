const mongoose = require("mongoose");

// Jarvis's memory for one account (utils/jarvisMemory.js): the running conversation (last turns, so "aur mummy?" makes sense)
// and long-term facts about the owner ("office is in Gurgaon"), the OpenJarvis memory idea kept small.
const jarvisMemorySchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    turns: { type: [{ role: String, content: String, at: Date, _id: false }], default: [] },
    facts: { type: [{ text: String, at: Date, _id: false }], default: [] },
    // Things he said about himself that Jarvis offers to remember ("Is learning Azure"); used only once he keeps them.
    suggested: { type: [{ text: String, at: Date, _id: false }], default: [] }
}, { timestamps: true, minimize: false });

module.exports = mongoose.models.JarvisMemory || mongoose.model("JarvisMemory", jarvisMemorySchema);

const mongoose = require("mongoose");

/*
 * Stashr Chat: one row per account. The provider API key is sealed with the server key (models/EncDecManager.js seal/unseal,
 * AES-256-GCM) and never sent back to a browser; only its last four characters (keyHint) are.
 */
const chatSettingsSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, ref: "USER", required: true, unique: true, index: true },
    provider: { type: String, default: "openai" },
    baseUrl: { type: String, default: "" },          // only for provider "custom" (and "stashr" when the gateway address is not set)
    keySealed: { type: String, default: "" },
    keyHint: { type: String, default: "" },
    defaultModel: { type: String, default: "" },
    visionModel: { type: String, default: "" },      // used when a message carries an image and the chosen model cannot see
    systemPrompt: { type: String, default: "" },
    voice: { type: String, default: "browser" },     // browser (free, on the device) | provider (the provider's text-to-speech)
    updatedAt: { type: Date, default: Date.now }
});

module.exports = mongoose.models.CHAT_SETTINGS || mongoose.model("CHAT_SETTINGS", chatSettingsSchema);

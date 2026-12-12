const mongoose = require("mongoose");
// One ad banner that brought leads (Meta sheet: adset + ad name). `name` is what you call it; "" shows the ad's own name.
const schema = new mongoose.Schema({
    key: { type: String, required: true, unique: true }, segment: { type: String, default: "" }, adName: { type: String, default: "" },
    name: { type: String, default: "", trim: true, maxlength: 80 }, adIds: { type: [String], default: [] }, lastSeenAt: Date
}, { timestamps: true, collection: "leadbanners" });
module.exports = mongoose.models.LeadBanner || mongoose.model("LeadBanner", schema, "leadbanners");

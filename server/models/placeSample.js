const mongoose = require("mongoose");

// What a family phone reported, kept so the place model can learn where the person usually goes (utils/placeLearn.js, docs/PLACE_LEARNING_PLAN.md):
// one row per report the phone sent anyway. Wi-Fi network names are never kept; ids are hashed with a key of this household. Deleted by the database
// after 120 days; the owner can switch learning off or delete everything on the Places card.
const placeSampleSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    phone: { type: mongoose.Schema.Types.ObjectId, required: true },
    at: { type: Date, required: true },
    lat: { type: Number, required: true },
    lon: { type: Number, required: true },
    acc: { type: Number, default: 0 },
    speed: { type: Number, default: null },
    act: { type: String, default: "" },                              // still | walk | bike | drive
    same: { type: Boolean, default: false },                         // a "still here" call: the position is the one before
    conn: { type: String, default: "" },                             // the connected network (hashed)
    wifi: { type: [{ _id: false, b: String, r: Number }], default: [] },   // the strongest networks heard (hashed id, dBm)
    expireAt: { type: Date, required: true }
});
placeSampleSchema.index({ owner: 1, phone: 1, at: 1 });
placeSampleSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.PlaceSample || mongoose.model("PlaceSample", placeSampleSchema);

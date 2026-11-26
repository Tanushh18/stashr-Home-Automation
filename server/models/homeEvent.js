const mongoose = require("mongoose");

// What happened at home: the TV came online, a movie was added, a device joined the Wi-Fi.
const homeEventSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    device: { type: mongoose.Schema.Types.ObjectId, index: true },
    deviceName: { type: String, default: "" },
    person: { type: String, default: "" },      // who it is about (reached home, left home, late), so habits and questions can follow a person
    kind: { type: String, required: true },
    text: { type: String, required: true, maxlength: 300 },
    at: { type: Date, default: Date.now }
});
homeEventSchema.index({ at: 1 }, { expireAfterSeconds: 60 * 24 * 3600 }); // keep 60 days
homeEventSchema.index({ owner: 1, kind: 1, at: -1 });                          // the model and alert queries filter by owner, kind and time

module.exports = mongoose.models.HomeEvent || mongoose.model("HomeEvent", homeEventSchema);

const mongoose = require("mongoose");

// "Remind me when Mukta reaches Home: buy milk". Fires from the place model's arrive / leave event (utils/modelActions.js), once.
// Only sent when the model switch is ON (Stashr Home -> Places); until then the model only records that it WOULD have sent it.
const schema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    person: { type: String, default: "", maxlength: 60 },          // whose phone; "" = anyone
    place: { type: String, required: true, maxlength: 80 },        // the place's name as the family calls it
    event: { type: String, enum: ["arrive", "leave"], default: "arrive" },
    text: { type: String, required: true, maxlength: 300 },
    status: { type: String, enum: ["active", "done", "cancelled"], default: "active", index: true },
    createdBy: { type: String, default: "" },
    doneAt: { type: Date, default: null }
}, { timestamps: true });
schema.index({ owner: 1, status: 1 });

module.exports = mongoose.models.PlaceReminder || mongoose.model("PlaceReminder", schema);

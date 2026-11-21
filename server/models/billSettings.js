const mongoose = require("mongoose");

// Where bill reminders go besides Telegram: the name of a WhatsApp group (the tablet sends it with normal WhatsApp)
// and how many days before the due date to remind (0 = on the day).
const billSettingsSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    group: { type: String, default: "", maxlength: 80 },
    days: { type: [Number], default: [3, 1, 0] }
}, { timestamps: true });

module.exports = mongoose.models.BillSettings || mongoose.model("BillSettings", billSettingsSchema);

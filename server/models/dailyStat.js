const mongoose = require("mongoose");

// One day of numbers for the daily model (utils/dailyModel.js): every phone's movement, home events, TV, internet, Telegram and money activity.
// Only counts and totals: no coordinates, no names of places, no amounts. `complete` is true once the day is over. Deleted by the database after 400 days.
const dailyStatSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true },
    date: { type: String, required: true },                          // YYYY-MM-DD in the household's time zone
    metrics: { type: mongoose.Schema.Types.Mixed, default: {} },     // { "phone|Mukta|km": 12.4, "tv|minutes": 95, ... }
    complete: { type: Boolean, default: false },
    v: { type: Number, default: 1 },                                 // the version of the rules that made the row; an older row is made again
    updatedAt: { type: Date, default: Date.now },
    expireAt: { type: Date, required: true }
}, { collection: "daily_stats", minimize: false });
dailyStatSchema.index({ owner: 1, date: 1 }, { unique: true });
dailyStatSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.DailyStat || mongoose.model("DailyStat", dailyStatSchema);

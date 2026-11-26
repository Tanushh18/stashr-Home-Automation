const mongoose = require("mongoose");

// The places a family keeps going to, learned by utils/placeModel.js from the phones' reports. One document per account.
//   places:   [{ id, name, lat, lon, radiusM, visits, days, avgMin, lastVisitAt, fingerprint, conn, hours, source, createdAt }]
//   phones:   { <phone id>: { cur, since, pend, away, poor } }   where each phone is now (the arrive/leave state machine)
//   accuracy: { trainedAt, samples, stays, overall, places: [{ id, n, precision, recall, medianErrMin }] }   from leaving one day out
//   asked:    { <place id>: ms }   when the bot last asked what a place is called
const learnedPlaceSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    places: { type: [mongoose.Schema.Types.Mixed], default: [] },
    phones: { type: mongoose.Schema.Types.Mixed, default: {} },
    accuracy: { type: mongoose.Schema.Types.Mixed, default: {} },
    asked: { type: mongoose.Schema.Types.Mixed, default: {} },
    routines: { type: mongoose.Schema.Types.Mixed, default: {} },      // { <phone id>: { <place id>: { visits, days, weekday, weekend… } } }: when each person usually arrives and leaves (utils/placeRoutine.js)
    insights: { type: mongoose.Schema.Types.Mixed, default: {} },      // the last nightly report: { at, changed, text, sentDay } (utils/modelInsights.js)
    markov: { type: mongoose.Schema.Types.Mixed, default: {} },       // { <phone id>: { o0, o1, o2 } }: which place follows which (utils/destModel.js)
    trainedAt: { type: Date, default: null }
}, { collection: "learned_places", minimize: false });

module.exports = mongoose.models.LearnedPlace || mongoose.model("LearnedPlace", learnedPlaceSchema);

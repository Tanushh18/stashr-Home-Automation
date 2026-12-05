const mongoose = require("mongoose");

// One vehicle and its papers (insurance, PUC, RC, fitness, permit, road tax, service, licence...). The registration number, chassis and
// engine numbers, policy numbers and notes are sensitive, so they live inside `enc`, sealed with the account's data key (as bills are).
// What the list needs to sort and remind stays readable: the vehicle's name and kind, each paper's type and dates.
const docSchema = new mongoose.Schema({
    type: { type: String, required: true, enum: ["insurance", "puc", "rc", "fitness", "permit", "road_tax", "service", "licence", "fastag", "warranty", "other"] },
    label: { type: String, default: "", trim: true, maxlength: 60 },     // shown instead of the type's name when given ("Zero-dep cover")
    issuedOn: { type: String, default: "" },                              // YYYY-MM-DD
    expiresOn: { type: String, default: "" },                             // YYYY-MM-DD, "" when it never expires
    enc: { type: String, default: "" },                                   // "gcm:..." of { number, provider, notes }
    notified: { type: [String], default: [] },                            // Telegram reminder steps already sent for this expiry ("30", "7", "0", "over")
    waSent: { type: [String], default: [] }                               // WhatsApp group reminders already sent for this expiry
}, { timestamps: true });

const vehicleSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },   // "Creta", "Papa's Activa"
    kind: { type: String, enum: ["car", "bike", "scooter", "ev", "truck", "other"], default: "car" },
    fuel: { type: String, enum: ["petrol", "diesel", "cng", "electric", "hybrid", "other", ""], default: "" },
    year: { type: Number, default: null, min: 1950, max: 2100 },
    enc: { type: String, default: "" },                                   // "gcm:..." of { regNo, makeModel, chassis, engine, notes }
    docs: { type: [docSchema], default: [] }
}, { timestamps: true });
vehicleSchema.index({ owner: 1, "docs.expiresOn": 1 });

// Where vehicle reminders go besides Telegram: a WhatsApp group (the tablet sends it with normal WhatsApp) and the days before expiry.
const vehicleSettingsSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
    group: { type: String, default: "", maxlength: 80 },
    days: { type: [Number], default: [15, 7, 3, 1, 0] }
}, { timestamps: true });
const VehicleSettings = mongoose.models.VehicleSettings || mongoose.model("VehicleSettings", vehicleSettingsSchema);

const Vehicle = mongoose.models.Vehicle || mongoose.model("Vehicle", vehicleSchema);
Vehicle.Settings = VehicleSettings;
module.exports = Vehicle;

/*
 * Storage of the deal-post model (utils/dealml/*): the crawled posts, their labels, training runs, the model itself and the
 * live requests Deal Radar sends. One file, small collections; nothing here touches the vault.
 */
const mongoose = require("mongoose");

const labelSchema = new mongoose.Schema({
  isDeal: Boolean, title: String, price: Number, mrp: Number, model: String, at: Date
}, { _id: false });

const postSchema = new mongoose.Schema({
  channel: { type: String, required: true },
  postId: { type: Number, required: true },
  ts: { type: Number, default: 0 },                       // when it was posted (unix seconds)
  text: { type: String, required: true, maxlength: 4000 },
  photo: { type: Boolean, default: false },
  tpl: { type: String, default: "" },                     // layout signature: posts that look alike share it
  rnd: { type: Number, default: () => Math.random() },
  state: { type: String, enum: ["new", "labeled", "untrusted"], default: "new" },   // untrusted = Groq answered, the answer was not in the post
  tries: { type: Number, default: 0 },
  label: { type: labelSchema, default: undefined },
  test: { type: Boolean, default: false },                // fixed hold-out (hash of the id): never trained on
  // Deals expire: a post nobody labelled is deleted by MongoDB DEAL_POST_TTL_DAYS (30) after it was posted. A labelled post is
  // training data and has no expiry (runner.js unsets it).
  expiresAt: { type: Date, default: undefined }
}, { versionKey: false, collection: "dealml_posts" });
postSchema.index({ channel: 1, postId: 1 }, { unique: true });
postSchema.index({ state: 1, rnd: 1 });
postSchema.index({ tpl: 1, state: 1 });
postSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const runSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now, index: true },
  durationMs: Number,
  trigger: String,                                        // "daily" | "new labels" | "manual" | "first"
  modelVersion: Number,
  accepted: { type: Boolean, default: true },            // false: scored worse than the model it came from, not deployed
  labels: { total: Number, train: Number, test: Number },
  metrics: { type: mongoose.Schema.Types.Mixed },         // { model, baseline, previous } scored on the hold-out
  note: String
}, { versionKey: false, collection: "dealml_runs" });

const modelSchema = new mongoose.Schema({
  _id: { type: String, default: "main" },
  version: Number,
  data: Buffer,                                           // gzip(JSON) of DealModel.toJSON({ state: true })
  updatedAt: { type: Date, default: Date.now }
}, { versionKey: false, collection: "dealml_model" });

const liveSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now, expires: 14 * 86400 },   // kept two weeks
  channel: String, postId: Number,
  text: { type: String, maxlength: 1500 },
  rules: { title: String, price: Number, mrp: Number },         // what Deal Radar's own parser said
  model: { isDeal: Boolean, title: String, price: Number, mrp: Number, conf: { type: mongoose.Schema.Types.Mixed } },
  applied: { type: [String], default: [] },                     // fields Deal Radar took from the model
  source: String,                                               // who answered Deal Radar: groq | cache | model
  ms: Number,                                                   // how long the answer took
  mode: String,
  verified: { type: Boolean, default: false },
  groq: { type: labelSchema, default: undefined }
}, { versionKey: false, collection: "dealml_live" });
liveSchema.index({ verified: 1, at: -1 });

const stateSchema = new mongoose.Schema({
  _id: { type: String, default: "main" },
  channels: { type: mongoose.Schema.Types.Mixed, default: {} },   // name -> { oldestId, newestId, backfillDone, preview, crawled, kept, lastAt }
  paused: { type: mongoose.Schema.Types.Mixed, default: {} },     // { crawl, label, train }
  settings: { type: mongoose.Schema.Types.Mixed, default: {} },   // { since, labelPerDay, channels }
  labelDay: { type: mongoose.Schema.Types.Mixed, default: {} },   // { date, count }
  lastTrainAt: Date,
  gate: { type: mongoose.Schema.Types.Mixed },                    // { hash, setAt }: Deal Radar's admin token, hashed; empty = the connection is open
  labelsAtTrain: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now }
}, { versionKey: false, collection: "dealml_state" });

const eventSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now, expires: 7 * 86400 },     // the activity feed keeps a week
  type: { type: String, index: true },                            // crawl | label | train | limit | info
  text: String,
  data: { type: mongoose.Schema.Types.Mixed }
}, { versionKey: false, collection: "dealml_events" });

// Groq limits as Groq reported them, one document per key and model, and usage per day (this server's own count of its calls)
const groqLimitSchema = new mongoose.Schema({
  _id: String,                                            // "…ab12|model"
  key: String, model: String,
  limits: { type: mongoose.Schema.Types.Mixed },          // parsed x-ratelimit-* headers of the latest response
  at: Date,                                               // when Groq said it
  hit: { type: mongoose.Schema.Types.Mixed },             // the latest 429: { kind, limit, used, requested, retrySec, org, at }
  org: String
}, { versionKey: false, collection: "dealml_groq_limits" });
const groqUsageSchema = new mongoose.Schema({
  _id: String,                                            // "2026-11-30|…ab12|model"
  date: { type: String, index: true }, key: String, model: String,
  requests: { type: Number, default: 0 }, ok: { type: Number, default: 0 }, limited: { type: Number, default: 0 }, failed: { type: Number, default: 0 },
  promptTokens: { type: Number, default: 0 }, completionTokens: { type: Number, default: 0 },
  expiresAt: { type: Date, expires: 0 }                   // kept 40 days
}, { versionKey: false, collection: "dealml_groq_usage" });

const m = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
module.exports = {
  DealMlPost: m("DealMlPost", postSchema),
  DealMlRun: m("DealMlRun", runSchema),
  DealMlModel: m("DealMlModel", modelSchema),
  DealMlLive: m("DealMlLive", liveSchema),
  DealMlState: m("DealMlState", stateSchema),
  DealMlEvent: m("DealMlEvent", eventSchema),
  DealMlGroqLimit: m("DealMlGroqLimit", groqLimitSchema),
  DealMlGroqUsage: m("DealMlGroqUsage", groqUsageSchema)
};

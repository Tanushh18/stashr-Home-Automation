/*
 * The Groq pool's storage (utils/groqPool.js): who may use which key, the limits per service, and usage per service per day.
 * Keys themselves are never stored here: they live in the server's environment; only their short ids (…ab12) appear.
 */
const mongoose = require("mongoose");

const configSchema = new mongoose.Schema({
  _id: { type: String, default: "main" },
  assign: { type: mongoose.Schema.Types.Mixed, default: {} },    // keyId -> "shared" | "dealradar" | "stashr" | a service id
  limits: { type: mongoose.Schema.Types.Mixed, default: {} },    // service id -> { enabled, requestsPerDay, tokensPerDay }
  friendPercent: { type: Number, default: 30 },                  // the friend's share of the keys a service may use (5-90)
  updatedAt: { type: Date, default: Date.now }
}, { versionKey: false, collection: "groqpool_config" });

const usageSchema = new mongoose.Schema({
  _id: String,                                                   // "2026-11-30|linkedin"
  date: { type: String, index: true },
  service: String,
  requests: { type: Number, default: 0 },
  tokens: { type: Number, default: 0 },
  friendRequests: { type: Number, default: 0 },                  // of the requests, the friend's
  friendTokens: { type: Number, default: 0 },
  blocked: { type: Number, default: 0 },                         // times the service wanted Groq but its limit was reached / it was off
  expiresAt: { type: Date, expires: 0 }                          // kept 40 days
}, { versionKey: false, collection: "groqpool_usage" });

const m = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
module.exports = { GroqPoolConfig: m("GroqPoolConfig", configSchema), GroqPoolUsage: m("GroqPoolUsage", usageSchema) };

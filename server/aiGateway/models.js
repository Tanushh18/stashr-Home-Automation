/*
 * Mongo collections for the Stashr AI platform. They live in the same database as the rest of Stashr (one connection per process,
 * the one mongoose already holds). Stashr users are referenced by their existing _id; no second login system exists.
 *
 *   aiUsers          explicit AI access per Stashr user (nobody has it by default), limits, model list, policy
 *   aiApiKeys        one row per credential; ONLY an HMAC-SHA256 digest of the key is stored
 *   aiUsage          daily counters per user/key/model/app (the quota and chart source)
 *   aiRequests       one row per request, metadata only, no prompt or answer text; TTL-expired
 *   aiSystemPrompts  prompt profiles (current text + assignment)      aiPromptVersions  every saved version
 *   aiModels         models the gateway may serve                      aiSettings        global settings + the gateway heartbeat
 *   aiAuditLogs      admin actions (TTL-expired)                       aiConversations   only written when conversation storage is on
 */
const mongoose = require("mongoose");
const { Schema } = mongoose;

const day = 86400;
const opts = (collection) => ({ collection, versionKey: false });
const limits = { rpm: { type: Number, default: 0, min: 0 }, dailyRequests: { type: Number, default: 0, min: 0 }, monthlyRequests: { type: Number, default: 0, min: 0 }, dailyTokens: { type: Number, default: 0, min: 0 }, monthlyTokens: { type: Number, default: 0, min: 0 } };

const aiUserSchema = new Schema({
  userId: { type: String, required: true, unique: true },            // String(Stashr user _id)
  email: { type: String, default: "" },
  name: { type: String, default: "" },
  external: { type: Boolean, default: false },                        // an API-only person with no Stashr login (userId ext_...)
  enabled: { type: Boolean, default: true },
  suspended: { type: Boolean, default: false },
  suspendedReason: { type: String, default: "" },
  allowedModels: { type: [String], default: [] },                    // empty = the default model only
  limits: { type: new Schema(limits, { _id: false }), default: () => ({ rpm: 20, dailyRequests: 500, monthlyTokens: 2000000 }) },
  canSelfServe: { type: Boolean, default: false },                    // may create/revoke own keys from the Stashr dashboard
  maxKeys: { type: Number, default: 5, min: 1, max: 50 },
  allowFallback: { type: Boolean, default: false },                   // may a request of this user ever be sent to Groq
  promptProfile: { type: String, default: "" },                       // slug of the selected profile
  policyPrompt: { type: String, default: "", maxlength: 4000 },       // user-specific policy set by an admin
  createdAt: { type: Date, default: Date.now }
}, opts("aiUsers"));

const aiApiKeySchema = new Schema({
  keyId: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  name: { type: String, required: true, maxlength: 80 },
  application: { type: String, default: "", maxlength: 60, index: true },
  prefix: { type: String, required: true },                            // first characters only, for display
  hash: { type: String, required: true, unique: true },
  permissions: { type: [String], default: ["chat", "models", "usage", "account"] },
  allowedModels: { type: [String], default: [] },                      // empty = whatever the user may use
  limits: { type: new Schema(limits, { _id: false }), default: () => ({}) },
  expiresAt: { type: Date, default: null },
  enabled: { type: Boolean, default: true },
  revokedAt: { type: Date, default: null },
  lastUsedAt: { type: Date, default: null },
  rotatedFrom: { type: String, default: "" },
  createdBy: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now }
}, opts("aiApiKeys"));

const aiUsageSchema = new Schema({
  day: { type: String, required: true },                               // UTC YYYY-MM-DD
  userId: { type: String, required: true },
  keyId: { type: String, required: true },
  model: { type: String, required: true },
  application: { type: String, default: "" },
  requests: { type: Number, default: 0 }, success: { type: Number, default: 0 }, failed: { type: Number, default: 0 },
  inputTokens: { type: Number, default: 0 }, outputTokens: { type: Number, default: 0 }, estimatedTokenRequests: { type: Number, default: 0 },
  fallback: { type: Number, default: 0 }, latencyMs: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now }
}, opts("aiUsage"));
aiUsageSchema.index({ day: 1, userId: 1, keyId: 1, model: 1, application: 1 }, { unique: true });
aiUsageSchema.index({ userId: 1, day: 1 });
aiUsageSchema.index({ keyId: 1, day: 1 });

const aiRequestSchema = new Schema({
  requestId: { type: String, index: true },
  userId: { type: String, default: "" }, keyId: { type: String, default: "" }, application: { type: String, default: "" },
  model: { type: String, default: "" }, endpoint: { type: String, default: "" },
  inputTokens: { type: Number, default: 0 }, outputTokens: { type: Number, default: 0 }, totalTokens: { type: Number, default: 0 },
  tokensEstimated: { type: Boolean, default: false },
  latencyMs: { type: Number, default: 0 }, queueMs: { type: Number, default: 0 },
  success: { type: Boolean, default: false }, status: { type: Number, default: 0 },
  fallback: { type: Boolean, default: false }, provider: { type: String, default: "ollama" },
  errorCategory: { type: String, default: "" }, stream: { type: Boolean, default: false },
  ip: { type: String, default: "" }, attempt: { type: String, default: "" },   // attempt = short digest of a rejected credential (auth failures only)
  createdAt: { type: Date, default: Date.now }
}, opts("aiRequests"));
aiRequestSchema.index({ userId: 1, createdAt: -1 });
aiRequestSchema.index({ keyId: 1, createdAt: -1 });
aiRequestSchema.index({ errorCategory: 1, createdAt: -1 });
aiRequestSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * day, name: "ttl_createdAt" });

const aiSystemPromptSchema = new Schema({
  slug: { type: String, required: true, unique: true },
  name: { type: String, required: true, maxlength: 80 },
  description: { type: String, default: "", maxlength: 300 },
  content: { type: String, required: true, maxlength: 8000 },
  version: { type: Number, default: 1 },
  enabled: { type: Boolean, default: true },
  isDefault: { type: Boolean, default: false },
  enforced: { type: Boolean, default: false },                          // admin-enforced rules: always prepended, cannot be overridden
  assignedUsers: { type: [String], default: [] },
  assignedApps: { type: [String], default: [] },
  updatedBy: { type: String, default: "" },
  updatedAt: { type: Date, default: Date.now }
}, opts("aiSystemPrompts"));

const aiPromptVersionSchema = new Schema({
  promptId: { type: Schema.Types.ObjectId, required: true },
  slug: { type: String, required: true },
  version: { type: Number, required: true },
  content: { type: String, required: true },
  note: { type: String, default: "" },
  createdBy: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now }
}, opts("aiPromptVersions"));
aiPromptVersionSchema.index({ promptId: 1, version: -1 }, { unique: true });

const aiModelSchema = new Schema({
  name: { type: String, required: true, unique: true },                // the Ollama tag, e.g. qwen3.5:9b
  label: { type: String, default: "" },
  enabled: { type: Boolean, default: false },                           // served to API users only after an admin turns it on
  isDefault: { type: Boolean, default: false },
  keepAlive: { type: String, default: "" },                           // per-model unload delay ("-1" = keep loaded); empty = the global setting
  aliases: { type: [String], default: [] },                             // friendly names a request may use: fast, code, quality...
  contextLength: { type: Number, default: 4096 },
  notes: { type: String, default: "" },
  benchmark: { type: Schema.Types.Mixed, default: null },               // result of the last admin-run test
  createdAt: { type: Date, default: Date.now }
}, opts("aiModels"));

const aiSettingSchema = new Schema({ key: { type: String, required: true, unique: true }, value: { type: Schema.Types.Mixed, default: {} }, updatedAt: { type: Date, default: Date.now } }, opts("aiSettings"));

const aiAuditSchema = new Schema({
  actor: { type: String, default: "" }, action: { type: String, required: true }, target: { type: String, default: "" },
  meta: { type: Schema.Types.Mixed, default: {} }, ip: { type: String, default: "" }, createdAt: { type: Date, default: Date.now }
}, opts("aiAuditLogs"));
aiAuditSchema.index({ createdAt: -1 });
aiAuditSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * day, name: "ttl_createdAt" });

const aiConversationSchema = new Schema({
  conversationId: { type: String, required: true }, userId: { type: String, required: true },
  messages: { type: [{ _id: false, role: String, content: String }], default: [] }, updatedAt: { type: Date, default: Date.now }
}, opts("aiConversations"));
aiConversationSchema.index({ userId: 1, conversationId: 1 }, { unique: true });
aiConversationSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 30 * day, name: "ttl_updatedAt" });

const model = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
module.exports = {
  AiUser: model("AiUser", aiUserSchema), AiApiKey: model("AiApiKey", aiApiKeySchema), AiUsage: model("AiUsage", aiUsageSchema),
  AiRequest: model("AiRequest", aiRequestSchema), AiSystemPrompt: model("AiSystemPrompt", aiSystemPromptSchema),
  AiPromptVersion: model("AiPromptVersion", aiPromptVersionSchema), AiModel: model("AiModel", aiModelSchema),
  AiSetting: model("AiSetting", aiSettingSchema), AiAuditLog: model("AiAuditLog", aiAuditSchema), AiConversation: model("AiConversation", aiConversationSchema)
};

/*
 * Stashr AI Infrastructure control plane (mounted at /api/ai-infra). Uses Stashr's own login (authenticate) and the same admin
 * rule as the rest of Stashr (isAdminEmail). The public inference API is the separate AI gateway (aiGateway/gateway.js).
 *   /admin/*  administrators only        /me/*  any signed-in user that an admin has explicitly enabled for AI
 */
const express = require("express");
const mongoose = require("mongoose");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const User = require("../models/schema");
const ChatAnswerStat = require("../models/chatAnswerStat");
const { isAdminEmail } = require("../utils/registryDefaults");
const M = require("../aiGateway/models");
const keysLib = require("../aiGateway/lib/keys");
const settingsLib = require("../aiGateway/lib/settings");
const acct = require("../aiGateway/lib/accounting");
const prompts = require("../aiGateway/lib/prompts");
const ollama = require("../aiGateway/lib/ollama");
const sys = require("../aiGateway/lib/sysmetrics");
const { isProtected } = require("../aiGateway/lib/protected");

const router = express.Router();
const PERMS = ["chat", "models", "usage", "account"];
const APP_RE = /^[A-Za-z0-9 ._-]{0,60}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const MODEL_RE = /^[A-Za-z0-9._:/-]{1,100}$/;
const actor = (req) => String((req.rootUser && req.rootUser.email) || "").slice(0, 200);
const clientIp = (req) => String(req.ip || "").slice(0, 64);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((e) => { if (e && e.status) return res.status(e.status).json({ error: e.message }); console.error("[ai-infra]", req.method, req.path, e && e.message); res.status(500).json({ error: "Something went wrong." }); });
const httpError = (status, message) => Object.assign(new Error(message), { status });
const audit = (req, action, target, meta = {}) => M.AiAuditLog.create({ actor: actor(req), action, target: String(target || ""), meta, ip: clientIp(req) }).catch(() => {});
const adminOnly = [authenticate, (req, res, next) => (isAdminEmail(req.rootUser && req.rootUser.email) ? next() : res.status(403).json({ error: "Not allowed." }))];
const noStore = (req, res, next) => { res.set("Cache-Control", "no-store"); next(); };
router.use(noStore);

/* ---------- validation helpers ---------- */
const int = (v, name, max = 1e12) => { if (v === undefined || v === null || v === "") return 0; const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > max) throw httpError(400, `${name} must be a whole number from 0 to ${max}.`); return n; };
function parseLimits(src = {}, base = {}) {
  const out = { ...base };
  for (const k of ["rpm", "dailyRequests", "monthlyRequests", "dailyTokens", "monthlyTokens"]) if (src[k] !== undefined) out[k] = int(src[k], k);
  return out;
}
const parsePerms = (p) => { if (p === undefined) return undefined; if (!Array.isArray(p) || !p.every((x) => PERMS.includes(x))) throw httpError(400, "permissions must be a list of: " + PERMS.join(", ")); return [...new Set(p)]; };
const parseModels = async (list) => {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length > 50 || !list.every((x) => typeof x === "string" && MODEL_RE.test(x))) throw httpError(400, "allowedModels must be a list of model names.");
  if (list.some(isProtected)) throw httpError(403, "Stashr app models are locked and cannot be granted to anyone.");
  const known = new Set((await M.AiModel.find({}).select("name").lean()).map((m) => m.name));
  const unknown = list.filter((x) => !known.has(x));
  if (unknown.length) throw httpError(400, "Unknown model: " + unknown[0]);
  return [...new Set(list)];
};
const parseApp = (a) => { if (a === undefined) return undefined; if (typeof a !== "string" || !APP_RE.test(a.trim())) throw httpError(400, "application may use letters, digits, space . _ - (max 60)."); return a.trim(); };
const parseName = (n) => { if (typeof n !== "string" || !n.trim() || n.trim().length > 80) throw httpError(400, "Give the key a name (up to 80 characters)."); return n.trim(); };
const parseExpiry = (e) => { if (e === undefined) return undefined; if (e === null || e === "") return null; const d = new Date(e); if (isNaN(d) || d <= new Date()) throw httpError(400, "expiresAt must be a future date."); return d; };
const EXT_RE = /^ext_[a-f0-9]{12}$/;
const idOk = (id) => /^[A-Za-z0-9_-]{1,64}$/.test(String(id));
const publicKey = (k) => ({ keyId: k.keyId, userId: k.userId, name: k.name, application: k.application, prefix: k.prefix, permissions: k.permissions, allowedModels: k.allowedModels, limits: k.limits, expiresAt: k.expiresAt, enabled: k.enabled, revokedAt: k.revokedAt, lastUsedAt: k.lastUsedAt, createdAt: k.createdAt, createdBy: k.createdBy, rotatedFrom: k.rotatedFrom, status: statusOf(k) });
const statusOf = (k) => (k.revokedAt ? "revoked" : !k.enabled ? "disabled" : k.expiresAt && k.expiresAt <= new Date() ? "expired" : "active");

async function createKey({ user, name, application, permissions, allowedModels, limits, expiresAt, createdBy, rotatedFrom = "" }) {
  const g = keysLib.generateKey();
  const doc = await M.AiApiKey.create({ keyId: g.keyId, userId: user.userId, name, application: application || "", prefix: g.prefix, hash: g.hash, permissions: permissions || PERMS, allowedModels: allowedModels || [], limits: limits || {}, expiresAt: expiresAt || null, createdBy, rotatedFrom });
  return { key: g.key, record: publicKey(doc.toObject()) };       // the plaintext is returned here once and never stored
}

/* ---------- usage queries shared by admin and user views ---------- */
async function series(match, days) {
  const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  const rows = await M.AiUsage.aggregate([{ $match: { ...match, day: { $gte: from } } }, { $group: { _id: "$day", requests: { $sum: "$requests" }, success: { $sum: "$success" }, failed: { $sum: "$failed" }, inputTokens: { $sum: "$inputTokens" }, outputTokens: { $sum: "$outputTokens" }, fallback: { $sum: "$fallback" }, latencyMs: { $sum: "$latencyMs" } } }, { $sort: { _id: 1 } }]);
  const byDay = new Map(rows.map((r) => [r._id, r]));
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10), r = byDay.get(d);
    const done = r ? r.success + r.failed : 0;
    out.push({ day: d, requests: r ? r.requests : 0, success: r ? r.success : 0, failed: r ? r.failed : 0, inputTokens: r ? r.inputTokens : 0, outputTokens: r ? r.outputTokens : 0, tokens: r ? r.inputTokens + r.outputTokens : 0, fallback: r ? r.fallback : 0, avgLatencyMs: done ? Math.round(r.latencyMs / done) : 0 });
  }
  return out;
}
const groupBy = (match, field, days) => {
  const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  return M.AiUsage.aggregate([{ $match: { ...match, day: { $gte: from } } }, { $group: { _id: "$" + field, requests: { $sum: "$requests" }, failed: { $sum: "$failed" }, success: { $sum: "$success" }, inputTokens: { $sum: "$inputTokens" }, outputTokens: { $sum: "$outputTokens" }, fallback: { $sum: "$fallback" }, latencyMs: { $sum: "$latencyMs" } } }, { $sort: { requests: -1 } }, { $limit: 100 }])
    .then((rows) => rows.map((r) => ({ id: r._id, requests: r.requests, success: r.success, failed: r.failed, inputTokens: r.inputTokens, outputTokens: r.outputTokens, tokens: r.inputTokens + r.outputTokens, fallback: r.fallback, avgLatencyMs: r.success + r.failed ? Math.round(r.latencyMs / (r.success + r.failed)) : 0 })));
};
const days = (req, def = 30) => Math.min(90, Math.max(1, parseInt(req.query.days, 10) || def));
const pageLimit = (req) => Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
const reqRow = (r) => ({ requestId: r.requestId, userId: r.userId, keyId: r.keyId, application: r.application, model: r.model, endpoint: r.endpoint, inputTokens: r.inputTokens, outputTokens: r.outputTokens, totalTokens: r.totalTokens, tokensEstimated: r.tokensEstimated, latencyMs: r.latencyMs, success: r.success, status: r.status, fallback: r.fallback, provider: r.provider, errorCategory: r.errorCategory, stream: r.stream, createdAt: r.createdAt });

async function gatewayState() {
  const hb = await M.AiSetting.findOne({ key: "heartbeat" }).lean();
  const v = hb && hb.value;
  const age = v && v.at ? Date.now() - new Date(v.at).getTime() : null;
  return { online: age !== null && age < 35000, lastSeen: v ? v.at : null, ...(v || {}) };
}
async function ollamaState() {
  const out = { reachable: false, version: "", installed: [], loaded: [], error: "" };
  try { out.installed = await ollama.listModels(); out.reachable = true; out.version = await ollama.version(); } catch (e) { out.error = e.message; }
  try { out.loaded = await ollama.loadedModels(); } catch { /* no loaded info */ }
  return out;
}

/* ================================================================== ADMIN ================================================================== */
router.get("/admin/overview", adminOnly, wrap(async (req, res) => {
  const today = acct.dayOf(), since = new Date(Date.now() - 86400000);
  const [host, gw, oll, settings, totalsAll, todayRows, perUser, activeKeys, users, lat, chatAnswers] = await Promise.all([
    sys.snapshot(), gatewayState(), ollamaState(), settingsLib.getSettings(true),
    M.AiUsage.aggregate([{ $group: { _id: null, requests: { $sum: "$requests" }, success: { $sum: "$success" }, failed: { $sum: "$failed" }, tokens: { $sum: { $add: ["$inputTokens", "$outputTokens"] } }, fallback: { $sum: "$fallback" }, latencyMs: { $sum: "$latencyMs" } } }]),
    M.AiUsage.aggregate([{ $match: { day: today } }, { $group: { _id: "$userId", requests: { $sum: "$requests" }, tokens: { $sum: { $add: ["$inputTokens", "$outputTokens"] } } } }, { $sort: { requests: -1 } }]),
    M.AiUsage.aggregate([{ $match: { day: { $gte: acct.monthStart() } } }, { $group: { _id: "$userId", requests: { $sum: "$requests" }, tokens: { $sum: { $add: ["$inputTokens", "$outputTokens"] } } } }, { $sort: { requests: -1 } }, { $limit: 20 }]),
    M.AiApiKey.countDocuments({ enabled: true, revokedAt: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }),
    M.AiUser.find({ enabled: true, suspended: false }).select("userId email name").lean(),
    M.AiRequest.aggregate([{ $match: { createdAt: { $gte: since }, success: true } }, { $group: { _id: null, avg: { $avg: "$latencyMs" }, n: { $sum: 1 } } }]),
    ChatAnswerStat.findOne({ key: "global" }).lean()
  ]);
  const t = totalsAll[0] || { requests: 0, success: 0, failed: 0, tokens: 0, fallback: 0, latencyMs: 0 };
  const names = new Map(users.map((u) => [u.userId, u.email || u.name || u.userId]));
  const loaded = oll.loaded[0] || null;
  res.json({
    generatedAt: new Date().toISOString(),
    service: { gatewayOnline: gw.online, gatewayLastSeen: gw.lastSeen, gatewayVersion: gw.version || "", gatewayRssMb: gw.rssMb ?? null, ollamaOnline: oll.reachable, ollamaVersion: oll.version, ollamaError: oll.error, ollamaRssGb: host.ollamaRssGb },
    models: { installed: oll.installed, loaded: oll.loaded, current: loaded ? loaded.name : null, loadStatus: loaded ? "loaded" : oll.reachable ? "idle (not loaded)" : "unknown", defaultModel: settings.defaultModel },
    host,
    queue: gw.online ? gw.queue : { active: 0, waiting: 0, unknown: true },
    totals: { requests: t.requests, success: t.success, failed: t.failed, tokens: t.tokens, fallbackRequests: t.fallback, avgLatencyMs: t.success + t.failed ? Math.round(t.latencyMs / (t.success + t.failed)) : 0, avgLatencyMs24h: lat[0] ? Math.round(lat[0].avg) : 0 },
    activeUsersToday: todayRows.length, activeKeys, enabledUsers: users.length,
    requestsPerUserToday: todayRows.map((r) => ({ userId: r._id, label: names.get(r._id) || r._id, requests: r.requests, tokens: r.tokens })),
    requestsPerUserMonth: perUser.map((r) => ({ userId: r._id, label: names.get(r._id) || r._id, requests: r.requests, tokens: r.tokens })),
    fallback: { mode: settings.fallback.mode, enabled: settings.fallback.enabled !== false, requests: t.fallback },
    chatAnswers: { model: chatAnswers ? chatAnswers.modelAnswers : 0, groq: chatAnswers ? chatAnswers.groqAnswers : 0, total: chatAnswers ? chatAnswers.modelAnswers + chatAnswers.groqAnswers : 0 }
  });
}));

router.get("/admin/settings", adminOnly, wrap(async (req, res) => res.json({ settings: await settingsLib.getSettings(true), defaults: settingsLib.DEFAULTS })));
router.put("/admin/settings", adminOnly, wrap(async (req, res) => {
  const r = await settingsLib.saveSettings(req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  // Jarvis runs in this process: the global Groq switch applies to its next turn at once (utils/groqSwitch.js).
  if (r.settings && r.settings.fallback) require("../utils/groqSwitch").set(r.settings.fallback.enabled);
  if (r.changed.includes("retentionDays")) await acct.applyRetention(r.settings.retentionDays);
  await audit(req, "settings.update", "global", { fields: r.changed });
  res.json({ settings: r.settings });
}));

/* ---- users ---- */
const userView = (u, extra = {}) => ({ external: Boolean(u.external), userId: u.userId, email: u.email, name: u.name, enabled: u.enabled, suspended: u.suspended, suspendedReason: u.suspendedReason, allowedModels: u.allowedModels, limits: u.limits, canSelfServe: u.canSelfServe, maxKeys: u.maxKeys, allowFallback: u.allowFallback, promptProfile: u.promptProfile, policyPrompt: u.policyPrompt, createdAt: u.createdAt, ...extra });

router.get("/admin/stashr-users", adminOnly, wrap(async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 80);
  const rx = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
  const rows = await User.find(rx ? { $or: [{ email: rx }, { name: rx }] } : {}, { name: 1, email: 1 }).limit(25).lean();
  const have = new Set((await M.AiUser.find({ userId: { $in: rows.map((r) => String(r._id)) } }).select("userId").lean()).map((x) => x.userId));
  res.json({ users: rows.map((r) => ({ userId: String(r._id), name: r.name || "", email: r.email || "", aiEnabled: have.has(String(r._id)) })) });
}));

router.get("/admin/users", adminOnly, wrap(async (req, res) => {
  const list = await M.AiUser.find({}).sort({ createdAt: 1 }).limit(500).lean();
  const [keyCounts, today, month] = await Promise.all([
    M.AiApiKey.aggregate([{ $match: { revokedAt: null } }, { $group: { _id: "$userId", n: { $sum: 1 } } }]),
    M.AiUsage.aggregate([{ $match: { day: acct.dayOf() } }, { $group: { _id: "$userId", requests: { $sum: "$requests" }, tokens: { $sum: { $add: ["$inputTokens", "$outputTokens"] } } } }]),
    M.AiUsage.aggregate([{ $match: { day: { $gte: acct.monthStart() } } }, { $group: { _id: "$userId", requests: { $sum: "$requests" }, tokens: { $sum: { $add: ["$inputTokens", "$outputTokens"] } } } }])
  ]);
  const idx = (rows) => new Map(rows.map((r) => [r._id, r]));
  const k = idx(keyCounts), d = idx(today), m = idx(month);
  res.json({ users: list.map((u) => userView(u, { keys: (k.get(u.userId) || {}).n || 0, today: d.get(u.userId) || { requests: 0, tokens: 0 }, month: m.get(u.userId) || { requests: 0, tokens: 0 } })) });
}));

/** Create or update a user's AI access. Access is never granted implicitly: this call is the explicit grant. */
router.put("/admin/users/:userId", adminOnly, wrap(async (req, res) => {
  const { userId } = req.params;
  const isExt = EXT_RE.test(userId);
  if (!isExt && !mongoose.isValidObjectId(userId)) throw httpError(400, "Invalid user id.");
  const stashr = isExt ? await M.AiUser.findOne({ userId, external: true }, { name: 1, email: 1 }).lean() : await User.findById(userId, { name: 1, email: 1 }).lean();
  if (!stashr) throw httpError(404, isExt ? "No such external user." : "No such Stashr user.");
  const b = req.body || {}, set = {};
  const existing = await M.AiUser.findOne({ userId }).lean();
  if (b.enabled !== undefined) set.enabled = b.enabled === true;
  if (b.canSelfServe !== undefined) set.canSelfServe = b.canSelfServe === true;
  if (b.allowFallback !== undefined) set.allowFallback = b.allowFallback === true;
  if (b.maxKeys !== undefined) { const n = int(b.maxKeys, "maxKeys", 50); if (n < 1) throw httpError(400, "maxKeys must be at least 1."); set.maxKeys = n; }
  if (b.limits) set.limits = parseLimits(b.limits, existing ? existing.limits : undefined);
  const am = await parseModels(b.allowedModels); if (am) set.allowedModels = am;
  if (b.promptProfile !== undefined) { const s = String(b.promptProfile); if (s && !(await M.AiSystemPrompt.exists({ slug: s }))) throw httpError(400, "Unknown prompt profile."); set.promptProfile = s; }
  if (b.policyPrompt !== undefined) { const s = String(b.policyPrompt); if (s.length > 4000) throw httpError(400, "policyPrompt is too long."); set.policyPrompt = s; }
  set.email = stashr.email || ""; set.name = stashr.name || "";
  const doc = await M.AiUser.findOneAndUpdate({ userId }, { $set: set, $setOnInsert: { userId, createdAt: new Date() } }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }).lean();
  await audit(req, existing ? "user.update" : "user.enable", userId, { fields: Object.keys(set).filter((k) => !["email", "name"].includes(k)) });
  res.status(existing ? 200 : 201).json({ user: userView(doc) });
}));

router.post("/admin/users/:userId/suspend", adminOnly, wrap(async (req, res) => {
  const suspended = (req.body || {}).suspended !== false;
  const reason = String((req.body || {}).reason || "").slice(0, 200);
  const u = await M.AiUser.findOneAndUpdate({ userId: String(req.params.userId) }, { $set: { suspended, suspendedReason: suspended ? reason : "" } }, { returnDocument: "after" }).lean();
  if (!u) throw httpError(404, "That user has no AI access record.");
  await audit(req, suspended ? "user.suspend" : "user.unsuspend", u.userId, { reason });
  res.json({ user: userView(u) });
}));

/* ---- keys ---- */
router.get("/admin/keys", adminOnly, wrap(async (req, res) => {
  const q = {}; if (req.query.userId) q.userId = String(req.query.userId);
  const keys = await M.AiApiKey.find(q).sort({ createdAt: -1 }).limit(500).lean();
  const month = await M.AiUsage.aggregate([{ $match: { day: { $gte: acct.monthStart() }, keyId: { $in: keys.map((k) => k.keyId) } } }, { $group: { _id: "$keyId", requests: { $sum: "$requests" }, tokens: { $sum: { $add: ["$inputTokens", "$outputTokens"] } } } }]);
  const m = new Map(month.map((x) => [x._id, x]));
  res.json({ keys: keys.map((k) => ({ ...publicKey(k), month: m.get(k.keyId) || { requests: 0, tokens: 0 } })) });
}));

router.post("/admin/keys", adminOnly, rateLimit({ windowMs: 60000, max: 30, message: "Too many key creations." }), wrap(async (req, res) => {
  const b = req.body || {};
  const am = await parseModels(b.allowedModels);
  let user;
  if (b.newUser) {                                                   // an API-only person: no Stashr account needed
    const nm = String(b.newUser.name || "").trim();
    if (!nm || nm.length > 80) throw httpError(400, "Give the person a name (up to 80 characters).");
    const limits = b.limits && Object.keys(b.limits).some((k) => Number(b.limits[k]) > 0) ? parseLimits(b.limits) : undefined;
    // Nothing ticked = open: the person may use every model that is enabled right now (Stashr app models are locked and never included). Models enabled later are not added automatically.
    const open = (await M.AiModel.find({ enabled: true }).select("name").lean()).map((m) => m.name).filter((n) => !isProtected(n));
    user = (await M.AiUser.create({ userId: "ext_" + require("node:crypto").randomBytes(6).toString("hex"), name: nm, email: String(b.newUser.email || "").slice(0, 200), external: true, enabled: true, allowedModels: am && am.length ? am : open, ...(limits ? { limits } : {}) })).toObject();
    await audit(req, "user.create.external", user.userId, { name: nm });
  } else {
    user = await M.AiUser.findOne({ userId: String(b.userId || "") }).lean();
    if (!user) throw httpError(404, "Enable AI access for that user first.");
  }
  const out = await createKey({ user, name: parseName(b.name), application: parseApp(b.application), permissions: parsePerms(b.permissions), allowedModels: am, limits: parseLimits(b.limits), expiresAt: parseExpiry(b.expiresAt), createdBy: actor(req) });
  await audit(req, "key.create", out.record.keyId, { userId: user.userId, name: out.record.name });
  res.status(201).json({ ...out, notice: "Copy this key now. It is shown once and cannot be recovered." });
}));

router.patch("/admin/keys/:keyId", adminOnly, wrap(async (req, res) => {
  const b = req.body || {}, set = {};
  if (b.name !== undefined) set.name = parseName(b.name);
  const app = parseApp(b.application); if (app !== undefined) set.application = app;
  const perms = parsePerms(b.permissions); if (perms) set.permissions = perms;
  const am = await parseModels(b.allowedModels); if (am) set.allowedModels = am;
  if (b.limits) { const cur = await M.AiApiKey.findOne({ keyId: req.params.keyId }).select("limits").lean(); set.limits = parseLimits(b.limits, cur ? cur.limits : {}); }
  const exp = parseExpiry(b.expiresAt); if (exp !== undefined) set.expiresAt = exp;
  if (b.enabled !== undefined) set.enabled = b.enabled === true;
  const k = await M.AiApiKey.findOne({ keyId: req.params.keyId });
  if (!k) throw httpError(404, "No such key.");
  if (k.revokedAt && b.enabled === true) throw httpError(409, "A revoked key cannot be re-enabled. Create or rotate a new one.");
  k.set(set); await k.save();
  await audit(req, b.enabled === false ? "key.disable" : "key.update", k.keyId, { fields: Object.keys(set) });
  res.json({ key: publicKey(k.toObject()) });
}));

router.post("/admin/keys/:keyId/revoke", adminOnly, wrap(async (req, res) => {
  const k = await M.AiApiKey.findOneAndUpdate({ keyId: req.params.keyId }, { $set: { revokedAt: new Date(), enabled: false } }, { returnDocument: "after" }).lean();
  if (!k) throw httpError(404, "No such key.");
  await audit(req, "key.revoke", k.keyId, { userId: k.userId });
  res.json({ key: publicKey(k) });
}));

router.post("/admin/keys/:keyId/rotate", adminOnly, rateLimit({ windowMs: 60000, max: 30, message: "Too many rotations." }), wrap(async (req, res) => {
  const old = await M.AiApiKey.findOne({ keyId: req.params.keyId });
  if (!old) throw httpError(404, "No such key.");
  const user = await M.AiUser.findOne({ userId: old.userId }).lean();
  if (!user) throw httpError(404, "Key owner has no AI access record.");
  const out = await createKey({ user, name: old.name, application: old.application, permissions: old.permissions, allowedModels: old.allowedModels, limits: old.limits, expiresAt: old.expiresAt, createdBy: actor(req), rotatedFrom: old.keyId });
  old.revokedAt = new Date(); old.enabled = false; await old.save();     // the old credential stops working immediately
  await audit(req, "key.rotate", old.keyId, { newKeyId: out.record.keyId, userId: old.userId });
  res.status(201).json({ ...out, notice: "Copy this key now. The previous key no longer works." });
}));

router.get("/admin/keys/:keyId/stats", adminOnly, wrap(async (req, res) => {
  const k = await M.AiApiKey.findOne({ keyId: req.params.keyId }).lean();
  if (!k) throw httpError(404, "No such key.");
  const d = days(req);
  const [s, models, recent] = await Promise.all([series({ keyId: k.keyId }, d), groupBy({ keyId: k.keyId }, "model", d), M.AiRequest.find({ keyId: k.keyId }).sort({ createdAt: -1 }).limit(50).lean()]);
  res.json({ key: publicKey(k), series: s, models, recent: recent.map(reqRow) });
}));

router.get("/admin/requests", adminOnly, wrap(async (req, res) => {
  const q = {};
  if (req.query.userId) q.userId = String(req.query.userId);
  if (req.query.keyId) q.keyId = String(req.query.keyId);
  if (req.query.status === "failed") q.success = false; else if (req.query.status === "ok") q.success = true;
  if (req.query.before && !isNaN(new Date(req.query.before))) q.createdAt = { $lt: new Date(req.query.before) };
  const rows = await M.AiRequest.find(q).sort({ createdAt: -1 }).limit(pageLimit(req)).lean();
  res.json({ requests: rows.map(reqRow) });
}));

router.get("/admin/auth-failures", adminOnly, wrap(async (req, res) => {
  const rows = await M.AiRequest.find({ errorCategory: "auth" }).sort({ createdAt: -1 }).limit(pageLimit(req)).lean();
  res.json({ failures: rows.map((r) => ({ requestId: r.requestId, at: r.createdAt, ip: r.ip, status: r.status, keyId: r.keyId, userId: r.userId, attempt: r.attempt, endpoint: r.endpoint })) });
}));

router.get("/admin/analytics", adminOnly, wrap(async (req, res) => {
  const d = days(req), match = req.query.userId ? { userId: String(req.query.userId) } : {};
  const [s, byUser, byKey, byModel, byApp] = await Promise.all([series(match, d), groupBy(match, "userId", d), groupBy(match, "keyId", d), groupBy(match, "model", d), groupBy(match, "application", d)]);
  const sum = s.reduce((a, r) => ({ requests: a.requests + r.requests, failed: a.failed + r.failed, tokens: a.tokens + r.tokens }), { requests: 0, failed: 0, tokens: 0 });
  const done = byModel.reduce((a, r) => a + r.success + r.failed, 0), lat = byModel.reduce((a, r) => a + r.avgLatencyMs * (r.success + r.failed), 0);
  res.json({ days: d, series: s, byUser, byKey, byModel, byApp, errorRate: sum.requests ? Math.round(sum.failed / sum.requests * 1000) / 10 : 0, avgLatencyMs: done ? Math.round(lat / done) : 0, totals: sum, tokenCountNote: "Token counts are the exact values reported by Ollama; a request whose backend omitted them is estimated (about 4 characters per token) and flagged in the request log." });
}));

router.get("/admin/health", adminOnly, wrap(async (req, res) => {
  const [gw, oll, host] = await Promise.all([gatewayState(), ollamaState(), sys.snapshot()]);
  res.json({ gateway: { online: gw.online, lastSeen: gw.lastSeen, version: gw.version, queue: gw.queue, rssMb: gw.rssMb, uptimeSec: gw.uptimeSec }, ollama: { reachable: oll.reachable, version: oll.version, loaded: oll.loaded, error: oll.error }, database: mongoose.connection.readyState === 1 ? "up" : "down", host });
}));

/* ---- models ---- */
router.get("/admin/models", adminOnly, wrap(async (req, res) => {
  const [reg, oll] = await Promise.all([M.AiModel.find({}).sort({ createdAt: 1 }).lean(), ollamaState()]);
  const inst = new Map(oll.installed.map((m) => [m.name, m])), loaded = new Set(oll.loaded.map((m) => m.name));
  const registered = new Set(reg.map((m) => m.name));
  res.json({ ollamaReachable: oll.reachable, models: reg.filter((m) => !isProtected(m.name)).map((m) => ({ ...m, installed: inst.has(m.name), sizeBytes: inst.has(m.name) ? inst.get(m.name).size : 0, loaded: loaded.has(m.name) })), unregistered: oll.installed.filter((m) => !registered.has(m.name)).map((m) => ({ name: m.name, sizeBytes: m.size, protected: isProtected(m.name) })), note: "Installing a model never routes traffic to it. Register it, test it, then enable it and (separately) make it the default." });
}));
router.post("/admin/models", adminOnly, wrap(async (req, res) => {
  const b = req.body || {}; if (!MODEL_RE.test(String(b.name || ""))) throw httpError(400, "Invalid model name.");
  if (isProtected(b.name)) throw httpError(403, "That model belongs to a Stashr app (Jarvis, Stashr Qwen, Deal Radar) and is locked: it can never be used through the API.");
  if (await M.AiModel.exists({ name: b.name })) throw httpError(409, "That model is already registered.");
  const m = await M.AiModel.create({ name: b.name, label: String(b.label || "").slice(0, 80), contextLength: int(b.contextLength || 4096, "contextLength", 262144), notes: String(b.notes || "").slice(0, 300), enabled: false });
  await audit(req, "model.register", m.name); res.status(201).json({ model: m });
}));
router.patch("/admin/models/:name", adminOnly, wrap(async (req, res) => {
  if (isProtected(req.params.name)) throw httpError(403, "That model is locked and can never be used through the API.");
  const b = req.body || {}, m = await M.AiModel.findOne({ name: req.params.name }); if (!m) throw httpError(404, "Unknown model.");
  if (b.label !== undefined) m.label = String(b.label).slice(0, 80);
  if (b.aliases !== undefined) {
    if (!Array.isArray(b.aliases) || b.aliases.length > 6 || !b.aliases.every((a) => /^[a-z0-9-]{2,30}$/.test(a) && a !== "auto")) throw httpError(400, "Aliases are up to 6 short lowercase names (not 'auto').");
    const clash = await M.AiModel.findOne({ name: { $ne: m.name }, $or: [{ aliases: { $in: b.aliases } }, { name: { $in: b.aliases } }] }).lean();
    if (clash) throw httpError(409, "Another model already uses that alias.");
    m.aliases = b.aliases;
  }
  if (b.keepAlive !== undefined) { if (b.keepAlive !== "" && !/^(\d{1,4}[smh]|-1|0)$/.test(String(b.keepAlive))) throw httpError(400, "keepAlive must look like 10m, 30s, 1h, 0, -1 or empty."); m.keepAlive = String(b.keepAlive); }
  if (b.notes !== undefined) m.notes = String(b.notes).slice(0, 300);
  if (b.enabled !== undefined) { if (b.enabled === true && !m.benchmark) throw httpError(409, "Run the model test first: a model must be tested before it can serve traffic."); if (b.enabled === false && m.isDefault) throw httpError(409, "Switch the default model first."); m.enabled = b.enabled === true; }
  if (b.isDefault === true) {
    if (!m.enabled) throw httpError(409, "Enable the model before making it the default.");
    if (b.confirm !== m.name) throw httpError(409, "Making a model the default moves production traffic. Send confirm: <model name> to proceed.");
    await M.AiModel.updateMany({}, { $set: { isDefault: false } }); m.isDefault = true;
    await settingsLib.saveSettings({ defaultModel: m.name });
  }
  await m.save(); await audit(req, "model.update", m.name, { fields: Object.keys(b) }); res.json({ model: m });
}));
/** A small real inference, timed, with Ollama's memory before and after. Refused when the gateway is busy so it cannot starve users. */
router.post("/admin/models/:name/test", adminOnly, rateLimit({ windowMs: 60000, max: 4, message: "Wait before testing again." }), wrap(async (req, res) => {
  if (isProtected(req.params.name)) throw httpError(403, "That model is locked and can never be used through the API.");
  const m = await M.AiModel.findOne({ name: req.params.name }); if (!m) throw httpError(404, "Unknown model.");
  const gw = await gatewayState(); if (gw.online && gw.queue && (gw.queue.active > 0 || gw.queue.waiting > 0)) throw httpError(409, "The gateway is serving requests; test again when idle.");
  const settings = await settingsLib.getSettings(true), before = sys.processRssBytes("ollama"), t0 = Date.now();
  let r; try { r = await ollama.chat({ model: m.name, messages: [{ role: "user", content: "Reply with exactly: ready" }], params: { max_tokens: 16, temperature: 0 }, settings }); }
  catch (e) { const bench = { ok: false, at: new Date(), error: e.code || "failed" }; m.benchmark = m.benchmark && m.benchmark.ok ? m.benchmark : bench; await m.save(); throw httpError(e.code === "model_unavailable" ? 404 : 502, e.code === "model_unavailable" ? "That model is not installed in Ollama." : "The test inference failed."); }
  const after = sys.processRssBytes("ollama"), ms = Date.now() - t0, tps = r.timings.evalMs > 0 ? Math.round(r.outputTokens / (r.timings.evalMs / 1000) * 10) / 10 : null;
  m.benchmark = { ok: true, at: new Date(), arch: process.arch, totalMs: ms, loadMs: r.timings.loadMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, tokensPerSec: tps, exactTokens: r.exact, ollamaRssGbBefore: before === null ? null : Math.round(before / 1024 ** 3 * 100) / 100, ollamaRssGbAfter: after === null ? null : Math.round(after / 1024 ** 3 * 100) / 100, numCtx: settings.numCtx, reply: r.text.slice(0, 80) };
  await m.save(); await audit(req, "model.test", m.name, { ms, tps }); res.json({ benchmark: m.benchmark });
}));

/* ---- system prompts ---- */
const promptView = (p) => ({ id: String(p._id), slug: p.slug, name: p.name, description: p.description, content: p.content, version: p.version, enabled: p.enabled, isDefault: p.isDefault, enforced: p.enforced, assignedUsers: p.assignedUsers, assignedApps: p.assignedApps, updatedBy: p.updatedBy, updatedAt: p.updatedAt });
function promptFields(b, partial) {
  const o = {};
  if (!partial || b.name !== undefined) { if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80) throw httpError(400, "Name is required (max 80)."); o.name = b.name.trim(); }
  if (!partial || b.content !== undefined) { if (typeof b.content !== "string" || !b.content.trim() || b.content.length > 8000) throw httpError(400, "Prompt text is required (max 8000 characters)."); o.content = b.content; }
  if (b.description !== undefined) o.description = String(b.description).slice(0, 300);
  for (const k of ["enabled", "enforced"]) if (b[k] !== undefined) o[k] = b[k] === true;
  if (b.assignedUsers !== undefined) { if (!Array.isArray(b.assignedUsers) || !b.assignedUsers.every(idOk)) throw httpError(400, "assignedUsers must be user ids."); o.assignedUsers = b.assignedUsers; }
  if (b.assignedApps !== undefined) { if (!Array.isArray(b.assignedApps) || !b.assignedApps.every((a) => typeof a === "string" && a && APP_RE.test(a))) throw httpError(400, "assignedApps must be application labels."); o.assignedApps = b.assignedApps; }
  return o;
}
router.get("/admin/prompts", adminOnly, wrap(async (req, res) => res.json({ prompts: (await M.AiSystemPrompt.find({}).sort({ createdAt: 1 }).lean()).map(promptView), priority: ["Admin-enforced rules", "User-specific policy", "Application prompt", "User-selected profile", "Default prompt"] })));
router.post("/admin/prompts", adminOnly, wrap(async (req, res) => {
  const b = req.body || {}; if (!SLUG_RE.test(String(b.slug || ""))) throw httpError(400, "Slug must be 3-40 lowercase letters, digits or dashes.");
  if (await M.AiSystemPrompt.exists({ slug: b.slug })) throw httpError(409, "That slug exists.");
  const p = await M.AiSystemPrompt.create({ slug: b.slug, ...promptFields(b, false), updatedBy: actor(req) });
  await M.AiPromptVersion.create({ promptId: p._id, slug: p.slug, version: 1, content: p.content, note: String(b.note || "Created").slice(0, 120), createdBy: actor(req) });
  await audit(req, "prompt.create", p.slug); res.status(201).json({ prompt: promptView(p) });
}));
router.patch("/admin/prompts/:id", adminOnly, wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, "Invalid id.");
  const p = await M.AiSystemPrompt.findById(req.params.id); if (!p) throw httpError(404, "No such prompt.");
  const b = req.body || {}, f = promptFields(b, true), changedText = f.content !== undefined && f.content !== p.content;
  p.set(f); p.updatedBy = actor(req); p.updatedAt = new Date();
  if (b.isDefault === true) { if (p.enforced) throw httpError(400, "An enforced rule cannot be the default."); await M.AiSystemPrompt.updateMany({ _id: { $ne: p._id } }, { $set: { isDefault: false } }); p.isDefault = true; }
  else if (b.isDefault === false) p.isDefault = false;
  if (changedText) { p.version += 1; await M.AiPromptVersion.create({ promptId: p._id, slug: p.slug, version: p.version, content: p.content, note: String(b.note || "").slice(0, 120), createdBy: actor(req) }); }
  await p.save(); await audit(req, "prompt.update", p.slug, { version: p.version, fields: Object.keys(f) }); res.json({ prompt: promptView(p) });
}));
router.get("/admin/prompts/:id/versions", adminOnly, wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, "Invalid id.");
  res.json({ versions: await M.AiPromptVersion.find({ promptId: req.params.id }).sort({ version: -1 }).limit(100).lean() });
}));
router.post("/admin/prompts/:id/rollback", adminOnly, wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, "Invalid id.");
  const p = await M.AiSystemPrompt.findById(req.params.id); if (!p) throw httpError(404, "No such prompt.");
  const v = await M.AiPromptVersion.findOne({ promptId: p._id, version: int((req.body || {}).version, "version", 100000) }).lean(); if (!v) throw httpError(404, "No such version.");
  p.content = v.content; p.version += 1; p.updatedBy = actor(req); p.updatedAt = new Date(); await p.save();
  await M.AiPromptVersion.create({ promptId: p._id, slug: p.slug, version: p.version, content: p.content, note: `Rollback to v${v.version}`, createdBy: actor(req) });
  await audit(req, "prompt.rollback", p.slug, { to: v.version, newVersion: p.version }); res.json({ prompt: promptView(p) });
}));
/** Show exactly what a given user/app would be sent as system text. */
router.post("/admin/prompts/preview", adminOnly, wrap(async (req, res) => {
  const b = req.body || {}, settings = await settingsLib.getSettings(true);
  const user = (b.userId && await M.AiUser.findOne({ userId: String(b.userId) }).lean()) || { userId: "preview", promptProfile: "", policyPrompt: "", allowedModels: [] };
  const r = await prompts.resolve({ settings, user, key: { application: String(b.application || "") }, selected: String(b.profile || "") });
  res.json({ system: r.text, chosen: r.source, level: r.level, final: prompts.compose(r.text, [{ role: "system", content: String(b.clientSystem || "") }, { role: "user", content: "…" }].filter((m) => m.content)) });
}));

router.get("/admin/audit", adminOnly, wrap(async (req, res) => res.json({ entries: await M.AiAuditLog.find({}).sort({ createdAt: -1 }).limit(pageLimit(req)).lean() })));

/* ================================================================== USER (own data only) ================================================================== */
/** The signed-in Stashr user's AI record. Always keyed by the session's own id, never by anything in the request. */
const mine = [authenticate, wrap(async (req, res, next) => {
  const ai = await M.AiUser.findOne({ userId: String(req.rootUser._id) }).lean();
  if (!ai || !ai.enabled) return res.status(403).json({ error: "AI access is not enabled for your account. Ask an administrator.", enabled: false });
  req.ai = ai; next();
})];

router.get("/me", authenticate, wrap(async (req, res) => {
  const ai = await M.AiUser.findOne({ userId: String(req.rootUser._id) }).lean();
  if (!ai || !ai.enabled) return res.json({ enabled: false });
  const t = await acct.totals(ai.userId, null), lim = acct.limitsFor(ai, null), left = (l, u) => (l ? Math.max(0, l - u) : null);
  const settings = await settingsLib.getSettings();
  res.json({ enabled: true, suspended: ai.suspended, userId: ai.userId, canSelfServe: ai.canSelfServe, maxKeys: ai.maxKeys, limits: lim,
    usage: { today: t.user.day, month: t.user.month }, remaining: { requestsToday: left(lim.dailyRequests, t.user.day.requests), requestsMonth: left(lim.monthlyRequests, t.user.month.requests), tokensToday: left(lim.dailyTokens, t.user.day.tokens), tokensMonth: left(lim.monthlyTokens, t.user.month.tokens) },
    models: ai.allowedModels.length ? ai.allowedModels : [settings.defaultModel], defaultModel: settings.defaultModel, baseUrl: settings.publicBaseUrl });
}));
router.get("/me/keys", mine, wrap(async (req, res) => res.json({ keys: (await M.AiApiKey.find({ userId: req.ai.userId }).sort({ createdAt: -1 }).limit(100).lean()).map(publicKey) })));
router.post("/me/keys", mine, rateLimit({ windowMs: 60000, max: 10, message: "Too many key creations." }), wrap(async (req, res) => {
  const ai = req.ai; if (!ai.canSelfServe) throw httpError(403, "Your account may not create its own keys. Ask an administrator.");
  if (ai.suspended) throw httpError(403, "Your AI access is suspended.");
  const live = await M.AiApiKey.countDocuments({ userId: ai.userId, revokedAt: null });
  if (live >= ai.maxKeys) throw httpError(409, `You can hold at most ${ai.maxKeys} active keys. Revoke one first.`);
  const b = req.body || {}, am = await parseModels(b.allowedModels);
  if (am && ai.allowedModels.length && !am.every((x) => ai.allowedModels.includes(x))) throw httpError(403, "You can only choose from the models you are allowed.");
  let exp = parseExpiry(b.expiresAt); if (exp && exp.getTime() > Date.now() + 366 * 86400000) throw httpError(400, "Keys may last at most one year.");
  const out = await createKey({ user: ai, name: parseName(b.name), application: parseApp(b.application), permissions: parsePerms(b.permissions), allowedModels: am, limits: {}, expiresAt: exp, createdBy: "self:" + ai.email });   // limits always come from the account, never from the user
  await audit(req, "key.create.self", out.record.keyId, { userId: ai.userId });
  res.status(201).json({ ...out, notice: "Copy this key now. It is shown once and cannot be recovered." });
}));
router.post("/me/keys/:keyId/revoke", mine, wrap(async (req, res) => {
  const k = await M.AiApiKey.findOneAndUpdate({ keyId: String(req.params.keyId), userId: req.ai.userId }, { $set: { revokedAt: new Date(), enabled: false } }, { returnDocument: "after" }).lean();   // userId in the filter: someone else's key is simply "not found"
  if (!k) throw httpError(404, "No such key.");
  await audit(req, "key.revoke.self", k.keyId, { userId: k.userId }); res.json({ key: publicKey(k) });
}));
router.get("/me/usage", mine, wrap(async (req, res) => {
  const d = days(req), match = { userId: req.ai.userId };
  const [s, byModel, byKey, byApp] = await Promise.all([series(match, d), groupBy(match, "model", d), groupBy(match, "keyId", d), groupBy(match, "application", d)]);
  res.json({ days: d, series: s, byModel, byKey, byApp });
}));
router.get("/me/requests", mine, wrap(async (req, res) => {
  const q = { userId: req.ai.userId }; if (req.query.before && !isNaN(new Date(req.query.before))) q.createdAt = { $lt: new Date(req.query.before) };
  res.json({ requests: (await M.AiRequest.find(q).sort({ createdAt: -1 }).limit(pageLimit(req)).lean()).map(reqRow) });
}));
router.get("/me/models", mine, wrap(async (req, res) => {
  const settings = await settingsLib.getSettings(), names = req.ai.allowedModels.length ? req.ai.allowedModels : [settings.defaultModel];
  res.json({ models: (await M.AiModel.find({ name: { $in: names }, enabled: true }).lean()).map((m) => ({ name: m.name, label: m.label, contextLength: m.contextLength, default: m.name === settings.defaultModel })) });
}));
/** Connection test: status of the service and of this account; `inference:true` also runs one tiny real request (counted to the user, once per 30 s). */
const lastTest = new Map();
router.post("/me/test", mine, wrap(async (req, res) => {
  const [gw, oll, keys, settings] = await Promise.all([gatewayState(), ollamaState(), M.AiApiKey.countDocuments({ userId: req.ai.userId, revokedAt: null, enabled: true }), settingsLib.getSettings()]);
  const model = req.ai.allowedModels[0] || settings.defaultModel;
  const out = { gateway: gw.online ? "online" : "offline", ollama: oll.reachable ? "online" : "offline", modelInstalled: oll.installed.some((m) => m.name === model), model, activeKeys: keys, suspended: req.ai.suspended, inference: null };
  if (req.body && req.body.inference === true) {
    const last = lastTest.get(req.ai.userId) || 0;
    if (Date.now() - last < 30000) throw httpError(429, "Wait 30 seconds between inference tests.");
    if (!out.modelInstalled || req.ai.suspended) { out.inference = { ok: false, error: "Model unavailable or account suspended." }; return res.json(out); }
    if (gw.online && gw.queue && (gw.queue.active > 0 || gw.queue.waiting > 0)) throw httpError(409, "The service is busy; try again shortly.");
    lastTest.set(req.ai.userId, Date.now());
    const ctx = { requestId: "req_test_" + Date.now().toString(36), userId: req.ai.userId, keyId: "console", application: "stashr-dashboard", model, endpoint: "POST /api/ai-infra/me/test", ip: clientIp(req) };
    const t0 = Date.now(); const rsv = await acct.reserve(ctx, req.ai, null);
    if (!rsv.ok) { out.inference = { ok: false, error: `Your ${rsv.window} limit has been reached.` }; return res.json(out); }
    try { const r = await ollama.chat({ model, messages: [{ role: "user", content: "Reply with exactly: ok" }], params: { max_tokens: 8, temperature: 0 }, settings });
      await acct.settle(ctx, { success: true, status: 200, inputTokens: r.inputTokens, outputTokens: r.outputTokens, tokensEstimated: !r.exact, latencyMs: Date.now() - t0 }); out.inference = { ok: true, latencyMs: Date.now() - t0, reply: r.text.slice(0, 40) }; }
    catch (e) { await acct.settle(ctx, { success: false, status: 502, errorCategory: e.code || "failed", latencyMs: Date.now() - t0 }); out.inference = { ok: false, error: "The model did not answer." }; }
  }
  res.json(out);
}));

module.exports = router;

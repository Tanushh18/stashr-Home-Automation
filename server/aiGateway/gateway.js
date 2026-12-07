/*
 * Stashr AI Gateway: the public, authenticated, OpenAI-compatible API (/v1). It runs as its own process (standalone.js) and talks to
 * Ollama on loopback. Admin and per-user management is NOT here; it lives in the Stashr API (router/aiInfra.js) behind Stashr login.
 */
const crypto = require("node:crypto");
const express = require("express");
const mongoose = require("mongoose");
const { AiApiKey, AiUser, AiModel, AiConversation, AiUsage, AiSetting } = require("./models");
const { hashKey, verifyKey, FORMAT, attemptDigest, readBearer } = require("./lib/keys");
const { getSettings } = require("./lib/settings");
const ollama = require("./lib/ollama");
const groq = require("./lib/groq");
const prompts = require("./lib/prompts");
const acct = require("./lib/accounting");
const InferenceQueue = require("./lib/queue");
const routing = require("./lib/routing");
const { isProtected } = require("./lib/protected");
const warm = require("./lib/warm");

const queue = new InferenceQueue();
const VERSION = "1.0.0";

const fail = (res, status, code, message, type) => res.status(status).json({ error: { message, type: type || (status >= 500 ? "server_error" : "invalid_request_error"), code } });

/* ---------- brute-force guard (per client IP) and per-key / per-user request-rate windows, in memory ---------- */
const authFails = new Map();
const windows = new Map();
const sweep = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of authFails) if (v.reset <= now) authFails.delete(k);
  for (const [k, v] of windows) { while (v.length && v[0] <= now - 60000) v.shift(); if (!v.length) windows.delete(k); }
}, 30000);
sweep.unref();
const FAIL_WINDOW = 15 * 60 * 1000;
const blockedFor = (ip, limit) => { const e = authFails.get(ip); return e && e.reset > Date.now() && e.count >= limit ? Math.ceil((e.reset - Date.now()) / 1000) : 0; };
const noteFail = (ip) => { const now = Date.now(); let e = authFails.get(ip); if (!e || e.reset <= now) { e = { count: 0, reset: now + FAIL_WINDOW }; authFails.set(ip, e); } e.count++; };

/** Sliding one-minute window. Returns 0 when allowed, otherwise seconds to wait. */
function hitWindow(id, limit) {
  if (!limit) return 0;
  const now = Date.now(); let w = windows.get(id); if (!w) { w = []; windows.set(id, w); }
  while (w.length && w[0] <= now - 60000) w.shift();
  if (w.length >= limit) return Math.max(1, Math.ceil((w[0] + 60000 - now) / 1000));
  w.push(now); return 0;
}

const dbUp = () => mongoose.connection.readyState === 1;

/* ---------- authentication ---------- */
async function authenticate(req, res, next) {
  req.requestId = "req_" + crypto.randomBytes(8).toString("hex");
  res.set("X-Request-Id", req.requestId);
  res.set("Cache-Control", "no-store");
  const ctx = { requestId: req.requestId, ip: req.ip || "", endpoint: req.method + " " + req.path };
  req.ctx = ctx;
  if (!dbUp()) return fail(res, 503, "service_unavailable", "The service is temporarily unavailable.");
  try {
    const settings = await getSettings();
    const wait = blockedFor(ctx.ip, settings.authFailLimit);
    if (wait) { res.set("Retry-After", String(wait)); return fail(res, 429, "too_many_auth_failures", "Too many failed attempts. Try again later.", "rate_limit_error"); }
    const token = readBearer(req);
    const reject = async (status, code, message, key) => {
      noteFail(ctx.ip);
      await acct.logOnly({ ...ctx, userId: key ? key.userId : "", keyId: key ? key.keyId : "" }, { status, errorCategory: "auth", attempt: token ? attemptDigest(token) : "", provider: "none" });
      return fail(res, status, code, message, "authentication_error");
    };
    if (!token || !FORMAT.test(token)) return reject(401, "invalid_api_key", "Invalid or missing API key. Send 'Authorization: Bearer sk-stashr_...'.");
    const key = await AiApiKey.findOne({ hash: hashKey(token) }).lean();
    if (!key || !verifyKey(token, key.hash)) return reject(401, "invalid_api_key", "Invalid or missing API key. Send 'Authorization: Bearer sk-stashr_...'.");
    if (key.revokedAt || !key.enabled) return reject(401, key.revokedAt ? "api_key_revoked" : "api_key_disabled", key.revokedAt ? "This API key has been revoked." : "This API key is disabled.", key);
    if (key.expiresAt && key.expiresAt <= new Date()) return reject(401, "api_key_expired", "This API key has expired.", key);
    const user = await AiUser.findOne({ userId: key.userId }).lean();
    if (!user || !user.enabled) return reject(403, "ai_access_disabled", "AI access is not enabled for this account.", key);
    if (user.suspended) return reject(403, "account_suspended", "This account's AI access is suspended.", key);
    req.ai = { key, user, settings };
    Object.assign(ctx, { userId: user.userId, keyId: key.keyId, application: key.application || "" });
    return next();
  } catch (e) { return fail(res, 503, "service_unavailable", "The service is temporarily unavailable."); }
}

const need = (perm) => (req, res, next) => req.ai.key.permissions.includes(perm) ? next() : fail(res, 403, "permission_denied", `This API key does not have the '${perm}' permission.`, "permission_error");

/* ---------- allowed models ---------- */
async function modelPolicy(user, key, settings) {
  const registered = await AiModel.find({ enabled: true }).lean();
  const byUser = user.allowedModels.length ? user.allowedModels : [settings.defaultModel];
  const byKey = key.allowedModels && key.allowedModels.length ? key.allowedModels : null;
  return registered.filter((m) => !isProtected(m.name)).filter((m) => byUser.includes(m.name) && (!byKey || byKey.includes(m.name)));
}

/* ---------- request validation ---------- */
function validateChat(body, settings) {
  const bad = (m) => ({ error: m });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Request body must be a JSON object.");
  if (!Array.isArray(body.messages) || !body.messages.length) return bad("'messages' must be a non-empty array.");
  if (body.messages.length > settings.maxMessages) return bad(`'messages' may hold at most ${settings.maxMessages} items.`);
  const messages = []; let chars = 0;
  for (const m of body.messages) {
    if (!m || typeof m !== "object" || !["system", "user", "assistant"].includes(m.role)) return bad("Each message needs a role of system, user or assistant.");
    let content = m.content;
    if (Array.isArray(content)) { if (!content.every((p) => p && p.type === "text" && typeof p.text === "string")) return bad("Only text content parts are supported."); content = content.map((p) => p.text).join("\n"); }
    if (typeof content !== "string") return bad("Each message needs string content.");
    chars += content.length; messages.push({ role: m.role, content });
  }
  if (chars > settings.maxInputChars) return bad(`Messages are too long (limit ${settings.maxInputChars} characters).`);
  if (!messages.some((m) => m.role === "user")) return bad("At least one user message is required.");
  const params = {};
  const num = (name, lo, hi) => { if (body[name] === undefined || body[name] === null) return null; const n = Number(body[name]); if (typeof body[name] !== "number" || !Number.isFinite(n) || n < lo || n > hi) return `'${name}' must be a number between ${lo} and ${hi}.`; params[name] = n; return null; };
  const e = num("temperature", 0, 2) || num("top_p", 0, 1);
  if (e) return bad(e);
  if (body.max_tokens !== undefined && body.max_tokens !== null) { const n = body.max_tokens; if (!Number.isInteger(n) || n < 1 || n > 32768) return bad("'max_tokens' must be a positive integer."); params.max_tokens = n; }
  if (body.stop !== undefined && body.stop !== null) {
    const s = Array.isArray(body.stop) ? body.stop : [body.stop];
    if (s.length > 4 || !s.every((x) => typeof x === "string" && x.length > 0 && x.length <= 64)) return bad("'stop' must be up to 4 non-empty strings.");
    params.stop = s;
  }
  if (body.stream !== undefined && typeof body.stream !== "boolean") return bad("'stream' must be a boolean.");
  if (body.n !== undefined && body.n !== 1) return bad("Only n=1 is supported.");
  if (body.model !== undefined && (typeof body.model !== "string" || body.model.length > 100)) return bad("'model' must be a string.");
  if (body.task !== undefined && !routing.TASKS.includes(body.task)) return bad("'task' must be one of: " + routing.TASKS.join(", ") + ".");
  if (body.conversation_id !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(String(body.conversation_id))) return bad("'conversation_id' must be 1-64 letters, digits, - or _.");
  return { messages, params, stream: body.stream === true, model: body.model, includeUsage: Boolean(body.stream_options && body.stream_options.include_usage), conversationId: body.conversation_id, task: body.task, profile: typeof body.prompt_profile === "string" ? body.prompt_profile.slice(0, 60) : "" };
}

const chunk = (id, created, model, delta, finish, usage) => ({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish || null }], ...(usage ? { usage } : {}) });
const usageOf = (r) => ({ prompt_tokens: r.inputTokens, completion_tokens: r.outputTokens, total_tokens: r.inputTokens + r.outputTokens });

/* ---------- POST /v1/chat/completions ---------- */
async function chatHandler(req, res) {
  const { key, user, settings } = req.ai, ctx = req.ctx, started = Date.now();
  const refuse = async (status, code, message, extra = {}, type) => { await acct.logOnly(ctx, { status, errorCategory: extra.category || code, latencyMs: Date.now() - started }); if (extra.retryAfter) res.set("Retry-After", String(extra.retryAfter)); return fail(res, status, code, message, type); };

  const v = validateChat(req.body, settings);
  if (v.error) return refuse(400, "invalid_request", v.error, { category: "validation" });

  const allowed = await modelPolicy(user, key, settings);
  const history0 = [];
  const asked = v.model || settings.defaultModel;
  let task = "";
  let registered;
  if (asked === "auto") { const r = routing.route({ allowed, messages: [...history0, ...v.messages], settings, hint: v.task }); registered = r.model; task = r.task; }
  else registered = await AiModel.findOne({ $or: [{ name: asked }, { aliases: asked }] }).lean();
  if (registered && isProtected(registered.name)) registered = null;     // Stashr's own models are never served, even if one was registered by mistake
  if (!registered || !registered.enabled) return refuse(404, "model_not_found", `The model '${asked}' does not exist.`, { category: "model" });
  const wanted = registered.name;                                  // an alias or "auto" resolves to a real model, then the normal permission check applies
  if (!allowed.some((m) => m.name === wanted)) return refuse(403, "model_not_allowed", `Your key is not allowed to use '${wanted}'.`, { category: "model" }, "permission_error");
  ctx.model = wanted;
  if (task) { res.set("X-Stashr-Task", task); } res.set("X-Stashr-Model", wanted);

  const retryRpm = hitWindow("k:" + key.keyId, key.limits.rpm) || hitWindow("u:" + user.userId, user.limits.rpm);
  if (retryRpm) return refuse(429, "rate_limit_exceeded", "Too many requests per minute. Slow down.", { category: "rate_limit", retryAfter: retryRpm }, "rate_limit_error");

  let history = [];
  if (v.conversationId) {
    if (!settings.storeConversations) return refuse(400, "conversations_disabled", "Conversation storage is not enabled.", { category: "validation" });
    const conv = await AiConversation.findOne({ userId: user.userId, conversationId: v.conversationId }).lean();   // always scoped to the caller
    history = conv ? conv.messages : [];
  }
  const sys = await prompts.resolve({ settings, user, key, selected: v.profile });
  const messages = prompts.compose(sys.text, [...history, ...v.messages]);
  const estIn = acct.estimateTokens(messages.map((m) => m.content).join(" "));
  if (estIn > settings.numCtx - 32) return refuse(400, "context_length_exceeded", `The conversation is about ${estIn} tokens; the context window is ${settings.numCtx}.`, { category: "validation" });

  const rsv = await acct.reserve(ctx, user, key);
  if (!rsv.ok) return refuse(429, "quota_exceeded", `Your ${rsv.window} limit has been reached.`, { category: "quota" }, "quota_error");

  const params = { ...v.params };
  params.max_tokens = Math.max(1, Math.min(params.max_tokens || settings.maxOutputTokens, settings.maxOutputTokens, Number.isFinite(rsv.remainingTokens) ? rsv.remainingTokens : Infinity));

  const abort = new AbortController();
  res.on("close", () => { if (!res.writableEnded) abort.abort(); });
  queue.configure({ concurrency: settings.concurrency, maxQueue: settings.maxQueue, waitTimeoutMs: settings.queueTimeoutMs });

  let slot;
  const finish = async (r) => { await acct.settle(ctx, { stream: v.stream, latencyMs: Date.now() - started, ...r }); };
  try { slot = await queue.acquire(); }
  catch (e) {
    const code = e.code === "queue_full" ? "queue_full" : e.code === "shutting_down" ? "shutting_down" : "queue_timeout";
    await finish({ success: false, status: code === "queue_full" ? 429 : 503, errorCategory: code, provider: "none" });
    res.set("Retry-After", "5");
    return fail(res, code === "queue_full" ? 429 : 503, code, code === "queue_full" ? "The server is busy. Retry shortly." : "The server is busy or restarting. Retry shortly.", code === "queue_full" ? "rate_limit_error" : "server_error");
  }

  const id = "chatcmpl-" + crypto.randomBytes(12).toString("hex"), created = Math.floor(Date.now() / 1000);
  let started_stream = false, result = null, provider = "ollama", fallback = false;
  const send = (obj) => res.write("data: " + JSON.stringify(obj) + "\n\n");
  const openStream = (streamProvider = "ollama") => { if (started_stream) return; started_stream = true; res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no", "X-Stashr-Provider": streamProvider }); res.flushHeaders && res.flushHeaders(); send(chunk(id, created, wanted, { role: "assistant", content: "" })); };

  try {
    try {
      // a small model stays loaded for good; while it answers, the bigger ones are loaded for the next question
      const small = await warm.isSmall(registered);
      if (small) warm.prewarmBigger({ allowed, settings });
      const keepAlive = registered.keepAlive || (small ? "-1" : "");
      const args = { model: wanted, messages, params, settings: keepAlive ? { ...settings, keepAlive } : settings };
      result = v.stream ? await ollama.chatStream(args, (t) => { openStream(); send(chunk(id, created, wanted, { content: t })); }, abort.signal) : await ollama.chat(args, abort.signal);
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      const localDown = ["ollama_unavailable", "model_unavailable", "timeout", "ollama_error", "model_error"].includes(e && e.code);
      const fb = localDown && !started_stream ? groq.eligible({ settings, user, key, messages }) : { ok: false };
      if (!fb.ok) throw e;
      result = await groq.chat({ messages, params, settings }, abort.signal);          // throws groq_error after the configured retries
      provider = "groq"; fallback = true;
    }
    if (!result.exact) { result.inputTokens = result.inputTokens || estIn; result.outputTokens = result.outputTokens || acct.estimateTokens(result.text); }
    const row = { success: true, status: 200, inputTokens: result.inputTokens, outputTokens: result.outputTokens, tokensEstimated: !result.exact, fallback, provider, queueMs: slot.waitedMs };
    if (v.conversationId) await AiConversation.updateOne({ userId: user.userId, conversationId: v.conversationId }, { $set: { messages: [...history, ...v.messages.filter((m) => m.role !== "system"), { role: "assistant", content: result.text }].slice(-40), updatedAt: new Date() } }, { upsert: true }).catch(() => {});
    if (!res.headersSent) res.set("X-Stashr-Provider", provider);   // a stream announces its provider (always the local model) when it opens
    if (v.stream) {
      if (!started_stream) { openStream(provider); send(chunk(id, created, wanted, { content: result.text })); }
      send(chunk(id, created, wanted, {}, result.finish));
      if (v.includeUsage) send({ id, object: "chat.completion.chunk", created, model: wanted, choices: [], usage: usageOf(result) });
      res.write("data: [DONE]\n\n"); res.end();
    } else {
      res.json({ id, object: "chat.completion", created, model: wanted, choices: [{ index: 0, message: { role: "assistant", content: result.text }, finish_reason: result.finish }], usage: { ...usageOf(result), ...(result.exact ? {} : { estimated: true }) } });
    }
    await finish(row);
  } catch (e) {
    const aborted = e && e.name === "AbortError";
    const category = aborted ? "client_aborted" : (e && e.code) || "internal";
    const status = aborted ? 499 : category === "model_unavailable" ? 503 : category === "timeout" ? 504 : 502;
    await finish({ success: false, status, errorCategory: category, provider: fallback ? "groq" : "ollama", fallback, queueMs: slot.waitedMs });
    if (res.writableEnded || res.destroyed) { /* nothing more to say */ }
    else if (started_stream) { send({ error: { message: "The response was interrupted.", type: "server_error", code: category } }); res.write("data: [DONE]\n\n"); res.end(); }
    else {
      const msg = category === "model_unavailable" ? "The model is not available right now." : category === "timeout" ? "The model took too long to answer." : "The AI backend is unavailable right now.";
      fail(res, status, category === "ollama_unavailable" || category === "ollama_error" ? "backend_unavailable" : category, msg);
    }
  } finally { slot.release(); }
}

/* ---------- assembling the app ---------- */
function createGatewayApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");                    // Caddy is on the same machine; req.ip is the real client
  if (process.env.AI_GATEWAY_LOG !== "off") app.use((req, res, next) => {      // structured access log: no headers, no bodies, no credentials
    const t = Date.now();
    res.on("finish", () => console.log(JSON.stringify({ level: "info", msg: "request", id: res.getHeader("X-Request-Id") || "", method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - t })));
    next();
  });
  app.use((req, res, next) => { res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" }); next(); });

  const parsers = new Map();
  app.use(async (req, res, next) => {
    if (!["POST", "PUT", "PATCH"].includes(req.method)) return next();
    let kb = 256; try { kb = (await getSettings()).maxBodyKb; } catch { /* default */ }
    let p = parsers.get(kb); if (!p) { p = express.json({ limit: kb + "kb" }); parsers.set(kb, p); }
    if (!/application\/json/i.test(req.headers["content-type"] || "")) return fail(res, 415, "unsupported_media_type", "Send Content-Type: application/json.");
    p(req, res, next);
  });

  const v1 = express.Router();
  v1.get("/health", async (req, res) => {
    let reachable = false; try { await ollama.listModels(); reachable = true; } catch { /* offline */ }
    const ok = dbUp() && reachable;
    res.status(ok ? 200 : 503).set("Cache-Control", "no-store").json({ status: ok ? "ok" : dbUp() || reachable ? "degraded" : "down", ollama: reachable ? "up" : "down", database: dbUp() ? "up" : "down", queue: { active: queue.stats.active, waiting: queue.stats.waiting }, version: VERSION, time: new Date().toISOString() });
  });

  v1.get("/models", authenticate, need("models"), async (req, res) => {
    const { key, user, settings } = req.ai;
    let installed = null; try { installed = new Set((await ollama.listModels()).map((m) => m.name)); } catch { /* unknown */ }
    const list = await modelPolicy(user, key, settings);
    res.json({ object: "list", data: list.map((m) => ({ id: m.name, object: "model", created: Math.floor(new Date(m.createdAt).getTime() / 1000), owned_by: "stashr", context_length: m.contextLength, default: m.name === settings.defaultModel, available: installed ? installed.has(m.name) : null })) });
  });

  v1.get("/usage", authenticate, need("usage"), async (req, res) => {
    const { key, user } = req.ai; const d = acct.dayOf(), m = acct.monthStart();
    const lim = acct.limitsFor(user, key);
    const t = await acct.totals(user.userId, key.keyId);
    const left = (limit, used) => (limit ? Math.max(0, limit - used) : null);
    const byModel = await AiUsage.aggregate([{ $match: { userId: user.userId, day: { $gte: m } } }, { $group: { _id: "$model", requests: { $sum: "$requests" }, input_tokens: { $sum: "$inputTokens" }, output_tokens: { $sum: "$outputTokens" } } }, { $sort: { requests: -1 } }]);
    res.json({ object: "usage", day: d, month: m.slice(0, 7), today: { requests: t.user.day.requests, tokens: t.user.day.tokens }, this_month: { requests: t.user.month.requests, tokens: t.user.month.tokens },
      this_key: { today: t.key.day, this_month: t.key.month }, limits: lim, remaining: { requests_today: left(lim.dailyRequests, t.user.day.requests), requests_month: left(lim.monthlyRequests, t.user.month.requests), tokens_today: left(lim.dailyTokens, t.user.day.tokens), tokens_month: left(lim.monthlyTokens, t.user.month.tokens) },
      by_model: byModel.map((x) => ({ model: x._id, requests: x.requests, input_tokens: x.input_tokens, output_tokens: x.output_tokens })) });
  });

  v1.get("/account", authenticate, need("account"), async (req, res) => {
    const { key, user, settings } = req.ai;
    const models = await modelPolicy(user, key, settings);
    res.json({ object: "account", user_id: user.userId, name: user.name, suspended: false, models: models.map((m) => m.name), limits: acct.limitsFor(user, key),
      key: { id: key.keyId, name: key.name, application: key.application, permissions: key.permissions, expires_at: key.expiresAt, created_at: key.createdAt, last_used_at: key.lastUsedAt }, conversations_enabled: settings.storeConversations });
  });

  v1.post("/chat/completions", authenticate, need("chat"), chatHandler);

  v1.post("/chat/reset", authenticate, need("chat"), async (req, res) => {
    if (!req.ai.settings.storeConversations) return fail(res, 400, "conversations_disabled", "Conversation storage is not enabled.");
    const id = req.body && req.body.conversation_id;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(id || ""))) return fail(res, 400, "invalid_request", "'conversation_id' is required.");
    const r = await AiConversation.deleteOne({ userId: req.ai.user.userId, conversationId: String(id) });   // only ever the caller's own
    res.json({ object: "chat.reset", conversation_id: id, reset: r.deletedCount > 0 });
  });

  app.use("/v1", v1);
  app.use((req, res) => fail(res, 404, "not_found", "Unknown endpoint."));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === "entity.too.large") return fail(res, 413, "request_too_large", "Request body is too large.");
    if (err && (err.type === "entity.parse.failed" || err instanceof SyntaxError)) return fail(res, 400, "invalid_json", "The request body is not valid JSON.");
    console.error("[ai-gateway] unhandled", err && err.message);
    if (res.headersSent) return res.end();
    return fail(res, 500, "internal_error", "Something went wrong.");
  });
  return app;
}

/* ---------- heartbeat: real gateway metrics for the Stashr overview ---------- */
function startHeartbeat(intervalMs = 10000) {
  const beat = async () => {
    if (!dbUp()) return;
    const mem = process.memoryUsage();
    await AiSetting.updateOne({ key: "heartbeat" }, { $set: { value: { at: new Date(), pid: process.pid, version: VERSION, uptimeSec: Math.round(process.uptime()), queue: queue.stats, rssMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576), blockedIps: authFails.size }, updatedAt: new Date() } }, { upsert: true }).catch(() => {});
  };
  beat();
  const t = setInterval(beat, intervalMs); t.unref();
  return () => clearInterval(t);
}

module.exports = { createGatewayApp, startHeartbeat, queue, validateChat, authFails, windows, VERSION };

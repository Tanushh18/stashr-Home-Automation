/* Usage counters (aiUsage), the per-request log (aiRequests) and quota checks. Never stores prompt/answer text or secrets. */
const { AiUsage, AiRequest, AiApiKey } = require("../models");

const dayOf = (d = new Date()) => d.toISOString().slice(0, 10);
const monthStart = (d = new Date()) => d.toISOString().slice(0, 7) + "-01";
const estimateTokens = (text) => Math.ceil(String(text || "").length / 4);

const filterFor = (day, ctx) => ({ day, userId: ctx.userId, keyId: ctx.keyId, model: ctx.model, application: ctx.application || "" });

async function sum(match) {
  const r = await AiUsage.aggregate([{ $match: match }, { $group: { _id: null, requests: { $sum: "$requests" }, tokens: { $sum: { $add: ["$inputTokens", "$outputTokens"] } } } }]);
  return r[0] || { requests: 0, tokens: 0 };
}

/** Totals used for quota decisions. */
async function totals(userId, keyId) {
  const d = dayOf(), m = monthStart();
  const [uDay, uMonth, kDay, kMonth] = await Promise.all([
    sum({ userId, day: d }), sum({ userId, day: { $gte: m } }), keyId ? sum({ keyId, day: d }) : null, keyId ? sum({ keyId, day: { $gte: m } }) : null
  ]);
  return { user: { day: uDay, month: uMonth }, key: keyId ? { day: kDay, month: kMonth } : null };
}

/** The effective limit when user and key both set one: the smaller non-zero. 0 = unlimited. */
const cap = (a, b) => (a > 0 && b > 0 ? Math.min(a, b) : a > 0 ? a : b > 0 ? b : 0);

function limitsFor(user, key) {
  const u = user.limits || {}, k = (key && key.limits) || {};
  return { rpm: cap(u.rpm, k.rpm), dailyRequests: cap(u.dailyRequests, k.dailyRequests), monthlyRequests: cap(u.monthlyRequests, k.monthlyRequests), dailyTokens: cap(u.dailyTokens, k.dailyTokens), monthlyTokens: cap(u.monthlyTokens, k.monthlyTokens) };
}

/**
 * Reserve one request against the daily/monthly request limits. The counter is incremented FIRST and checked after, so two
 * concurrent requests cannot both slip past the last remaining unit. Returns { ok } or { ok:false, window }.
 * Token limits are checked against what is already used (the answer length is unknown up front) and max_tokens is clamped by remaining().
 */
const chains = new Map();
/** Serialise reservations per user inside this process, so increment-then-check is atomic and a burst cannot reject requests that fit. */
function reserve(ctx, user, key) {
  const prev = chains.get(ctx.userId) || Promise.resolve();
  const run = prev.then(() => reserveNow(ctx, user, key), () => reserveNow(ctx, user, key));
  const tail = run.catch(() => {}); chains.set(ctx.userId, tail);
  tail.then(() => { if (chains.get(ctx.userId) === tail) chains.delete(ctx.userId); });
  return run;
}
async function reserveNow(ctx, user, key) {
  const lim = limitsFor(user, key), d = dayOf();
  await AiUsage.updateOne(filterFor(d, ctx), { $inc: { requests: 1 }, $set: { updatedAt: new Date() } }, { upsert: true });
  const t = await totals(ctx.userId, ctx.keyId);
  const over = (() => {
    if (lim.dailyRequests && (t.user.day.requests > lim.dailyRequests || (t.key && key.limits.dailyRequests && t.key.day.requests > key.limits.dailyRequests))) return "daily request";
    if (lim.monthlyRequests && t.user.month.requests > lim.monthlyRequests) return "monthly request";
    if (lim.dailyTokens && t.user.day.tokens >= lim.dailyTokens) return "daily token";
    if (lim.monthlyTokens && t.user.month.tokens >= lim.monthlyTokens) return "monthly token";
    if (key && key.limits.monthlyTokens && t.key.month.tokens >= key.limits.monthlyTokens) return "key monthly token";
    return "";
  })();
  if (over) { await AiUsage.updateOne(filterFor(d, ctx), { $inc: { requests: -1 } }); return { ok: false, window: over }; }
  const remainingTokens = [lim.dailyTokens && lim.dailyTokens - t.user.day.tokens, lim.monthlyTokens && lim.monthlyTokens - t.user.month.tokens].filter((x) => x > 0);
  return { ok: true, remainingTokens: remainingTokens.length ? Math.min(...remainingTokens) : Infinity, limits: lim, totals: t };
}

/** Settle a request that was reserved: add tokens and outcome to its counter row, and write the request log row. */
async function settle(ctx, r) {
  const inc = { success: r.success ? 1 : 0, failed: r.success ? 0 : 1, inputTokens: r.inputTokens || 0, outputTokens: r.outputTokens || 0, fallback: r.fallback ? 1 : 0, latencyMs: r.latencyMs || 0, estimatedTokenRequests: r.tokensEstimated ? 1 : 0 };
  const writes = [
    AiUsage.updateOne(filterFor(dayOf(), ctx), { $inc: inc, $set: { updatedAt: new Date() } }, { upsert: true }),
    AiRequest.create(logRow(ctx, r))
  ];
  if (ctx.keyId && ctx.keyId !== "console") writes.push(AiApiKey.updateOne({ keyId: ctx.keyId }, { $set: { lastUsedAt: new Date() } }));
  await Promise.allSettled(writes);
}

/** A request refused before reservation (validation, quota, auth...). Logged but not counted as usage. */
const logOnly = (ctx, r) => AiRequest.create(logRow(ctx, r)).catch(() => {});

function logRow(ctx, r) {
  const input = r.inputTokens || 0, output = r.outputTokens || 0;
  return { requestId: ctx.requestId, userId: ctx.userId || "", keyId: ctx.keyId || "", application: ctx.application || "", model: ctx.model || "", endpoint: ctx.endpoint || "", inputTokens: input, outputTokens: output, totalTokens: input + output, tokensEstimated: Boolean(r.tokensEstimated), latencyMs: r.latencyMs || 0, queueMs: r.queueMs || 0, success: Boolean(r.success), status: r.status || 0, fallback: Boolean(r.fallback), provider: r.provider || "ollama", errorCategory: r.errorCategory || "", stream: Boolean(r.stream), ip: ctx.ip || "", attempt: r.attempt || "" };
}

/** Apply the retention setting to the TTL index of aiRequests. */
async function applyRetention(days) {
  try { await AiRequest.collection.dropIndex("ttl_createdAt").catch(() => {}); await AiRequest.collection.createIndex({ createdAt: 1 }, { expireAfterSeconds: Math.max(1, days) * 86400, name: "ttl_createdAt" }); } catch { /* collection may not exist yet */ }
}

module.exports = { dayOf, monthStart, estimateTokens, totals, limitsFor, reserve, settle, logOnly, applyRetention, sum, cap };

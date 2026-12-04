/*
 * Central AI Manager API. Admin-only controls and explicitly approved training examples.
 * Ollama is only contacted over loopback; no arbitrary provider URL or shell command is accepted from a request.
 */
const express = require("express");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const mongoose = require("mongoose");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const { isAdminEmail } = require("../utils/registryDefaults");
const groqPool = require("../utils/groqPool");
const AiLearningExample = require("../models/aiLearningExample");

const router = express.Router();
const adminOnly = [authenticate, (req, res, next) => isAdminEmail(req.rootUser && req.rootUser.email) ? next() : res.status(403).json({ error: "Not allowed." })];
const GB = 1024 ** 3;
const ALLOWED_PULLS = new Set(["qwen3.5:9b", "gemma3:4b", "phi4-mini", "qwen3:4b"]);
const PULL_MIN_FREE_GB = 8;   // qwen3.5:9b is ~6.6 GB; the 6 GB RAM check below also guards the download
let pullJob = null;
let pullChild = null;

function ollamaBase() {
  const raw = String(process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
  try {
    const url = new URL(raw);
    const loopback = ["127.0.0.1", "::1", "[::1]", "localhost"].includes(url.hostname);
    if (url.protocol !== "http:" || !loopback || url.username || url.password) return "";
    return url.origin;
  } catch { return ""; }
}

async function ollamaRequest(base, endpoint, timeoutMs = 3500) {
  const response = await fetch(base + endpoint, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error("Ollama HTTP " + response.status);
  return response.json();
}

function diskFree() {
  try {
    const stat = fs.statfsSync("/");
    const free = Number(stat.bavail) * Number(stat.bsize);
    const total = Number(stat.blocks) * Number(stat.bsize);
    return { freeGb: Math.round(free / GB * 10) / 10, totalGb: Math.round(total / GB * 10) / 10 };
  } catch { return { freeGb: null, totalGb: null }; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function safeTrainingState(folder) {
  const state = readJson(path.join(os.homedir(), folder, "state.json"));
  if (!state) return { available: false };
  return {
    available: true,
    steps: Number(state.steps) || 0,
    live: state.live ? {
      agree: Number(state.live.agree) || 0,
      right: Number(state.live.right) || 0,
      of: Number(state.live.of) || 0,
      at: state.live.at || null
    } : null
  };
}

async function snapshot() {
  const disk = diskFree();
  const base = ollamaBase();
  let local = { configured: Boolean(base), reachable: false, endpoint: base ? "127.0.0.1:11434" : "Loopback-only endpoint required", models: [], loaded: [], error: "" };
  if (base) {
    const [tags, ps] = await Promise.allSettled([ollamaRequest(base, "/api/tags"), ollamaRequest(base, "/api/ps")]);
    if (tags.status === "fulfilled") {
      local.models = (tags.value.models || []).map((m) => ({
        name: String(m.name || m.model || ""),
        sizeBytes: Number(m.size) || 0,
        sizeGb: Math.round((Number(m.size) || 0) / GB * 100) / 100,
        modifiedAt: m.modified_at || null,
        family: m.details && m.details.family || "",
        parameterSize: m.details && m.details.parameter_size || "",
        quantization: m.details && m.details.quantization_level || ""
      }));
      local.reachable = true;
    } else {
      local.error = "Ollama is not responding on localhost.";
    }
    if (ps.status === "fulfilled") {
      local.loaded = (ps.value.models || []).map((m) => ({
        name: String(m.name || m.model || ""),
        sizeBytes: Number(m.size) || 0,
        sizeVramBytes: Number(m.size_vram) || 0,
        contextLength: Number(m.context_length) || null,
        expiresAt: m.expires_at || null
      }));
      local.reachable = true;
    } else if (!local.error) {
      local.error = "Ollama is reachable, but loaded-model status is unavailable.";
    }
  } else {
    local.error = "OLLAMA_URL must point to localhost; remote Ollama endpoints are intentionally blocked here.";
  }

  const pool = groqPool.snapshot();
  const services = (pool.services || []).map((s) => ({
    id: s.id, label: s.label, status: s.status,
    keyCount: Array.isArray(s.keys) ? s.keys.length : 0,
    requestsToday: Number(s.today && s.today.requests) || 0,
    tokensToday: Number(s.today && s.today.tokens) || 0,
    limits: s.limits || {}
  }));
  let examples = { pending: 0, approved: 0, rejected: 0, byScope: [] };
  try {
    const [pending, approved, rejected, byScope] = await Promise.all([
      AiLearningExample.countDocuments({ status: "pending" }),
      AiLearningExample.countDocuments({ status: "approved" }),
      AiLearningExample.countDocuments({ status: "rejected" }),
      AiLearningExample.aggregate([{ $match: { status: "approved" } }, { $group: { _id: "$scope", count: { $sum: 1 } } }])
    ]);
    examples = { pending, approved, rejected, byScope: byScope.map((x) => ({ scope: x._id, count: x.count })) };
  } catch { /* database may not be ready on a standby */ }

  return {
    generatedAt: new Date().toISOString(),
    host: { disk, freeMemoryGb: Math.round(os.freemem() / GB * 10) / 10, totalMemoryGb: Math.round(os.totalmem() / GB * 10) / 10, cpuCores: os.cpus().length },
    local,
    roles: {
      assistant: process.env.OLLAMA_MODEL || "stashr-qwen",
      jarvis: process.env.JARVIS_MODEL || "stashr-jarvis",
      jarvisThreads: Number(process.env.JARVIS_THREADS) || 4
    },
    candidates: [
      { name: "qwen3.5:9b", label: "Qwen 3.5 9B", purpose: "Primary model of the Stashr AI API", approximateDownloadGb: 6.6 },
      { name: "gemma3:4b", label: "Gemma 3 4B", purpose: "General assistant benchmark", approximateDownloadGb: 3.3 },
      { name: "phi4-mini", label: "Phi-4 Mini", purpose: "Reasoning benchmark", approximateDownloadGb: 2.5 },
      { name: "qwen3:4b", label: "Qwen3 4B", purpose: "General assistant benchmark", approximateDownloadGb: 2.5 }
    ],
    groq: { keyCount: Number(pool.envKeyCount) || 0, services },
    learning: {
      sharedExamples: examples,
      linkedin: safeTrainingState("stashr-qwen"),
      jarvis: safeTrainingState("stashr-jarvis"),
      note: "LinkedIn and Jarvis adapters and Deal Radar's structured model remain separate task-specific learning systems."
    },
    pullJob: pullJob ? { ...pullJob } : null,
    safety: { minFreeDiskGbForPull: PULL_MIN_FREE_GB, pullAllowed: disk.freeGb !== null && disk.freeGb >= PULL_MIN_FREE_GB }
  };
}

router.get("/overview", adminOnly, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try { return res.json(await snapshot()); }
  catch { return res.status(500).json({ error: "Could not read AI runtime status." }); }
});

router.post("/pull", adminOnly, rateLimit({ windowMs: 10 * 60 * 1000, max: 2, message: "Wait before starting another model download." }), async (req, res) => {
  const model = String((req.body || {}).model || "");
  if (!ALLOWED_PULLS.has(model)) return res.status(400).json({ error: "That model is not on the approved download list." });
  if (pullJob && pullJob.status === "running") return res.status(409).json({ error: "A model download is already running.", pullJob });
  const disk = diskFree();
  if (disk.freeGb === null || disk.freeGb < PULL_MIN_FREE_GB) return res.status(409).json({ error: "At least " + PULL_MIN_FREE_GB + " GB free disk space is required before a model download.", freeGb: disk.freeGb });
  if (os.freemem() < 6 * GB) return res.status(409).json({ error: "At least 6 GB available RAM is required before starting a model download." });
  const base = ollamaBase();
  if (!base) return res.status(503).json({ error: "Local Ollama is not configured on this host." });
  try {
    const tags = await ollamaRequest(base, "/api/tags");
    if ((tags.models || []).some((x) => String(x.name || x.model || "") === model)) return res.status(409).json({ error: "That model is already installed." });
  } catch { return res.status(503).json({ error: "Ollama is not responding on localhost." }); }

  pullJob = { model, status: "running", startedAt: new Date().toISOString(), finishedAt: null, exitCode: null, lines: ["Starting approved model download…"], error: "" };
  try {
    pullChild = spawn("ollama", ["pull", model], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    const append = (chunk) => {
      const rows = String(chunk || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (rows.length) pullJob.lines = [...pullJob.lines, ...rows].slice(-8);
    };
    pullChild.stdout.on("data", append);
    pullChild.stderr.on("data", append);
    pullChild.on("error", (error) => {
      if (pullJob) { pullJob.status = "failed"; pullJob.error = error.code === "ENOENT" ? "Ollama CLI was not found." : "Could not start Ollama download."; pullJob.finishedAt = new Date().toISOString(); }
      pullChild = null;
    });
    pullChild.on("close", (code) => {
      if (pullJob) {
        pullJob.exitCode = code;
        pullJob.status = code === 0 ? "completed" : "failed";
        if (code !== 0) pullJob.error = "Ollama download exited with code " + code + ".";
        pullJob.finishedAt = new Date().toISOString();
      }
      pullChild = null;
    });
    return res.status(202).json({ ok: true, pullJob });
  } catch {
    pullJob.status = "failed";
    pullJob.error = "Could not start the Ollama download.";
    pullJob.finishedAt = new Date().toISOString();
    pullChild = null;
    return res.status(500).json({ error: pullJob.error });
  }
});

router.post("/unload", adminOnly, rateLimit({ windowMs: 60 * 1000, max: 20, message: "Wait before unloading another model." }), async (req, res) => {
  const model = String((req.body || {}).model || "").trim();
  if (!/^[A-Za-z0-9._:-]{1,100}$/.test(model)) return res.status(400).json({ error: "Invalid model name." });
  const base = ollamaBase();
  if (!base) return res.status(503).json({ error: "Local Ollama is not configured on this host." });
  try {
    const tags = await ollamaRequest(base, "/api/tags");
    const installed = (tags.models || []).some((x) => String(x.name || x.model || "") === model);
    if (!installed) return res.status(404).json({ error: "That model is not installed." });
    const response = await fetch(base + "/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt: "", stream: false, keep_alive: 0 }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return res.status(502).json({ error: "Ollama could not unload that model." });
    return res.json({ ok: true, model, unloaded: true });
  } catch {
    return res.status(503).json({ error: "Could not contact Ollama on localhost." });
  }
});

router.get("/examples", adminOnly, async (req, res) => {
  try {
    const rows = await AiLearningExample.find({}).sort({ createdAt: -1 }).limit(50).select("scope prompt target source provider model status consent sanitized submittedByEmail createdAt reviewedBy reviewedAt").lean();
    return res.json({ examples: rows });
  } catch { return res.status(500).json({ error: "Could not read the approved-learning queue." }); }
});

const secretLike = (text) => /(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16}|mongodb(?:\+srv)?:\/\/[^\s:@/]+:[^\s@]+@|Bearer\s+[A-Za-z0-9._~-]{24,})/i.test(text);

router.post("/examples/teach", adminOnly, rateLimit({ windowMs: 60 * 1000, max: 10, message: "Too many teacher requests." }), async (req, res) => {
  const b = req.body || {};
  const scope = String(b.scope || "");
  const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
  if (!["stashr", "dealradar", "general"].includes(scope)) return res.status(400).json({ error: "Choose a valid training scope." });
  if (prompt.length < 5 || prompt.length > 4000) return res.status(400).json({ error: "Prompt must be between 5 and 4,000 characters." });
  if (b.consent !== true || b.sanitized !== true) return res.status(400).json({ error: "Confirm the prompt is sanitized and approved to send to Groq." });
  if (/(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16}|mongodb(?:\+srv)?:\/\/[^\s:@/]+:[^\s@]+@|Bearer\s+[A-Za-z0-9._~-]{24,})/i.test(prompt)) return res.status(400).json({ error: "This prompt resembles a credential or secret. Remove it before sending." });
  try {
    const ai = require("../utils/aiAssistant");
    const system = "You are a careful teacher model helping prepare an example for a private application-specific AI dataset. Answer accurately, do not invent facts, state uncertainty, and never request or reveal passwords, credentials, or private personal information. Return only the proposed answer.";
    const result = await ai.complete(system, prompt, { only: "groq", prefer: "groq", consumer: "assistant", maxTokens: 700 });
    if (!result || !result.text) return res.status(503).json({ error: "Groq is unavailable for the Assistant service. Check Groq Pool assignments and daily limits." });
    return res.json({ provider: "groq", model: process.env.GROQ_MODEL || "configured Groq model", draft: result.text.slice(0, 6000) });
  } catch {
    return res.status(502).json({ error: "Groq could not draft an answer right now." });
  }
});

router.post("/examples", adminOnly, rateLimit({ windowMs: 60 * 1000, max: 20, message: "Too many examples." }), async (req, res) => {
  const b = req.body || {};
  const scope = String(b.scope || "");
  const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
  const target = typeof b.target === "string" ? b.target.trim() : "";
  if (!["stashr", "dealradar", "general"].includes(scope)) return res.status(400).json({ error: "Choose a valid training scope." });
  if (prompt.length < 5 || prompt.length > 4000 || target.length < 2 || target.length > 6000) return res.status(400).json({ error: "Prompt or target answer is too short or too long." });
  if (b.consent !== true || b.sanitized !== true) return res.status(400).json({ error: "Confirm that this example is sanitized and explicitly approved for training." });
  if (secretLike(prompt) || secretLike(target)) return res.status(400).json({ error: "This example resembles a credential or secret. Remove it before submitting." });
  try {
    const row = await AiLearningExample.create({
      scope, prompt, target, source: b.source === "groq-teacher" ? "groq-teacher" : "manual", provider: b.source === "groq-teacher" ? "groq" : "", model: b.source === "groq-teacher" ? String(b.model || process.env.GROQ_MODEL || "").slice(0, 120) : "", consent: true, sanitized: true, status: "pending",
      submittedBy: req.rootUser._id, submittedByEmail: String(req.rootUser.email || "").slice(0, 200)
    });
    return res.status(201).json({ ok: true, id: row._id, status: row.status });
  } catch { return res.status(500).json({ error: "Could not save the training example." }); }
});

router.patch("/examples/:id", adminOnly, rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many review actions." }), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "Invalid example ID." });
  const action = String((req.body || {}).action || "");
  if (!["approve", "reject"].includes(action)) return res.status(400).json({ error: "Choose approve or reject." });
  try {
    const row = await AiLearningExample.findByIdAndUpdate(req.params.id, {
      $set: { status: action === "approve" ? "approved" : "rejected", reviewedBy: String(req.rootUser.email || "").slice(0, 200), reviewedAt: new Date() }
    }, { new: true }).select("_id status");
    if (!row) return res.status(404).json({ error: "Example not found." });
    return res.json({ ok: true, id: row._id, status: row.status });
  } catch { return res.status(500).json({ error: "Could not review the example." }); }
});

router.get("/examples/export", adminOnly, async (req, res) => {
  try {
    res.set({ "Cache-Control": "no-store", "Content-Type": "application/x-ndjson; charset=utf-8", "Content-Disposition": 'attachment; filename="stashr-approved-ai-examples.ndjson"' });
    const cursor = AiLearningExample.find({ status: "approved", consent: true, sanitized: true }).sort({ createdAt: 1 }).select("scope prompt target source provider model").lean().cursor();
    for await (const row of cursor) res.write(JSON.stringify({ scope: row.scope, messages: [{ role: "user", content: row.prompt }, { role: "assistant", content: row.target }], source: row.source, provider: row.provider, model: row.model }) + "\n");
    return res.end();
  } catch { if (!res.headersSent) return res.status(500).json({ error: "Could not export approved examples." }); return res.end(); }
});

module.exports = router;

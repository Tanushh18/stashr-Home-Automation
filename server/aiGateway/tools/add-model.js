#!/usr/bin/env node
/*
 * Register a model installed in Ollama, run a real timed test, store the result, set its aliases and (only if the test passed and
 * --enable is given) enable it. It never makes a model the default and never touches any other model.
 *   node aiGateway/tools/add-model.js qwen2.5-coder:7b --alias code --enable
 */
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", "..", "config.env"), quiet: true });
const mongoose = require("mongoose");
const { databaseUrl } = require("../../db/connection");
const { AiModel } = require("../models");
const ollama = require("../lib/ollama");
const { getSettings, seedModels } = require("../lib/settings");
const sys = require("../lib/sysmetrics");
const { isProtected } = require("../lib/protected");

const args = process.argv.slice(2);
const name = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--alias" && args[i - 1] !== "--keep-alive");
const keepAlive = args.includes("--keep-alive") ? args[args.indexOf("--keep-alive") + 1] : undefined;
if (keepAlive !== undefined && !/^(\d{1,4}[smh]|-1|0)$/.test(keepAlive)) { console.error("--keep-alive must look like 10m, 0 or -1"); process.exit(2); }
const aliases = args.flatMap((a, i) => (args[i - 1] === "--alias" ? a.split(",") : [])).map((a) => a.trim()).filter(Boolean);
const enable = args.includes("--enable");
if (!name || !/^[A-Za-z0-9._:/-]{1,100}$/.test(name)) { console.error("usage: add-model.js <ollama-model> [--alias a,b] [--enable]"); process.exit(2); }

if (isProtected(name)) { console.error(`REFUSED ${name} belongs to a Stashr app (Jarvis / Stashr Qwen / Deal Radar) and is locked: it can never be used through the API.`); process.exit(3); }
(async () => {
  await mongoose.connect(databaseUrl()); await seedModels();
  const settings = await getSettings(true);
  const installed = (await ollama.listModels()).some((m) => m.name === name);
  if (!installed) { console.error(`FAIL ${name} is not installed in Ollama (ollama pull ${name})`); process.exit(1); }
  let m = (await AiModel.findOne({ name })) || new AiModel({ name, label: name });
  const before = sys.processRssBytes("ollama"), t0 = Date.now();
  let bench;
  try {
    const r = await ollama.chat({ model: name, messages: [{ role: "user", content: "Reply with exactly: ready" }], params: { max_tokens: 16, temperature: 0 }, settings });
    const tps = r.timings.evalMs > 0 ? Math.round(r.outputTokens / (r.timings.evalMs / 1000) * 10) / 10 : null, after = sys.processRssBytes("ollama");
    bench = { ok: true, at: new Date(), arch: process.arch, totalMs: Date.now() - t0, loadMs: r.timings.loadMs, inputTokens: r.inputTokens, outputTokens: r.outputTokens, tokensPerSec: tps, exactTokens: r.exact, ollamaRssGbBefore: before && Math.round(before / 1024 ** 3 * 100) / 100, ollamaRssGbAfter: after && Math.round(after / 1024 ** 3 * 100) / 100, numCtx: settings.numCtx, reply: r.text.slice(0, 80) };
  } catch (e) { bench = { ok: false, at: new Date(), error: e.code || "failed" }; }
  m.benchmark = bench;
  if (aliases.length) {
    const clash = await AiModel.findOne({ name: { $ne: name }, $or: [{ aliases: { $in: aliases } }, { name: { $in: aliases } }] }).lean();
    if (clash) { console.error(`FAIL alias already used by ${clash.name}`); process.exit(1); }
    m.aliases = aliases;
  }
  if (keepAlive !== undefined) m.keepAlive = keepAlive;
  if (enable && bench.ok) m.enabled = true;
  await m.save();
  console.log(`${bench.ok ? "PASS" : "FAIL"} ${name}  ${bench.ok ? `${bench.tokensPerSec} tok/s, load ${bench.loadMs} ms, ollama RAM ${bench.ollamaRssGbAfter} GB` : bench.error}  aliases=[${m.aliases}] keepAlive=${m.keepAlive || "(global)"} enabled=${m.enabled} default=${m.isDefault}`);
  await mongoose.disconnect(); process.exit(bench.ok ? 0 : 1);
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });

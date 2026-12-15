const path = require("path");
const dotenv = require("dotenv");
dotenv.config({ path: path.resolve(__dirname, "../config.env"), quiet: true });
dotenv.config({ quiet: true });
const mongoose = require("mongoose");
const { connect } = require("../db/connection");
const scheduler = require("../utils/jobs/scheduler");
const INTERVAL_MS = Math.max(15_000, Number(process.env.JOBS_WORKER_INTERVAL_MS) || 60_000);

function createWorker({ connectDatabase = connect, tick = scheduler.tickAll, isConnected = () => mongoose.connection.readyState === 1, schedule = (fn, ms) => setTimeout(fn, ms), cancel = (timer) => clearTimeout(timer), logger = console } = {}) {
  let timer = null, stopped = true, running = false;
  async function runOnce(now = Date.now()) {
    if (running) return { skipped: "previous worker tick still running" }; running = true;
    try { if (!isConnected()) await connectDatabase(); if (!isConnected()) throw new Error("MongoDB is not connected; worker will retry on the next cycle"); const result = await tick(now); logger.log("[jobs-worker] tick completed:", JSON.stringify(result)); return result; }
    catch (error) { logger.error("[jobs-worker] tick failed:", error.message); return { error: error.message }; } finally { running = false; }
  }
  function scheduleNext() { if (stopped) return; timer = schedule(async () => { timer = null; await runOnce(); scheduleNext(); }, INTERVAL_MS); if (timer && typeof timer.unref === "function") timer.unref(); }
  async function start() { if (!stopped) return; stopped = false; logger.log("[jobs-worker] starting; interval=" + INTERVAL_MS + "ms"); await runOnce(); scheduleNext(); }
  function stop() { stopped = true; if (timer) cancel(timer); timer = null; }
  return { start, stop, runOnce, get running() { return running; } };
}
if (require.main === module) {
  const worker = createWorker(); worker.start().catch((error) => { console.error("[jobs-worker] startup failed:", error.message); process.exitCode = 1; });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { console.log("[jobs-worker] " + signal + " received; stopping cleanly"); worker.stop(); mongoose.disconnect().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
}
module.exports = { createWorker, INTERVAL_MS };

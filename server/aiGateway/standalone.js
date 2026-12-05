/* The Stashr AI Gateway as its own service (systemd: stashr-ai-gateway). Shares only the MongoDB database with the Stashr API. */
const path = require("node:path");
const dotenv = require("dotenv");
dotenv.config({ path: path.join(__dirname, "..", "config.env"), quiet: true });
dotenv.config({ path: path.join(__dirname, ".env"), quiet: true });
dotenv.config({ quiet: true });

const mongoose = require("mongoose");
const { connect } = require("../db/connection");
const { createGatewayApp, startHeartbeat, queue } = require("./gateway");
const { getSettings, seedModels } = require("./lib/settings");
const { seedPrompts } = require("./lib/prompts");
const { applyRetention } = require("./lib/accounting");
const { AiRequest, AiApiKey, AiUsage, AiUser } = require("./models");

const PORT = Number(process.env.AI_GATEWAY_PORT) || 8788;
const HOST = process.env.AI_GATEWAY_HOST || "127.0.0.1";       // Caddy proxies to this; never bind publicly

(async () => {
  await connect();
  try {
    await Promise.all([AiRequest.init(), AiApiKey.init(), AiUsage.init(), AiUser.init()]);
    await seedModels(); await seedPrompts();
    await applyRetention((await getSettings(true)).retentionDays);
  } catch (e) { console.error("[ai-gateway] startup tasks failed:", e.message); }
  const app = createGatewayApp();
  const server = app.listen(PORT, HOST, () => console.log(JSON.stringify({ level: "info", msg: "ai-gateway listening", host: HOST, port: PORT })));
  const stopBeat = startHeartbeat();
  const stopWarm = require("./lib/warm").start(require("./models").AiModel);   // small models stay loaded
  let closing = false;
  const shutdown = async (sig) => {
    if (closing) return; closing = true;
    console.log(JSON.stringify({ level: "info", msg: "shutting down", signal: sig }));
    stopBeat(); stopWarm(); queue.drain(); server.close();
    await queue.idle(15000);
    await mongoose.disconnect().catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM")); process.on("SIGINT", () => shutdown("SIGINT"));
  setTimeout(() => {}, 0);
})();

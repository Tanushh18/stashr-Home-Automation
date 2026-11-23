/* The one live-specs sampler of this process (started by server.js, read by the Server Manager routes). */
const metrics = require("./systemMetrics");
const stats = require("./requestStats");
const keepBusy = require("./keepBusy");

const sampler = metrics.create({ requestTotal: () => stats.snapshot().total, extra: () => ({ keepBusy: keepBusy.status() }) });

module.exports = { start: () => sampler.start(), snapshot: () => sampler.snapshot() };

/* Real host metrics: CPU from /proc deltas, RAM, disk, and the resident memory of the ollama process. No invented numbers. */
const os = require("node:os");
const fs = require("node:fs");
const GB = 1024 ** 3;

const cpuTimes = () => os.cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.idle + t.irq; return a; }, { idle: 0, total: 0 });
async function cpuPercent(sampleMs = 400) {
  const a = cpuTimes(); await new Promise((r) => setTimeout(r, sampleMs)); const b = cpuTimes();
  const total = b.total - a.total; return total > 0 ? Math.round((1 - (b.idle - a.idle) / total) * 1000) / 10 : 0;
}

function processRssBytes(name) {
  let sum = 0, found = false;
  try {
    for (const pid of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        if (fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim() !== name) continue;
        const m = /VmRSS:\s+(\d+)\s+kB/.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"));
        if (m) { sum += Number(m[1]) * 1024; found = true; }
      } catch { /* process ended */ }
    }
  } catch { /* not Linux */ }
  return found ? sum : null;
}

function disk() {
  try { const s = fs.statfsSync("/"); const total = Number(s.blocks) * Number(s.bsize), free = Number(s.bavail) * Number(s.bsize); return { totalGb: round(total / GB), freeGb: round(free / GB), usedPercent: total ? Math.round((1 - free / total) * 1000) / 10 : null }; }
  catch { return { totalGb: null, freeGb: null, usedPercent: null }; }
}
const round = (n) => Math.round(n * 10) / 10;

async function snapshot() {
  const total = os.totalmem(), free = os.freemem(), ollama = processRssBytes("ollama");
  return {
    cpuPercent: await cpuPercent(), cpuCores: os.cpus().length, load: os.loadavg().map((x) => Math.round(x * 100) / 100),
    ram: { totalGb: round(total / GB), usedGb: round((total - free) / GB), usedPercent: Math.round((1 - free / total) * 1000) / 10 },
    disk: disk(), ollamaRssGb: ollama === null ? null : Math.round(ollama / GB * 100) / 100, ollamaRunning: ollama !== null,
    process: { rssMb: Math.round(process.memoryUsage().rss / 1048576), uptimeSec: Math.round(process.uptime()) }
  };
}
module.exports = { snapshot, processRssBytes, disk };

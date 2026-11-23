/*
 * Live specs of the machine this server runs on, for the Server Manager page. A sample every 5 seconds, the last
 * 10 minutes kept in memory (a restart resets it). Nothing personal: only counters of the machine and the process.
 *
 *   cpu        % of all cores busy (from the cpu time counters, so it matches the Oracle console)
 *   load       1 / 5 / 15 minute load average and the core count
 *   mem        machine memory used % (MemAvailable on Linux, the container limit when there is one) and this process
 *   loopMs     how long the Node event loop is late (p99 over the sample): the number that tells you the server is struggling
 *   disk       % of the disk that holds the server used
 *   net        bytes per second in and out (Linux only)
 *   reqPerMin  requests answered over the last minute
 */
const os = require("node:os");
const fs = require("node:fs");
const { monitorEventLoopDelay } = require("node:perf_hooks");

const SAMPLE_MS = 5000;
const KEEP = 120;                                   // 10 minutes
const DISK_EVERY = 6;                               // the disk is read every 30 seconds

const round = (v, n = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : null);

/** CPU busy % between two os.cpus() readings. Pure. */
function cpuPercent(prev, cur) {
    let idle = 0, total = 0;
    for (let i = 0; i < cur.length; i++) {
        const a = prev[i] ? prev[i].times : null, b = cur[i].times;
        if (!a) continue;
        const di = b.idle - a.idle, dt = (b.user - a.user) + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq) + di;
        idle += di; total += dt;
    }
    return total > 0 ? round(((total - idle) / total) * 100) : null;
}

/** Total bytes received and sent on the real network interfaces from the text of /proc/net/dev. Pure. */
function parseNetDev(text) {
    let rx = 0, tx = 0;
    for (const line of String(text || "").split("\n").slice(2)) {
        const [name, rest] = line.split(":");
        if (!rest || /^\s*(lo|docker|veth|br-)/.test(name)) continue;
        const f = rest.trim().split(/\s+/).map(Number);
        if (f.length >= 9) { rx += f[0] || 0; tx += f[8] || 0; }
    }
    return { rx, tx };
}

const readFile = (p) => { try { return fs.readFileSync(p, "utf8"); } catch (e) { return ""; } };

/** Machine memory in MB: { totalMb, usedMb, pct }. MemAvailable (what can really be used) and a container limit when set. */
function memory() {
    let total = os.totalmem(), avail = os.freemem();
    const meminfo = readFile("/proc/meminfo");
    const m = /MemAvailable:\s+(\d+) kB/.exec(meminfo);
    if (m) avail = Number(m[1]) * 1024;
    const limit = Number(readFile("/sys/fs/cgroup/memory.max").trim());       // a container (Render): its own ceiling
    const used = Number(readFile("/sys/fs/cgroup/memory.current").trim());
    if (Number.isFinite(limit) && limit > 0 && limit < total && Number.isFinite(used) && used > 0) { total = limit; avail = Math.max(0, limit - used); }
    const usedBytes = total - avail;
    return { totalMb: Math.round(total / 1048576), usedMb: Math.round(usedBytes / 1048576), pct: round((usedBytes / total) * 100) };
}

function create({ requestTotal = () => 0, extra = () => ({}), now = () => Date.now() } = {}) {
    const history = [];
    let prevCpu = os.cpus(), prevProc = process.cpuUsage(), prevAt = now(), prevNet = parseNetDev(readFile("/proc/net/dev")), prevReqs = [];
    let disk = null, tick = 0, timer = null;
    const loop = monitorEventLoopDelay({ resolution: 20 });

    const readDisk = () => new Promise((resolve) => {
        if (typeof fs.statfs !== "function") return resolve(disk);
        fs.statfs(process.cwd(), (err, s) => {
            if (err || !s || !s.blocks) return resolve(disk);
            const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
            resolve({ totalGb: round(total / 1073741824), usedGb: round((total - free) / 1073741824), pct: round(((total - free) / total) * 100) });
        });
    });

    async function sample() {
        const t = now(), dtSec = Math.max(0.001, (t - prevAt) / 1000);
        const cpus = os.cpus(), cpu = cpuPercent(prevCpu, cpus);
        const proc = process.cpuUsage(), procCpu = round(((proc.user - prevProc.user + proc.system - prevProc.system) / 1000 / (dtSec * 1000 * cpus.length)) * 100);
        const net = parseNetDev(readFile("/proc/net/dev"));
        const reqs = requestTotal();
        prevReqs.push({ t, n: reqs }); while (prevReqs.length && t - prevReqs[0].t > 60000) prevReqs.shift();
        const reqPerMin = prevReqs.length > 1 ? Math.round(((reqs - prevReqs[0].n) / Math.max(1, (t - prevReqs[0].t) / 1000)) * 60) : 0;
        if (tick++ % DISK_EVERY === 0) disk = await readDisk();
        const mem = process.memoryUsage();
        const row = {
            t, cpu, procCpu, load: os.loadavg().map((x) => round(x, 2)), cores: cpus.length,
            mem: memory(), proc: { rssMb: round(mem.rss / 1048576), heapMb: round(mem.heapUsed / 1048576) },
            loopMs: round(loop.percentile(99) / 1e6), loopMeanMs: round(loop.mean / 1e6),
            disk, netIn: Math.max(0, Math.round((net.rx - prevNet.rx) / dtSec)), netOut: Math.max(0, Math.round((net.tx - prevNet.tx) / dtSec)),
            reqPerMin, ...extra()
        };
        loop.reset(); prevCpu = cpus; prevProc = proc; prevAt = t; prevNet = net;
        history.push(row); if (history.length > KEEP) history.shift();
        return row;
    }

    function start() {
        if (timer) return;
        loop.enable();
        void sample();
        timer = setInterval(() => { void sample().catch(() => {}); }, SAMPLE_MS);
        timer.unref();
    }
    function stop() { if (timer) clearInterval(timer); timer = null; loop.disable(); }

    return {
        start, stop, sample,
        snapshot: () => ({ intervalSec: SAMPLE_MS / 1000, machine: { platform: os.platform(), arch: os.arch(), cpuModel: (os.cpus()[0] || {}).model || "", cores: os.cpus().length, node: process.version }, now: history[history.length - 1] || null, history: history.slice() })
    };
}

module.exports = { create, cpuPercent, parseNetDev, memory, SAMPLE_MS, KEEP };

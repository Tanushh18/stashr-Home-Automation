/*
 * Keeps an Oracle Cloud Always Free VM above the idle-reclamation thresholds, from inside the Stashr server.
 *
 * Oracle reclaims a free VM when, over 7 days, ALL of CPU (95th percentile), network and (ARM / A1 only) memory stay
 * below 20 %. Keeping one of them up is enough:
 *   - CPU: every hour a worker thread at the lowest priority (nice 19) keeps one core busy for KEEP_BUSY_MINUTES
 *     (10). The server's own work always wins the CPU. On 4 cores that is ~17 % of samples above 20 %.
 *   - Memory (ARM only): holds KEEP_BUSY_MEM_PERCENT (25) of RAM, touched every 5 minutes so it counts as used.
 *
 * Both step aside the moment real work arrives: every 5 s the machine's normal-priority CPU use is read (the burst's own
 * low-priority time is not counted). When it stays above KEEP_BUSY_YIELD_PCT (25 % of all cores) for two readings in a row
 * (a Jarvis answer from the in-house model, an install, a busy minute of requests...), the running burst is stopped and the
 * held RAM is given back at once. The RAM is also given back when less than KEEP_BUSY_MIN_FREE_MB (1024) is available.
 * After that nothing is started again until the machine has been quiet for KEEP_BUSY_QUIET_MIN (5) minutes: the RAM comes
 * back at the next 5-minute check, a burst that was due is retried every 5 minutes (up to 6 times, then skipped for that hour).
 * The real work itself counts as use for Oracle, so a skipped burst costs nothing.
 *
 * On by itself on a production server that is not on Render (the Oracle VM). KEEP_BUSY=1 forces it on, KEEP_BUSY=0 off.
 */
const os = require("os");
const { Worker } = require("worker_threads");

const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v !== undefined ? Number(v) : d);

function shouldRun(env = process.env) {
    if (env.KEEP_BUSY === "0") return false;
    if (env.KEEP_BUSY === "1") return true;
    return env.NODE_ENV === "production" && !env.RENDER && !env.RENDER_EXTERNAL_URL;
}

// Runs in the worker: lowest priority for this thread, then a busy loop for the given milliseconds.
const BURN_SRC = `
const { workerData } = require("worker_threads");
try { require("os").setPriority(19); } catch (e) {}
const end = Date.now() + workerData.ms;
let x = 0;
while (Date.now() < end) { for (let i = 0; i < 100000; i++) x = (x * 1103515245 + 12345) & 0x7fffffff; }
`;

/** One burst in a worker thread. The promise resolves when it ends and has .cancel() to stop it at once. */
function burnOnce(ms) {
    let w;
    const done = new Promise((resolve) => {
        try { w = new Worker(BURN_SRC, { eval: true, workerData: { ms } }); } catch (e) { return resolve(false); }
        w.once("exit", () => resolve(true));
        w.once("error", () => resolve(false));
    });
    done.cancel = () => { if (w) w.terminate().catch(() => {}); };
    return done;
}

// A garbage collection on demand, so a released buffer really gives its RAM back now and not at some later collection.
let gcFn = null;
function forceGc() {
    try {
        if (!gcFn) {
            if (typeof global.gc === "function") gcFn = global.gc;
            else { require("v8").setFlagsFromString("--expose-gc"); gcFn = require("vm").runInNewContext("gc"); }
        }
        gcFn();
    } catch { /* the next normal collection frees it */ }
}

let held = null;
let burst = null;                       // the burst that is running now (its promise has .cancel())
let lastHotAt = 0;                      // the last time real work was using a good part of the machine

/** Gives the held RAM back at once. -> bytes released. */
function releaseMemory() {
    if (!held) return 0;
    const n = held.length;
    held = null;
    forceGc();
    return n;
}

function holdMemory({ percent, minFreeMb }) {
    const freeMb = os.freemem() / 1048576;
    if (freeMb < minFreeMb) { releaseMemory(); return 0; }
    if (!held && percent > 0) {
        const want = Math.floor((os.totalmem() * percent) / 100);
        if (os.freemem() - want < minFreeMb * 1048576) return 0;
        held = Buffer.alloc(want);
    }
    if (held) for (let i = 0; i < held.length; i += 4096) held[i] = (held[i] + 1) & 0xff;
    return held ? held.length : 0;
}

/** All cores' CPU times added up. "nice" is where the low-priority burst (and the nightly training) is counted. */
function cpuTimes() {
    const t = { busy: 0, nice: 0, idle: 0 };
    for (const c of os.cpus()) { t.busy += c.times.user + c.times.sys + c.times.irq; t.nice += c.times.nice; t.idle += c.times.idle; }
    return t;
}

/** Pure: the share of the whole machine (0..1) used by normal-priority work between two readings. Low-priority (nice) time is left out. */
function realLoadBetween(a, b) {
    const busy = b.busy - a.busy, nice = b.nice - a.nice, idle = b.idle - a.idle;
    const total = busy + nice + idle;
    return total > 0 ? busy / total : 0;
}

/** Pure: what to do with one reading. -> { streak, action }; action "cpu" = real load (stop the burst, give the RAM back),
 *  "mem" = RAM is getting short (give it back), "" = carry on. */
function judge({ load, streak, freeMb }, cfg) {
    const n = load >= cfg.yieldAt ? streak + 1 : 0;
    if (n >= cfg.hits) return { streak: n, action: "cpu" };
    if (freeMb < cfg.minFreeMb) return { streak: n, action: "mem" };
    return { streak: n, action: "" };
}

let started = false;
const info = { on: false, minutes: 0, burning: false, lastBurstAt: null, nextBurstAt: null, memPercent: 0, yielded: false, yieldReason: "", yieldedAt: null, loadPct: 0 };

/** For the Server Manager: is it on, is a burst running now, when was the last / is the next, how much RAM is held,
 *  and whether it has stepped aside for real load (and why). */
function status() { return { ...info, heldMb: held ? Math.round(held.length / 1048576) : 0 }; }

/** Stops the running burst and gives the RAM back. -> true when something was actually released. */
function yieldForLoad(reason) {
    let did = false;
    if (burst) { burst.cancel(); did = true; }
    if (releaseMemory() > 0) did = true;
    if (did) { info.yielded = true; info.yieldReason = reason; info.yieldedAt = Date.now(); }
    return did;
}

function startKeepBusy(env = process.env) {
    if (started || !shouldRun(env)) return false;
    started = true;
    const minutes = Math.min(Math.max(num(env.KEEP_BUSY_MINUTES, 10), 1), 30);
    const percent = Math.min(Math.max(num(env.KEEP_BUSY_MEM_PERCENT, 25), 0), 40);
    const minFreeMb = Math.max(num(env.KEEP_BUSY_MIN_FREE_MB, 1024), 256);
    const cfg = { yieldAt: Math.min(Math.max(num(env.KEEP_BUSY_YIELD_PCT, 25), 5), 90) / 100, hits: 2, minFreeMb };
    const quietMs = Math.max(num(env.KEEP_BUSY_QUIET_MIN, 5), 1) * 60000;
    const arm = ["arm64", "arm"].includes(process.arch);
    console.log(`[keep-busy] on: ${minutes} min of one low-priority core per hour${arm && percent ? `, holding ${percent}% of RAM` : ""}; both step aside when real work uses over ${Math.round(cfg.yieldAt * 100)}% of the CPU.`);
    info.on = true; info.minutes = minutes; info.memPercent = arm ? percent : 0;

    // Every 5 s: is real work (not our own low-priority burst) using the machine? Then step aside.
    let prev = cpuTimes(), streak = 0;
    setInterval(() => {
        const cur = cpuTimes();
        const load = realLoadBetween(prev, cur);
        prev = cur;
        info.loadPct = Math.round(load * 100);
        if (load >= cfg.yieldAt) lastHotAt = Date.now();
        const r = judge({ load, streak, freeMb: os.freemem() / 1048576 }, cfg);
        streak = r.streak;
        if (r.action) yieldForLoad(r.action === "cpu" ? "real load" : "RAM is short");
    }, 5000).unref();

    const startBurst = (attempt = 0) => {
        if (burst) return;
        if (Date.now() - lastHotAt < 60000) {            // real work right now: try again in 5 minutes, then skip this hour's burst
            if (attempt < 6) setTimeout(() => startBurst(attempt + 1), 5 * 60000).unref();
            return;
        }
        info.yielded = false; info.burning = true; info.lastBurstAt = Date.now();
        const run = burnOnce(minutes * 60000);
        burst = run;
        void run.then(() => { if (burst === run) burst = null; info.burning = false; });
    };
    const tick = () => { info.nextBurstAt = Date.now() + 3600000; startBurst(); };
    info.nextBurstAt = Date.now() + 5 * 60000;
    setTimeout(tick, 5 * 60000).unref();                 // first burst a few minutes after start, not during boot
    setInterval(tick, 3600000).unref();
    if (arm && percent > 0) {
        holdMemory({ percent, minFreeMb });
        setInterval(() => {
            if (!held && Date.now() - lastHotAt < quietMs) return;     // given back for real work: wait until it has been quiet
            if (holdMemory({ percent, minFreeMb }) > 0 && !burst) info.yielded = false;
        }, 5 * 60000).unref();
    }
    return true;
}

module.exports = { startKeepBusy, shouldRun, burnOnce, holdMemory, releaseMemory, realLoadBetween, judge, status };

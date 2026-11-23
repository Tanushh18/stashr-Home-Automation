/*
 * Keeps an Oracle Cloud Always Free VM above the idle-reclamation thresholds, from inside the Stashr server.
 *
 * Oracle reclaims a free VM when, over 7 days, ALL of CPU (95th percentile), network and (ARM / A1 only) memory stay
 * below 20 %. Keeping one of them up is enough:
 *   - CPU: every hour a worker thread at the lowest priority (nice 19) keeps one core busy for KEEP_BUSY_MINUTES
 *     (10). The server's own work always wins the CPU. On 4 cores that is ~17 % of samples above 20 %.
 *   - Memory (ARM only): holds KEEP_BUSY_MEM_PERCENT (25) of RAM, touched every 5 minutes so it counts as used,
 *     and gives it back at once when less than KEEP_BUSY_MIN_FREE_MB (1024) is available.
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

function burnOnce(ms) {
    return new Promise((resolve) => {
        let w;
        try { w = new Worker(BURN_SRC, { eval: true, workerData: { ms } }); } catch (e) { return resolve(false); }
        w.once("exit", () => resolve(true));
        w.once("error", () => resolve(false));
    });
}

let held = null;
function holdMemory({ percent, minFreeMb }) {
    const freeMb = os.freemem() / 1048576;
    if (freeMb < minFreeMb) { held = null; return 0; }
    if (!held && percent > 0) {
        const want = Math.floor((os.totalmem() * percent) / 100);
        if (os.freemem() - want < minFreeMb * 1048576) return 0;
        held = Buffer.alloc(want);
    }
    if (held) for (let i = 0; i < held.length; i += 4096) held[i] = (held[i] + 1) & 0xff;
    return held ? held.length : 0;
}

let started = false;
const info = { on: false, minutes: 0, burning: false, lastBurstAt: null, nextBurstAt: null, memPercent: 0 };

/** For the Server Manager: is it on, is a burst running now, when was the last / is the next, how much RAM is held. */
function status() { return { ...info, heldMb: held ? Math.round(held.length / 1048576) : 0 }; }

function startKeepBusy(env = process.env) {
    if (started || !shouldRun(env)) return false;
    started = true;
    const minutes = Math.min(Math.max(num(env.KEEP_BUSY_MINUTES, 10), 1), 30);
    const percent = Math.min(Math.max(num(env.KEEP_BUSY_MEM_PERCENT, 25), 0), 40);
    const minFreeMb = Math.max(num(env.KEEP_BUSY_MIN_FREE_MB, 1024), 256);
    const arm = ["arm64", "arm"].includes(process.arch);
    console.log(`[keep-busy] on: ${minutes} min of one low-priority core per hour${arm && percent ? `, holding ${percent}% of RAM` : ""}.`);
    info.on = true; info.minutes = minutes; info.memPercent = arm ? percent : 0;
    const tick = () => {
        info.burning = true; info.lastBurstAt = Date.now(); info.nextBurstAt = Date.now() + 3600000;
        void burnOnce(minutes * 60000).then(() => { info.burning = false; });
    };
    info.nextBurstAt = Date.now() + 5 * 60000;
    setTimeout(tick, 5 * 60000).unref();                 // first burst a few minutes after start, not during boot
    setInterval(tick, 3600000).unref();
    if (arm && percent > 0) {
        holdMemory({ percent, minFreeMb });
        setInterval(() => holdMemory({ percent, minFreeMb }), 5 * 60000).unref();
    }
    return true;
}

module.exports = { startKeepBusy, shouldRun, burnOnce, holdMemory, status };

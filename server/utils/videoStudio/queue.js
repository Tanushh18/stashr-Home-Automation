/*
 * The render queue: jobs live in the store, so a restart loses nothing. At most `concurrency` run at once.
 * States: QUEUED -> PROCESSING -> RENDERING -> UPLOADING -> COMPLETED | FAILED | CANCELLED
 * (RECEIVED / WAITING_FOR_INPUT / VALIDATING happen in the chat session, before a job exists.)
 */
const logger = require("./logger");

const ACTIVE = ["QUEUED", "PROCESSING", "RENDERING", "UPLOADING"];
const MAX_ATTEMPTS = 3;

function createQueue({ store, config, run, onFailed, onCancelled }) {
    const running = new Map();
    let stopped = false;
    const jobs = () => Object.values(store.state.jobs);
    const set = (job, status, extra = {}) => { Object.assign(job, extra, { status, updatedAt: Date.now() }); store.save(); };
    const active = (userId) => jobs().filter((j) => ACTIVE.includes(j.status) && (userId === undefined || String(j.userId) === String(userId))).sort((a, b) => a.createdAt - b.createdAt);
    const position = (id) => jobs().filter((j) => j.status === "QUEUED").sort((a, b) => a.createdAt - b.createdAt).findIndex((j) => j.id === id) + 1;

    async function start(job) {
        const ac = new AbortController();
        running.set(job.id, ac);
        job.attempts = (job.attempts || 0) + 1;
        set(job, "PROCESSING", { progress: 0 });
        try {
            await run(job, { signal: ac.signal, set: (status, extra) => set(job, status, extra) });
            store.state.total += 1;
            set(job, "COMPLETED", { progress: 1, finishedAt: Date.now() });
        } catch (e) {
            if (stopped) return;                       // left as it is; recover() picks it up after the restart
            if (ac.signal.aborted || e.cancelled) {
                set(job, "CANCELLED", { finishedAt: Date.now() });
                await onCancelled(job);
            } else if (e.retry !== false && job.attempts < 2) {
                logger.warn(`job ${job.id} failed, trying once more`, e);
                set(job, "QUEUED", { error: e.message });
            } else {
                logger.error(`job ${job.id} failed`, e.detail ? new Error(`${e.message} ${e.detail.slice(-600)}`) : e);
                store.state.failed += 1;
                set(job, "FAILED", { error: e.message, finishedAt: Date.now() });
                await onFailed(job);
            }
        } finally {
            running.delete(job.id);
            if (!stopped) pump();
        }
    }

    function pump() {
        if (stopped) return;
        for (const job of active().filter((j) => j.status === "QUEUED" && !running.has(j.id))) {
            if (running.size >= config.concurrency) break;
            start(job).catch((e) => logger.error(`job ${job.id}`, e));
        }
    }

    return {
        active, position, running: () => running.size,
        add(job) { job.status = "QUEUED"; job.createdAt = Date.now(); job.attempts = 0; store.state.jobs[job.id] = job; store.save(); setImmediate(pump); return job; },
        async cancel(job) {
            if (!ACTIVE.includes(job.status)) return false;
            const ac = running.get(job.id);
            if (ac) { ac.abort(); return true; }
            set(job, "CANCELLED", { finishedAt: Date.now() });
            await onCancelled(job);
            return true;
        },
        /** After a restart: unfinished jobs go back in line; one that keeps taking the app down is failed. */
        async recover() {
            for (const job of jobs().filter((j) => ACTIVE.includes(j.status) && j.status !== "QUEUED")) {
                if (job.attempts < MAX_ATTEMPTS) { set(job, "QUEUED"); continue; }
                store.state.failed += 1;
                set(job, "FAILED", { error: "Rendering was interrupted too many times.", finishedAt: Date.now() });
                await onFailed(job);
            }
            pump();
        },
        stop() { stopped = true; for (const ac of running.values()) ac.abort(); }
    };
}

module.exports = { createQueue, ACTIVE };

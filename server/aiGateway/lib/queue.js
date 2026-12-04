/* Bounded inference queue: `concurrency` run at once, up to `maxQueue` wait, the rest are refused at once (backpressure). */
class InferenceQueue {
  constructor({ concurrency = 1, maxQueue = 8, waitTimeoutMs = 60000 } = {}) {
    this.concurrency = concurrency; this.maxQueue = maxQueue; this.waitTimeoutMs = waitTimeoutMs;
    this.active = 0; this.waiting = []; this.completed = 0; this.rejected = 0; this.draining = false;
  }
  configure(o) { for (const k of ["concurrency", "maxQueue", "waitTimeoutMs"]) if (o[k] !== undefined) this[k] = o[k]; this._pump(); }
  get stats() { return { active: this.active, waiting: this.waiting.length, concurrency: this.concurrency, maxQueue: this.maxQueue, completed: this.completed, rejected: this.rejected }; }
  /** Resolves with a release() function and the ms spent waiting. Rejects with {code:"queue_full"|"queue_timeout"|"shutting_down"}. */
  acquire() {
    if (this.draining) return Promise.reject(Object.assign(new Error("shutting down"), { code: "shutting_down" }));
    if (this.active < this.concurrency && !this.waiting.length) { this.active++; return Promise.resolve({ release: this._releaser(), waitedMs: 0 }); }
    if (this.waiting.length >= this.maxQueue) { this.rejected++; return Promise.reject(Object.assign(new Error("queue full"), { code: "queue_full" })); }
    return new Promise((resolve, reject) => {
      const entry = { since: Date.now(), resolve, reject, timer: null };
      entry.timer = setTimeout(() => {
        const i = this.waiting.indexOf(entry);
        if (i >= 0) { this.waiting.splice(i, 1); this.rejected++; reject(Object.assign(new Error("queue timeout"), { code: "queue_timeout" })); }
      }, this.waitTimeoutMs);
      if (entry.timer.unref) entry.timer.unref();
      this.waiting.push(entry);
    });
  }
  _releaser() { let done = false; return () => { if (done) return; done = true; this.active--; this.completed++; this._pump(); }; }
  _pump() {
    while (this.active < this.concurrency && this.waiting.length) {
      const e = this.waiting.shift(); clearTimeout(e.timer); this.active++;
      e.resolve({ release: this._releaser(), waitedMs: Date.now() - e.since });
    }
  }
  drain() { this.draining = true; for (const e of this.waiting.splice(0)) { clearTimeout(e.timer); e.reject(Object.assign(new Error("shutting down"), { code: "shutting_down" })); } }
  async idle(timeoutMs = 10000) { const end = Date.now() + timeoutMs; while (this.active > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); }
}
module.exports = InferenceQueue;

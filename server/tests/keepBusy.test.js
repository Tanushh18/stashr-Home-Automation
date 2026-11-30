const { test } = require("node:test");
const assert = require("node:assert");
const kb = require("../utils/keepBusy");

test("keep-busy runs only on a production server that is not on Render, unless forced", () => {
    assert.strictEqual(kb.shouldRun({ NODE_ENV: "production" }), true);                         // the Oracle VM
    assert.strictEqual(kb.shouldRun({ NODE_ENV: "production", RENDER: "true" }), false);
    assert.strictEqual(kb.shouldRun({ NODE_ENV: "production", RENDER_EXTERNAL_URL: "https://x.onrender.com" }), false);
    assert.strictEqual(kb.shouldRun({ NODE_ENV: "test" }), false);
    assert.strictEqual(kb.shouldRun({ NODE_ENV: "production", KEEP_BUSY: "0" }), false);
    assert.strictEqual(kb.shouldRun({ NODE_ENV: "development", KEEP_BUSY: "1" }), true);
});

test("a burst runs in a worker thread for about the time asked and then ends", async () => {
    const t = Date.now();
    assert.strictEqual(await kb.burnOnce(300), true);
    const took = Date.now() - t;
    assert.ok(took >= 280 && took < 5000, String(took));
});

test("memory is not held when the machine would run short", () => {
    assert.strictEqual(kb.holdMemory({ percent: 25, minFreeMb: 1e9 }), 0);
});

test("a burst can be cancelled at once (real load arrived)", async () => {
    const t = Date.now();
    const run = kb.burnOnce(8000);
    setTimeout(() => run.cancel(), 150);
    assert.strictEqual(await run, true);
    assert.ok(Date.now() - t < 3000, String(Date.now() - t));
});

test("held RAM is given back at once, not at some later collection", () => {
    const before = process.memoryUsage().arrayBuffers;
    const n = kb.holdMemory({ percent: 1, minFreeMb: 1 });
    assert.ok(n > 0);
    const held = process.memoryUsage().arrayBuffers;
    assert.ok(held - before >= n * 0.9, "the buffer is allocated");
    assert.strictEqual(kb.releaseMemory(), n);
    assert.ok(held - process.memoryUsage().arrayBuffers >= n * 0.9, "and freed straight away");
    assert.strictEqual(kb.status().heldMb, 0);
    assert.strictEqual(kb.releaseMemory(), 0);                         // nothing held: nothing to do
});

test("real load is read from normal-priority CPU time only (the low-priority burst does not count)", () => {
    const a = { busy: 100, nice: 100, idle: 800 };
    assert.strictEqual(kb.realLoadBetween(a, { busy: 100, nice: 600, idle: 1300 }), 0);                 // only our own nice-19 burst ran
    assert.strictEqual(kb.realLoadBetween(a, { busy: 600, nice: 100, idle: 800 }), 1);                  // fully busy
    assert.ok(Math.abs(kb.realLoadBetween(a, { busy: 350, nice: 100, idle: 1050 }) - 0.5) < 1e-9);      // half busy
    assert.strictEqual(kb.realLoadBetween(a, a), 0);                                                    // no time passed
});

test("it steps aside after two busy readings in a row, or at once when RAM is short", () => {
    const cfg = { yieldAt: 0.25, hits: 2, minFreeMb: 1024 };
    let r = kb.judge({ load: 0.6, streak: 0, freeMb: 9000 }, cfg);
    assert.deepStrictEqual(r, { streak: 1, action: "" });                                               // one busy reading is not enough
    r = kb.judge({ load: 0.6, streak: r.streak, freeMb: 9000 }, cfg);
    assert.deepStrictEqual(r, { streak: 2, action: "cpu" });
    r = kb.judge({ load: 0.1, streak: 2, freeMb: 9000 }, cfg);
    assert.deepStrictEqual(r, { streak: 0, action: "" });                                               // calm again
    assert.deepStrictEqual(kb.judge({ load: 0.0, streak: 0, freeMb: 500 }, cfg), { streak: 0, action: "mem" });
});

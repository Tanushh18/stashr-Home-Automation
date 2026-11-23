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

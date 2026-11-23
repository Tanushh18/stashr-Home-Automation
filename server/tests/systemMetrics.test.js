const { test } = require("node:test");
const assert = require("node:assert");
const m = require("../utils/systemMetrics");

const core = (user, sys, idle) => ({ times: { user, nice: 0, sys, idle, irq: 0 } });

test("cpu % is the busy share of the time between two readings, over all cores", () => {
    const a = [core(100, 100, 800), core(100, 100, 800)];
    const b = [core(200, 150, 850), core(150, 150, 1000)];          // busy 100+50+50+50=250 of 250+50+200=500
    assert.strictEqual(m.cpuPercent(a, b), 50);
    assert.strictEqual(m.cpuPercent(a, a), null);                   // no time passed: no number, not NaN
});

test("network totals count real interfaces and skip loopback and docker", () => {
    const text = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 999999 10 0 0 0 0 0 0 999999 10 0 0 0 0 0 0
  ens3: 1000 10 0 0 0 0 0 0 2000 10 0 0 0 0 0 0
 docker0: 5000 5 0 0 0 0 0 0 5000 5 0 0 0 0 0 0
  eth1: 500 5 0 0 0 0 0 0 250 5 0 0 0 0 0 0`;
    assert.deepStrictEqual(m.parseNetDev(text), { rx: 1500, tx: 2250 });
    assert.deepStrictEqual(m.parseNetDev(""), { rx: 0, tx: 0 });
});

test("the sampler keeps only the last 10 minutes and reports the machine", async () => {
    let reqs = 0;
    const s = m.create({ requestTotal: () => reqs, extra: () => ({ keepBusy: { on: false } }) });
    for (let i = 0; i < m.KEEP + 5; i++) { reqs += 2; await s.sample(); }
    const snap = s.snapshot();
    assert.strictEqual(snap.history.length, m.KEEP);
    assert.ok(snap.now.mem.pct >= 0 && snap.now.mem.pct <= 100);
    assert.ok(snap.now.cores >= 1 && snap.machine.cores >= 1);
    assert.strictEqual(snap.now.keepBusy.on, false);
    assert.ok(snap.now.disk === null || (snap.now.disk.pct >= 0 && snap.now.disk.pct <= 100));
});

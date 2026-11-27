const test = require("node:test");
const assert = require("node:assert/strict");
const { replay } = require("../utils/modelReplay");

const place = {
    id: "off1", name: "Office", lat: 28.455206, lon: 77.071363, radiusM: 60, visits: 13, days: 3, hours: [],
    fingerprint: [{ b: "n1", f: 0.95, r: -55, sd: 5 }, { b: "n2", f: 0.9, r: -60, sd: 5 }, { b: "n3", f: 0.8, r: -65, sd: 6 }, { b: "n4", f: 0.7, r: -70, sd: 6 }],
    conn: []
};
const T0 = Date.UTC(2026, 10, 27, 5, 30);
const scan = (b) => b.map((id, i) => ({ b: id, r: -55 - i * 5 }));
const fix = (min, wifi, extra = {}) => ({ at: T0 + min * 60000, lat: 28.455206, lon: 77.071363, acc: 14, speed: null, act: "still", same: false, conn: "", wifi, ...extra });

test("every fix gets what the model thought, and nothing secret", () => {
    const out = replay([place], [fix(0, scan(["n1", "n2", "n3", "n4"])), fix(2, scan(["n1", "n2", "n3"]))]);
    assert.equal(out.rows.length, 2);
    const r = out.rows[0];
    assert.equal(r.recognised, "Office");
    assert.equal(r.state, null, "one reading is not an arrival yet");
    assert.equal(out.rows[1].state, "Office", "the second one confirms it");
    assert.ok(r.gps > 0.9 && r.wifi > 0.7 && r.distM <= 5);
    assert.deepEqual(out.events.map((e) => e.kind), ["arrive"]);
    const text = JSON.stringify(out);
    assert.ok(!text.includes("n1") && !text.includes("fingerprint"), "no network ids or fingerprints in the answer");
});

test("a stay with matching scans makes no leave", () => {
    const rows = [];
    for (let i = 0; i < 10; i++) rows.push(fix(i * 5, scan(["n1", "n2", "n3", "n4"])));
    const out = replay([place], rows);
    assert.deepEqual(out.events.map((e) => e.kind), ["arrive"]);
});

test("start says where the phone already is; the window is capped", () => {
    const out = replay([place], [fix(0, scan(["n1", "n2", "n3", "n4"]))], { start: "office" });
    assert.equal(out.rows[0].state, "Office");
    assert.deepEqual(out.events, [], "already there: no arrival");
});

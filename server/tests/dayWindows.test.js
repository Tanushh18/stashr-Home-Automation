const test = require("node:test");
const assert = require("node:assert");
const { clash } = require("../utils/dayWindows");
const li = require("../utils/linkedin");

test("the three windows may touch but never overlap", () => {
    const w = (name, from, to) => ({ name, from, to });
    assert.strictEqual(clash([w("a", "04:30", "09:00"), w("b", "09:00", "14:45"), w("c", "15:00", "20:00")]), "");
    assert.match(clash([w("a", "04:30", "09:30"), w("b", "09:01", "14:45")]), /overlap/);
    assert.match(clash([w("a", "22:00", "05:00"), w("b", "04:30", "09:00")]), /overlap/);
});

test("the gap shares the time left over the applications left, at random", () => {
    assert.strictEqual(li.browseGap(270, 30, 1, () => 0.5), 9);
    assert.strictEqual(li.browseGap(270, 30, 1, () => 0), 4.5);
    assert.strictEqual(li.browseGap(5, 30, 1, () => 0), 1);
    assert.strictEqual(li.browseGap(600, 2, 1, () => 0.5), 300);
});

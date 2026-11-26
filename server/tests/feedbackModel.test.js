const test = require("node:test");
const assert = require("node:assert/strict");
const fm = require("../utils/feedbackModel");

test("counts right and wrong taps per alert kind", () => {
    const rows = [
        { data: { label: "wrong", about: "left" } }, { data: { label: "wrong", about: "left" } },
        { data: { label: "right", about: "left" } }, { data: { label: "right", about: "presence_home" } },
        { data: { label: "maybe", about: "left" } }, { data: null }
    ];
    const s = fm.summarize(rows);
    assert.equal(s.total, 4);
    assert.equal(s.wrong, 2);
    assert.deepEqual(s.byKind.left, { n: 3, wrong: 2, wrongRate: 0.67 });
    assert.equal(s.byKind.presence_home.n, 1);
});

test("asks first only when a kind has enough taps and is mostly wrong", () => {
    const few = fm.summarize([{ data: { label: "wrong", about: "left" } }, { data: { label: "wrong", about: "left" } }]);
    assert.equal(fm.askFirst(few, "left"), false, "two taps are too few");
    const bad = fm.summarize(Array.from({ length: 4 }, () => ({ data: { label: "wrong", about: "left" } })));
    assert.equal(fm.askFirst(bad, "left"), true);
    const mixed = fm.summarize([...Array.from({ length: 3 }, () => ({ data: { label: "right", about: "left" } })), { data: { label: "wrong", about: "left" } }]);
    assert.equal(fm.askFirst(mixed, "left"), false);
    assert.equal(fm.askFirst(null, "left"), false);
});

test("lines are readable", () => {
    const s = fm.summarize([{ data: { label: "wrong", about: "left" } }]);
    assert.deepEqual(fm.lines(s), ["left: 1 of 1 marked wrong"]);
});

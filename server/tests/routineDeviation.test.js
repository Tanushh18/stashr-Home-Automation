const test = require("node:test");
const assert = require("node:assert/strict");
const rd = require("../utils/routineDeviation");

const routine = {
    weekday: { days: 8, arrive: { at: 9 * 60 + 40, spread: 10 }, leave: { at: 18 * 60 + 10, spread: 15 }, stayMin: 500 },
    weekend: { days: 1, arrive: { at: 600, spread: 5 }, leave: { at: 900, spread: 5 }, stayMin: 300 }
};

test("a normal day is not reported", () => {
    assert.deepEqual(rd.deviations(routine, { weekend: false, arriveMin: 9 * 60 + 50, leaveMin: 18 * 60 }), []);
});

test("arriving two hours late is reported", () => {
    const d = rd.deviations(routine, { weekend: false, arriveMin: 9 * 60 + 40 + 120, leaveMin: 18 * 60 });
    assert.equal(d.length, 1);
    assert.equal(d[0].what, "arrive");
    assert.equal(rd.sentence(d[0]), "arrived 2 h later than usual");
});

test("leaving early on a day with a wide spread is only reported past the limit", () => {
    assert.deepEqual(rd.deviations(routine, { weekend: false, arriveMin: 580, leaveMin: 18 * 60 - 40 }), []);
    const d = rd.deviations(routine, { weekend: false, arriveMin: 580, leaveMin: 18 * 60 - 100 });
    assert.equal(d[0].what, "leave");
    assert.match(rd.sentence(d[0]), /earlier than usual/);
});

test("a routine that is not firm yet (fewer than 5 days) never reports", () => {
    assert.deepEqual(rd.deviations(routine, { weekend: true, arriveMin: 60, leaveMin: 60 }), []);
});

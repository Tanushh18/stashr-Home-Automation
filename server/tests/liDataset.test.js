const { test } = require("node:test");
const assert = require("node:assert/strict");
const { evaluate } = require("../scripts/liEval");

test("the LinkedIn answer model knows the usual Easy Apply questions (no AI, empty bank)", async () => {
    const e = await evaluate();
    const wrong = e.misses.filter((m) => m.got !== "ASK" && m.expect !== "ASK");      // an answer that went out wrong (worse than asking)
    assert.equal(wrong.length, 0, "wrong answers:\n" + wrong.map((m) => `${m.q} -> ${m.got} (expected ${JSON.stringify(m.expect)})`).join("\n"));
    assert.ok(e.accuracy >= 0.98, `accuracy ${(e.accuracy * 100).toFixed(1)}% on ${e.total} questions; misses:\n` + e.misses.map((m) => `${m.q} -> ${m.got}`).join("\n"));
});

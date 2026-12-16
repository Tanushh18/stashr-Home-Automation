require("./fixtures/me");
const test = require("node:test");
const assert = require("node:assert");
const brain = require("../utils/liBrain");
const seed = require("../utils/liSeed");

test("no experience answer is above the total", async () => {
    const profile = { ...seed.DEFAULT_PROFILE, totalExperienceYears: 1, skillYears: { python: 2 } };
    const r = await brain.answerField({ label: "How many years of work experience do you have with Python?", kind: "number", options: [] }, { profile, bank: [], complete: async () => "2" });
    assert.strictEqual(String(r.answer), "1");
});

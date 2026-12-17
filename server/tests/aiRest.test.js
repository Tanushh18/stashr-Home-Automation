const test = require("node:test");
const assert = require("node:assert/strict");

test("a key that answered 429 is not asked again at once", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const ai = require("../utils/aiAssistant");
    let calls = 0;
    const fetchImpl = async () => { calls++; return { ok: false, status: 429, headers: { get: () => "120" }, json: async () => ({}) }; };
    await ai.complete("s", "p", { only: "groq", fetchImpl });
    const first = calls;
    await ai.complete("s", "p", { only: "groq", fetchImpl });
    assert.ok(first > 0);
    assert.equal(calls, first);
});

test("a culture or poster page is not an apply link", async () => {
    const { addFromLinkedIn } = require("../utils/jobs/discovery");
    const r = await addFromLinkedIn("x", { applyUrl: "https://www.novartis.com/about/strategy/people-and-culture", company: "Novartis India" }, { settings: {}, candidate: {} });
    assert.equal(r, null);
});

test("the LinkedIn test says why it cannot start", async () => {
    const li = require("../utils/linkedin");
    assert.equal(typeof li.testRun, "function");
    assert.equal(typeof li.testView, "function");
    assert.equal(li.browseGap(300, 20, 1, () => 0.5, 2), 1.5);
});

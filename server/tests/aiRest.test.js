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

test("orchestrator Groq: a 429 rests the key, later calls make no request", async () => {
    const orch = require("../utils/jobs/aiOrchestrator");
    let calls = 0;
    const fetchImpl = async () => { calls++; return { ok: false, status: 429, headers: { get: () => "120" }, json: async () => ({ error: { message: "rate" } }) }; };
    const keysFor = () => ["k-test-1"];
    const r1 = await orch.run("pick_option", { system: "x", input: "y", fetchImpl, keysFor, chain: ["groq"], persist: false });
    const after1 = calls;
    const r2 = await orch.run("pick_option", { system: "x", input: "y", fetchImpl, keysFor, chain: ["groq"], persist: false });
    assert.equal(r1.ok, false);
    assert.equal(r2.ok, false);
    assert.equal(after1, 1);       // one request, not one per model variant
    assert.equal(calls, 1);        // the key rests: nothing more is sent
});

test("verifyAnswers: fixed-rule questions (visa sponsorship) are not sent to the models", async () => {
    const { verifyAnswers } = require("../utils/liBrain");
    let asked = "";
    const complete = async (sys, prompt) => { asked = prompt; return [{ text: '{"bad":[]}' }]; };
    const r = await verifyAnswers([
        { label: "Will you need us to sponsor a visa for you to start work in the UK?", value: "Yes, I will need sponsorship from day 1" },
        { label: "Years of Python experience", value: "2" }
    ], {}, { complete });
    assert.equal(r.checked, true);
    assert.ok(!/sponsor/i.test(asked.split("Form:")[1]));
    assert.ok(/Python/.test(asked));
});

test("an apply-limit refusal text gives the days to wait", () => {
    const { APPLY_CAP } = require("../utils/jobs/applications");
    const m = APPLY_CAP.exec("We couldn't submit your application Please Note: we have set up limits for applications across roles. Candidates may not apply more than 5 times in any 180 day span. Please submit again once 180 days have passed since submitting your 5th most recent application.");
    assert.equal(m[1], "180");
    assert.equal(APPLY_CAP.exec("Thanks, your application was received"), null);
});

test("verifyAnswers does not send name, e-mail, phone or country fields to the models (they come straight from the profile)", async () => {
    const { verifyAnswers } = require("../utils/liBrain");
    let asked = "";
    const r = await verifyAnswers([{ label: "First Name", value: "Asha" }, { label: "Last Name", value: "Verma" }, { label: "Email", value: "a@b.co" }, { label: "Country", value: "India" }, { label: "Phone", value: "9000000000" }], {}, { complete: async (_s, p) => { asked = p; return { text: '{"bad":[1]}' }; } });
    assert.equal(r.checked, true);
    assert.deepEqual(r.bad, []);
    assert.equal(asked, "");
});

test("fact rules: sanctioned-country citizenship, future contact, work location, lawful work authorisation", () => {
    const fa = require("../utils/jobs/fieldAnswers");
    const p = { city: "Gurugram", state: "Haryana", country: "India" };
    assert.equal(fa.factAnswer({ label: "Are you currently a citizen of any of these countries: Cuba, Iran, North Korea, Syria", options: ["Yes", "No"] }, p), "No");
    assert.equal(fa.factAnswer({ label: "Would you like to be contacted about future job opportunities that match your profile?", options: ["Yes", "No"] }, p), "Yes");
    assert.equal(fa.factAnswer({ label: "What is your current work location?", options: [] }, p), "Gurugram, Haryana");
    assert.equal(fa.categoryOf({ label: "Are you currently a citizen of any of these countries: Cuba, Iran, North Korea, Syria", kind: "select", options: ["Yes", "No"] }), "general");
    assert.equal(fa.categoryOf({ label: "Are you authorized to lawfully work for Roku in the country to which you are applying?", kind: "select", options: ["Yes", "No"] }), "work_authorisation");
});

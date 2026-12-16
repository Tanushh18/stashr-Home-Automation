const test = require("node:test");
const assert = require("node:assert/strict");
const brain = require("../utils/liBrain");
const { payOf } = require("../utils/jobs/questionContext");

const schools = Array.from({ length: 120 }, (_, i) => `University ${i}`).concat("Other (School Not Listed)");

test("a school that is not in a long list takes the Other option", async () => {
    const r = await brain.answerField({ label: "Which university are you currently attending or did you last attend?", kind: "select", options: schools, required: true }, { profile: { university: "Somewhere Institute" }, bank: [] });
    assert.equal(r.answer, "Other (School Not Listed)");
});

test("the pay lines of a job are picked out for its questions", () => {
    assert.match(payOf("About us.\nSalary range: ₹8-12 LPA.\nWe like Node."), /8-12 LPA/);
    assert.equal(payOf("We pay well."), "");
});

test("a multi-select takes the options that are a known fact", async () => {
    const r = await brain.answerField({ label: "Which citizenship(s) do you currently hold? Please select all that apply", kind: "multi", options: ["Germany", "India", "Nepal"], required: true }, { profile: { nationality: "India" }, bank: [] });
    assert.equal(r.answer, "India");
});

const ask = async (label, options, profile, kind = "choice") => (await brain.answerField({ label, kind, options, required: true }, { profile, bank: [] })).answer;

test("notice limits and pay ranges are answered from your figures", async () => {
    const p = { noticePeriodDays: 15, expectedCtcAnnual: 1200000, totalExperienceYears: 1 };
    assert.equal(await ask("Is your Notice period Less than 30 days?", ["Yes", "No"], p), "Yes");
    assert.equal(await ask("Is your Notice period lesser/equal to 60 days?", ["Yes", "No"], p), "Yes");
    assert.equal(await ask("Is your notice period less than 1 week?", ["Yes", "No"], p), "No");
    assert.equal(await ask("Expected CTC?", ["less than 8 LPA", "more than 8 LPA", "less than 15 LPA", "More than 26 LPA"], p), "less than 15 LPA");
    assert.equal(await ask("what is your expected CTC?", ["Within 20 L", "20 - 28 L", "40 LPA+"], p), "Within 20 L");
    assert.equal(await ask("How many years of experience you have overall?", [], p, "number"), "1");
});

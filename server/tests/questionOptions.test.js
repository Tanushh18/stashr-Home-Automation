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

test("what the resume does not show is answered No or 0, a skill it names never", async () => {
    const p = { skillYears: { python: 1 }, totalExperienceYears: 1 };
    assert.equal(await ask("Do you have experience in Capital or Investment Banking?", ["Yes", "No"], p, "select"), "No");
    assert.equal(await ask("How many years of experience do you have in Avaloq core banking?", [], p, "number"), "0");
    assert.equal(await ask("How many Years of Experience you have into Banking Domain ?", ["0-2 yr", "2-4 yr"], p, "select"), "0-2 yr");
    assert.equal(await ask("Are you open to domestic and international travel 25% of the time?", ["Yes", "No"], p, "select"), "Yes");
    assert.equal(await ask("Were you referred to this role by a current Capco Employee?", ["Yes", "No"], p, "select"), "No");
    assert.notEqual(await ask("How many years of experience do you have with Python?", [], p, "number"), "0");
});

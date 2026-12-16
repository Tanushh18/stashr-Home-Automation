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

const test = require("node:test");
const assert = require("node:assert/strict");
const { ruleAnswer, rightOption, rangeOption, named, skillOf } = require("../utils/jobs/ruleAnswers");

const p = { city: "Gurugram", state: "Haryana", country: "India", noticePeriodDays: 15, currentCtcAnnual: 300000, expectedCtcAnnual: 800000, openToOnsite: true, willingToRelocate: true,
    degree: "B.Tech", languages: "English (professional), Hindi (native)", skillYears: { Python: 2, SQL: 2, "Power BI": 1 }, projectList: "Sales dashboard; RAG chatbot with LangChain", employers: ["Zentrix"], currentCompany: "Zentrix", currentTitle: "Data Analyst" };
const yn = ["Yes", "No"];

test("notice and joining", () => {
    assert.equal(ruleAnswer({ label: "Are you available to join within 15 days?", options: yn }, p), "Yes");
    assert.equal(ruleAnswer({ label: "Are you available to join within 7 days?", options: yn }, p), "No");
    assert.equal(ruleAnswer({ label: "Please provide your notice period", options: ["Immediate Joiner", "15 days or Less", "30 days"] }, p), "15 days or Less");
    assert.match(ruleAnswer({ label: "When are you available to start?", options: [] }, p), /15 days/);
});
test("salary range list, onsite, degree, family", () => {
    assert.equal(ruleAnswer({ label: "Current CTC", options: ["Up to 3 LPA", "3 to 6 LPA", "6 to 9 LPA"] }, p), "Up to 3 LPA");
    assert.equal(rangeOption(["Up to 3 LPA", "3 to 6 LPA", "6 to 9 LPA"], 8), "6 to 9 LPA");
    assert.equal(ruleAnswer({ label: "Are you comfortable working in an onsite setting?", options: yn }, p), "Yes");
    assert.equal(ruleAnswer({ label: "Do you hold a B.E., B.Tech., M.E., or M.Tech. degree?", options: yn }, p), "Yes");
    assert.equal(ruleAnswer({ label: "Do you have any biological, romantic, or other relationships inside talabat?", options: yn }, p), "No");
    assert.equal(ruleAnswer({ label: "Have you previously been employed at Coinbase in any capacity?", options: yn }, p), "No");
});
test("languages and city", () => {
    assert.equal(ruleAnswer({ label: "How good are your english skills?", options: ["None", "Good", "Very good"] }, p), "Very good");
    assert.equal(ruleAnswer({ label: "How good are your german skills?", options: ["None", "Good", "Very good"] }, p), "None");
    assert.equal(ruleAnswer({ label: "Are you currently residing in Jaipur, Rajasthan?", options: yn }, p), "No");
    assert.equal(ruleAnswer({ label: "Are you currently residing in Gurugram?", options: yn }, p), "Yes");
});
test("a skill the resume never names is 0 / No; one it names is left to the models", () => {
    assert.equal(ruleAnswer({ label: "How many years of work experience do you have with Construction Estimating?", kind: "number", options: [] }, p), "0");
    assert.equal(ruleAnswer({ label: "Do you have experience with Selenium WebDriver?", options: yn }, p), "No");
    assert.equal(ruleAnswer({ label: "Do you have experience with Power BI?", options: yn }, p), null);
    assert.equal(ruleAnswer({ label: "Have you built RAG pipelines with LangChain?", options: yn }, p), null);
    assert.ok(named("langchain", "rag chatbot with langchain"));
    assert.ok(!named("java", "javascript and python"));
    assert.equal(skillOf("Number of years of experience working with Profisee?"), "profisee");
});
test("work-right list: the option that says sponsorship is needed", () => {
    assert.match(rightOption(["I have the full working rights in the UK and do not require sponsorship", "I require sponsorship to work in the UK"]), /require sponsorship to work/);
});

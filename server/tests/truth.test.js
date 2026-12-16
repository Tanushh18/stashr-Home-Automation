require("./fixtures/me");
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const truth = require("../utils/truth");
const brain = require("../utils/liBrain");
const seed = require("../utils/liSeed");

const p = { ...seed.DEFAULT_PROFILE, graduationYear: 2026 };
const wrong = (q, a, fix, source) => { const g = truth.check(q, a, p, source); assert.equal(g.ok, false, `${q} = ${a} should be refused`); if (fix !== undefined) assert.equal(g.fix, fix, q); return g; };
const fine = (q, a) => assert.equal(truth.check(q, a, p).ok, true, `${q} = ${a} should pass: ${truth.check(q, a, p).why}`);

describe("truth guard", () => {
    test("the dialing code is India +91", () => {
        wrong("Phone country code", "Afghanistan (+93)", "India (+91)");
        wrong("Country code", "+93", "India (+91)");
        wrong("Country", "Afghanistan", "India");
        fine("Phone country code", "India (+91)");
        fine("Country code", "+91");
    });
    test("never more experience than the resume shows", () => {
        wrong("Total exp in Gen AI/ML", "5", "1");
        wrong("How much experience do you have with TIME SERIES AND FORECASTING?", "10", "0");
        wrong("What is your total experience?", "5+ years", "1");
        wrong("How many years of work experience do you have with Finacle?", "1", "0");
        wrong("Do you have more than 4 years backend developer experience?", "Yes", "No");
        fine("How many years of experience do you have with Python?", "2");
        fine("Total years of experience", "1");
        fine("How many years of experience do you have as Data Analyst", "1");
        fine("How many years of Technology, Information and Internet experience do you currently have?", "1");
        fine("Which year did you graduate?", "2026");
        fine("Are you at least 18 years of age or older?", "Yes");
    });
    test("nothing untrue about who you are and where you worked", () => {
        wrong("Are you an ex-NIQ Employee?", "Yes", "No");
        wrong("Have you ever worked at MongoDB before?", "Yes", "No");
        wrong("Are you an OCI (Overseas Citizenship of India) Card Holder?", "Yes", "No");
        wrong("Have you ever heard about Termgrid before applying?", "Yes, I know someone at Termgrid", "No");
        wrong("Current Job Title", "Fresher", "Backend Developer");
        wrong("How long is your notice period?", "Immediate", "15");
        wrong("What will be your notice period?", "What will be your notice period? *. Select an option");
        wrong("Who is your current or previous employer?", "[redacted]");
        wrong("Strong implementation and enhancement experience in ServiceNow HRSD.", "yes", "No");
        fine("Have you previously worked at Acme Pay?", "Yes");
        fine("Have you worked with ERP applications or workflow automation?", "Yes");
        fine("I certify that the information in this application is true", "Yes");
        fine("What is your notice period?", "15 days");
        fine("Are you comfortable to work from Bangalore", "Yes");
    });
    test("an AI claim about something not on the resume comes to you", () => {
        assert.equal(wrong("Do you have experience in hotel revenue management?", "Yes", undefined, "llm").ask, true);
        assert.equal(truth.check("Do you have experience in hotel revenue management?", "Yes", p, "telegram").ok, true);
    });
    test("every answer passes through it, wherever it came from", async () => {
        const bank = [{ _id: "1", norm: brain.norm("Total exp in Gen AI/ML"), text: "Total exp in Gen AI/ML", kind: "number", status: "answered", answer: "5", source: "web" }];
        const r = await brain.answerField({ label: "Total exp in Gen AI/ML", kind: "number", options: [], required: true }, { profile: p, bank, complete: async () => null });
        assert.equal(r.answer, "1");
        const code = await brain.answerField({ label: "Phone country code", kind: "select", options: ["Afghanistan (+93)", "India (+91)"], required: true, value: "Afghanistan (+93)" }, { profile: p, bank: [], complete: async () => null });
        assert.equal(code.answer, "India (+91)");
    });
    test("an acknowledgement email is not an interview or a rejection", () => {
        const { classify } = require("../utils/liGmailMonitor");
        assert.equal(classify("Thank you for your application to Zeta", "We have received it.", "If you are shortlisted, we will schedule an interview. Otherwise, unfortunately you may not hear from us if not selected."), "");
        assert.equal(classify("Thank you for your application to Zeta", "", "Unfortunately we are not moving forward with your application."), "rejected");
        assert.equal(classify("Interview invitation", "", "We would like to schedule your interview."), "interview");
    });
    test("receipts and adverts are not alerts; a real invitation is", () => {
        const { classify } = require("../utils/liGmailMonitor");
        assert.equal(classify("Testa, your application was sent to Acme", "Next steps: complete your profile", ""), "");
        assert.equal(classify("What if your internship was just the beginning?", "Hear how an interview changed it all", ""), "");
        assert.equal(classify("Your candidature has been shortlisted for the EMBA program", "", "schedule your interview"), "");
        assert.equal(classify("Next step: Complete your Software Engineer application", "", ""), "action");
        assert.equal(classify("Update on your application", "We would like to invite you to an interview.", ""), "interview");
    });
});

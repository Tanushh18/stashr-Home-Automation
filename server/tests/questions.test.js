require("./fixtures/me");
const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const { topicOf } = require("../utils/questionTopics");
const brain = require("../utils/liBrain");
const seed = require("../utils/liSeed");

describe("questions", () => {
    let mongo, LiQuestion;
    const owner = new mongoose.Types.ObjectId();
    before(async () => { process.env.SECRET_KEY = "test-secret"; mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); LiQuestion = require("../models/liQuestion"); await LiQuestion.init(); });
    after(async () => { await mongoose.disconnect(); await mongo.stop(); });
    beforeEach(() => LiQuestion.deleteMany({}));

    test("the same thing in other words is one topic; different things are not", () => {
        const same = [["What is your notice period?", "How soon can you join?", "NP (in days)"], ["Expected CTC", "What is your salary expectation?"],
            ["How many years of experience do you have with Kubernetes?", "Years of experience in Kubernetes"], ["Are you comfortable working in night shifts?", "Are you willing to work night shift?"]];
        for (const group of same) assert.equal(new Set(group.map(topicOf)).size, 1, group.join(" / ") + " -> " + group.map(topicOf));
        assert.ok(topicOf("Expected CTC"));
        assert.notEqual(topicOf("Expected CTC"), topicOf("Current CTC"));
        assert.notEqual(topicOf("Expected CTC (USD)"), topicOf("Expected CTC"));
        assert.notEqual(topicOf("Years of experience with Java"), topicOf("Years of experience with Python"));
        assert.notEqual(topicOf("Are you comfortable working from the Pune office?"), topicOf("Are you comfortable working from the Noida office?"));
        assert.equal(topicOf("I certify that my notice period is correct"), "");
    });

    const q = (text, extra = {}) => LiQuestion.create({ owner, text, norm: brain.norm(text), kind: "text", status: "pending", ...extra });

    test("one answer settles every similar waiting question", async () => {
        const a = await q("Are you willing to work night shift?");
        await q("Are you comfortable working in night shifts?", { kind: "choice", options: ["Yes", "No"] });
        await q("Are you willing to relocate to Pune?");
        const r = await brain.teach(owner, a._id, "Yes", "telegram");
        assert.equal(r.also.length, 1);
        assert.equal(await LiQuestion.countDocuments({ status: "answered" }), 2);
    });

    test("an answer you gave is used for the same question worded differently, without asking", async () => {
        const bank = [{ _id: "1", text: "Are you willing to work night shift?", norm: "are you willing to work night shift", kind: "text", status: "answered", answer: "Yes", source: "telegram" }];
        const r = await brain.answerField({ label: "Are you comfortable working in night shifts?", kind: "choice", options: ["Yes", "No"], required: true }, { profile: seed.DEFAULT_PROFILE, bank, complete: async () => null });
        assert.equal(r.answer, "Yes");
    });

    test("'2' picks the second option and only a few questions are open at once", async () => {
        const li = require("../utils/linkedin");
        const a = await q("Preferred office?", { kind: "choice", options: ["Noida", "Gurugram"] });
        await li.answerFromTelegram(owner, { questionId: String(a._id), text: "2" });
        assert.equal((await LiQuestion.findById(a._id)).answer, "Gurugram");
        for (let i = 0; i < 3; i++) await q("Waiting question number " + i, { askedAt: new Date(), tgMessageId: 10 + i });
        const fourth = await q("Something else entirely");
        assert.equal(await li.askInTelegram(owner, fourth, { title: "T", company: "C" }), false);
    });

    test("a question a waiting application needs, set aside without reaching you, opens again", async () => {
        const apps = require("../utils/jobs/applications"), JobApplication = require("../models/jobApplication");
        const a = await q("Are you subject to any employment agreements?", { status: "ignored", ignoredReason: "No model answer" });
        await JobApplication.collection.insertOne({ owner, status: "needs_input", pendingQuestions: [{ questionId: a._id }] });
        assert.equal(await apps.reviveQuestions(owner), 1);
        assert.equal((await LiQuestion.findById(a._id)).status, "pending");
    });
});

test("a notice of 15 days picks the option that is true for it", () => {
    const { noticeOption, fitOptions } = require("../utils/jobs/options");
    assert.equal(noticeOption(15, ["Immediate Joiner", "Within 30 days", "30 - 60 Days"]), "Within 30 days");
    assert.equal(noticeOption(15, ["Serving Notice Period", "Immediate Joiner", "30 Days", "45 Days", "Pick. Select an option"]), "30 Days");
    assert.equal(noticeOption(15, ["Immediately / Currently serving notice", "15 days or less", "1 month"]), "15 days or less");
    assert.equal(noticeOption(15, ["Immediate", "2 weeks", "1 month"]), "2 weeks");
    assert.equal(noticeOption(15, ["0 to 30 days", "30 to 60 days"]), "0 to 30 days");
    assert.equal(noticeOption(15, ["Immediate Joiner", "7 days"]), null);
    assert.deepEqual(fitOptions("15", { kind: "radio", label: "Notice Period?", options: ["Immediate", "Less than 30 days", "60 days"] }), { ok: true, value: "Less than 30 days" });
    const truth = require("../utils/truth"), p = require("../utils/liSeed").DEFAULT_PROFILE;
    assert.equal(truth.check("Notice period", "30 Days", p, "web").ok, true);
    assert.equal(truth.check("Notice period in days", "30", p, "web").ok, false);
});

test("a request to describe your experience is not answered with the number of years", () => {
    const { RULES } = require("../utils/liSeed");
    const re = RULES.find((r) => r.key === "years_total").re;
    assert.equal(re.test("please share a brief summary for your work experience/profile other than what is stated in your resume."), false);
    assert.equal(re.test("what is your total experience?"), true);
    assert.equal(re.test("please share your total years of experience"), true);
});

test("a title that names other countries keeps a remote job out", () => {
    const { elsewhere } = require("../utils/jobs/discovery");
    assert.equal(elsewhere("Remote, APAC", ["india"], "Software Engineer - Logging (Japan, Singapore)"), true);
    assert.equal(elsewhere("Remote, APAC", ["india"], "Software Engineer - Spark (APAC)"), false);
    assert.equal(elsewhere("Bangalore", ["india"], "Support Engineer (US Shift)"), false);
});

test("a request for a description is not answered Yes by a rule", async () => {
    let asked = 0;
    await require("../utils/liBrain").answerField({ label: "Tell us about your experience working in an async and/or remote environment. What practices have worked well for you?", kind: "textarea", required: true, value: "" },
        { bank: [], profile: require("../utils/liSeed").DEFAULT_PROFILE, complete: async () => { asked++; throw new Error("no model here"); } });
    assert.ok(asked > 0, "the models are asked");
});

test("a question about a programming language is not treated as personal", async () => {
    const brain = require("../utils/liBrain"), profile = require("../utils/liSeed").DEFAULT_PROFILE;
    const ask = (label) => brain.answerField({ label, kind: "select", required: true, value: "" }, { bank: [], profile, complete: async () => { throw new Error("no model here"); } });
    // Yes or no, not the language's name (a company form refused "Python" here).
    assert.equal((await ask("Is your primary programming language Go?")).answer, "No");
    assert.equal((await ask("Is your primary programming language Python?")).answer, "Yes");
});

test("a description that names tools the resume does not is refused", async () => {
    const brain = require("../utils/liBrain"), profile = require("../utils/liSeed").DEFAULT_PROFILE;
    const field = { label: "Tell us about your experience working in a remote environment.", kind: "textarea", required: true, value: "" };
    const made = async () => ({ text: JSON.stringify({ answer: "I rely on Jira, Slack and daily stand-ups across time zones to keep everyone aligned.", sure: true, evidence: "Total experience" }), provider: "fake" });
    const r = await brain.answerField(field, { bank: [], profile, complete: made });
    assert.equal(r.answer, undefined);
});

test("one cloud call per question; the local model checks a choice", async () => {
    const brain = require("../utils/liBrain"), profile = require("../utils/liSeed").DEFAULT_PROFILE;
    const field = { label: "Is this kind of work familiar to you?", kind: "choice", options: ["Yes", "No"], required: true };
    const run = async (cloudText, localText) => {
        const calls = [];
        const completeAll = async (_s, prompt, o) => { calls.push(o); const t = o.only === "local" ? localText : cloudText; const evidence = "Total experience"; return t ? { provider: o.only || "groq", text: JSON.stringify({ answer: t, sure: t !== "UNKNOWN", evidence }) } : null; };
        const r = await brain.askAll(field, profile, [], { completeAll, localModels: async () => ["m1", "m2"] });
        assert.ok(calls.every((o) => !o.collectAll), "no fan-out over all keys");
        assert.ok(calls.filter((o) => o.only === "local").length <= 1, "one local model");
        return r && r.answer;
    };
    assert.equal(await run("Yes", "Yes"), "Yes");
    assert.equal(await run("Yes", "No"), null);
    assert.equal(await run("Yes", null), "Yes");
    assert.equal(await run(null, "No"), "No");
    assert.equal(await run("UNKNOWN", "Yes"), null);
});

test("saved log lines hold no contact details or keys", () => {
    const { clean } = require("../utils/eventLog");
    assert.equal(clean("mail a@b.co phone 919999999999 key gsk_abcdefghijklmnopqrstuvwxyz0123456789"), "mail (email) phone (number) key (id)");
});

test("company applications have a switch and a daily limit", () => {
    const m = require("../models/jobAutopilotSettings").schema.paths;
    assert.equal(m.companyOn.defaultValue, true);
    assert.equal(m.companyDailyLimit.options.max, 100);
});

test("a why-us question is written by the model, not asked", async () => {
    const brain = require("../utils/liBrain");
    const text = "I enjoy building reliable Python APIs and want to bring that care to voice products where quick, clear answers matter to the people calling.";
    const r = await brain.answerField({ label: "Why Bolna? What excites you about building voice AI with us? (Max 150 words)", kind: "textarea", options: [], required: true },
        { profile: { resumeSummary: "Backend developer, Python APIs." }, bank: [], job: { company: "Bolna" }, complete: async () => ({ text, provider: "test" }) });
    assert.equal(r.answer, text);
});

test("a story question is written on company forms from the resume, without employer names sent", async () => {
    const brain = require("../utils/liBrain");
    let seen = "";
    const text = "I built REST APIs in Python and served a network intrusion detector with Flask and Docker, handling the data preparation, training and serving steps myself.";
    const field = { label: "Describe a feature you drove to resolution.", kind: "textarea", options: [], required: true };
    const profile = { resumeSummary: "Python, Flask, Docker APIs at Acme Corp.", currentCompany: "Acme Corp" };
    const r = await brain.answerField(field, { profile, bank: [], stories: true, complete: async (sys, prompt) => { if (/^You check/.test(sys)) return { text: "YES" }; seen = prompt; return { text }; } });
    assert.equal(r.answer, text);
    assert.ok(!seen.includes("Acme"));
});

test("a story with made-up results is thrown away", async () => {
    const brain = require("../utils/liBrain");
    const text = "I added a recommendation engine after users reported irrelevant listings, and after the release engagement showed a noticeable increase in property clicks overall.";
    const r = await brain.story("Describe an issue you resolved.", { resumeSummary: "Built a recommendation engine." }, async () => ({ text }));
    assert.equal(r, null);
});

test("Telegram masks what the website keeps whole", () => {
    const { approvalText } = require("../utils/jobs/telegramApproval");
    const t = approvalText({ title: "Dev", company: "Acme", url: "https://a.example", progress: { fields: [{ label: "Expected CTC", value: "1200000", category: "compensation", ok: true }] } });
    assert.ok(t.includes("•••") && !t.includes("1200000"));
});

test("relocation picks the option that says so, and 'where have you most recently worked' is your current company", () => {
    const { seedAnswer } = require("../utils/liSeed");
    const { pickOption } = require("../utils/liBrain");
    const options = ["I currently live in this job's location.", "I am willing to relocate to this job's location.", "I do not live and not willing to relocate to this job's location."];
    const a = seedAnswer("Do you currently live or are you willing to relocate to the job’s location?", { willingToRelocate: true }).answer;
    assert.equal(a.map((x) => pickOption(x, options)).find(Boolean), options[1]);
    assert.equal(seedAnswer("Where have you most recently worked?", { currentCompany: "Acme" }).answer, "Acme");
});

test("'immediately or within 15 days' is answered from the notice period, not from 'immediately?'", async () => {
    const brain = require("../utils/liBrain");
    const r = await brain.answerField({ label: "We must fill this position urgently. Can you start immediately or within 15 days?", kind: "choice", options: ["Yes", "No"] }, { profile: { noticePeriodDays: 15, canJoinImmediately: false }, bank: [], complete: async () => null });
    assert.equal(r.answer, "Yes");
});

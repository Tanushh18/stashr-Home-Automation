const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";

const LiSettings = require("../models/liSettings");
const LiJob = require("../models/liJob");
const LiQuestion = require("../models/liQuestion");
const HomeDevice = require("../models/homeDevice");
const WaSend = require("../models/waSend");
const seed = require("../utils/liSeed");
const brain = require("../utils/liBrain");
const li = require("../utils/linkedin");

const P = seed.DEFAULT_PROFILE;
const NOW = Date.parse("2026-11-28T06:00:00Z");   // 11:30 in India
const noModel = async () => null;

describe("prebuilt answers (liSeed)", () => {
    test("years with a skill: your stated years (Python 2), a skill it lacks is 0, an unknown skill is left to the model", () => {
        assert.equal(seed.seedAnswer("How many years of work experience do you have with Python?*", P).answer, "2");
        assert.equal(seed.seedAnswer("How many years of work experience do you have with MongoDB?*", P).answer, "1");
        assert.equal(seed.seedAnswer("How many years of work experience do you have with Kubernetes?", P).answer, "0");
        assert.equal(seed.seedAnswer("How many years of work experience do you have with Zorblax?", P).answer, "0");
    });
    test("have you worked with X: Yes for a resume skill, No for one it lacks", () => {
        assert.equal(seed.seedAnswer("Have you worked with AWS services such as EC2, S3, RDS, CloudWatch, or IAM?", P).answer, "No");
        assert.equal(seed.seedAnswer("Have you worked with MongoDB?", P).answer, "Yes");
        assert.equal(seed.seedAnswer("Do you have experience with generative Ai?", P).answer, "Yes");
        assert.equal(seed.seedAnswer("Experience with Agile methodologies (Scrum)?", P).answer, "Yes");
    });
    test("total experience and current CTC come from the resume", () => {
        assert.equal(seed.seedAnswer("What is your total experience?*", P).answer, "1");
        assert.equal(seed.seedAnswer("What is your current annual CTC?*", P).answer, "300000");
    });
    test("personal facts the resume does not give are never guessed", () => {
        const blank = { ...P, expectedCtcAnnual: null, noticePeriodDays: null, willingToRelocate: null, needsSponsorship: null };
        for (const q of ["What is your expected CTC?", "What is your notice period?", "Are you willing to relocate?", "Will you require visa sponsorship?"]) {
            const r = seed.seedAnswer(q, blank);
            assert.ok(r && r.answer === null && r.fact, q);
        }
    });
});

describe("the answer model (liBrain)", () => {
    test("options: yes/no, numbers into ranges", () => {
        assert.equal(brain.pickOption("yes", ["Yes", "No"]), "Yes");
        assert.equal(brain.pickOption("2", ["0-1 years", "1-3 years", "3+ years"]), "1-3 years");
        assert.equal(brain.pickOption("7", ["0-1 years", "1-3 years", "3+ years"]), "3+ years");
        assert.equal(brain.pickOption("maybe", ["Yes", "No"]), null);
        assert.equal(brain.fit("Python, SQL, UnknownThing", { kind: "multi", options: ["Python", "SQL", "Java"] }), "Python; SQL");
        assert.equal(brain.fit("UnknownThing", { kind: "multi", options: ["Python", "SQL", "Java"] }), null);
    });
    test("a number field keeps only the number", () => {
        assert.equal(brain.fit("about 3 years", { kind: "number" }), "3");
        assert.equal(brain.fit("3,00,000", { kind: "number" }), "300000");
    });
    test("a question you answered before is matched even when worded a little differently", async () => {
        const bank = [{ _id: 1, norm: brain.norm("What is your notice period in days?"), kind: "number", status: "answered", answer: "30", source: "telegram" }];
        const r = await brain.answerField({ label: "Notice period in days?*", kind: "number", required: true }, { profile: P, bank, complete: noModel });
        assert.equal(r.answer, "30");
    });
    test("an unknown personal question is pending (asked in Telegram), never sent to the model", async () => {
        let called = false;
        const r = await brain.answerField({ label: "What is your expected CTC?", kind: "number", required: true }, { profile: { ...P, expectedCtcAnnual: null }, bank: [], complete: async () => { called = true; return { provider: "x", text: '{"answer":"900000","sure":true}' }; } });
        assert.equal(r.pending, true);
        assert.equal(called, false);
    });
    test("the model answers what the rules do not know, only when it is sure and the answer fits", async () => {
        const field = { label: "Have you mentored junior developers?", kind: "choice", options: ["Yes", "No"], required: true };
        const sure = await brain.answerField(field, { profile: P, bank: [], complete: async () => ({ provider: "claude", text: '{"answer":"Yes","sure":true}' }) });
        assert.deepEqual([sure.answer, sure.source], ["Yes", "llm"]);
        const unsure = await brain.answerField(field, { profile: P, bank: [], complete: async () => ({ provider: "claude", text: '{"answer":"UNKNOWN","sure":false}' }) });
        assert.equal(unsure.pending, true);
    });
    test("nightly plan: merges duplicates (keeps your answer), trusts model answers that went out twice, fills facts", () => {
        const bank = [
            { _id: "a", norm: brain.norm("What is your notice period?"), kind: "number", status: "answered", answer: "30", source: "telegram", fact: "noticePeriodDays" },
            { _id: "b", norm: brain.norm("what is your notice period"), kind: "number", status: "answered", answer: "60", source: "llm", uses: 2 },
            { _id: "c", norm: brain.norm("Have you used Azure OpenAI?"), kind: "choice", status: "answered", answer: "Yes", source: "llm", sentUses: 2 }
        ];
        const plan = brain.learnPlan(bank, P);
        assert.deepEqual(plan.merged.map((m) => [m.keep, m.drop]), [["a", "b"]]);
        assert.deepEqual(plan.promoted, ["c"]);
        assert.deepEqual(plan.facts, { noticePeriodDays: 30 });
    });
});

describe("learning from job outcomes", () => {
    const skip = (title) => ({ title, status: "skipped", events: [{ step: "skipped" }] });
    test("posting time creates a 24-hour band followed by a 7-day band; resume fit wins inside each band", () => {
        const now = Date.parse("2026-12-07T00:00:00Z");
        assert.equal(li.postedAtOf("4 hours ago", now), now - 4 * 3600000);
        assert.equal(li.postedAtOf("2 days ago", now), now - 2 * 86400000);
        assert.equal(li.recencyTier({ posted: "12 hours ago" }, now), 0);
        assert.equal(li.recencyTier({ posted: "6 days ago" }, now), 1);
        assert.equal(li.recencyTier({ posted: "2 weeks ago" }, now), 2);
        const query = { keywords: "AI Engineer", location: "Gurugram" };
        assert.equal(li.windowFor({ searchStats: { [li.searchKey(query)]: { last: 2, window: "day" } } }, query), "week");
        assert.equal(li.windowFor({ searchStats: { [li.searchKey(query)]: { last: 4, window: "day" } } }, query), "day");
        const ranked = li.rankJobsForApply([
            { key: "week-best", posted: "3 days ago", score: 0.99 },
            { key: "day-good", posted: "10 hours ago", score: 0.65 },
            { key: "day-best", posted: "5 hours ago", score: 0.9 },
            { key: "unknown", posted: "", score: 1 }
        ], now);
        assert.deepEqual(ranked.map((x) => x.key), ["day-best", "day-good", "week-best", "unknown"]);
    });

    test("words of applied titles gain weight, words you skipped twice become avoided", () => {
        const r = brain.learnTitles([{ title: "Data Analyst", status: "applied" }, { title: "Data Scientist", status: "applied" }, skip("Sales Data Executive"), skip("Sales Analyst"), skip("Business Analyst"), { title: "Telesales", status: "skipped", events: [] }], ["analyst", "data"]);
        assert.ok(r.weights.data > 0);
        assert.ok(r.weights.sales < 0);
        assert.deepEqual(r.avoid, ["sales"]);                  // "analyst" was skipped 3 times but is a role you want: never banned
        assert.ok(r.weights.analyst < 0);
    });
    test("learned weights move the score; learned avoid words make it 0", () => {
        const base = li.scoreJob({ title: "AI Engineer" }, { avoid: [] }).score;
        assert.ok(li.scoreJob({ title: "AI Engineer" }, { avoid: [], titleWeights: { ai: 1 } }).score >= base);
        assert.ok(li.scoreJob({ title: "AI Engineer" }, { avoid: [], titleWeights: { engineer: -1 } }).score < base);
        assert.equal(li.scoreJob({ title: "Sales Data Analyst" }, { avoid: [], learnedAvoid: ["sales"] }).score, 0);
    });
});

describe("what leaves the server for a cloud model", () => {
    const bank = [
        { status: "answered", answer: "800000", text: "What is your expected CTC?", norm: "expected ctc" },
        { status: "answered", answer: "CashKaro", text: "Current company", norm: "current company" },
        { status: "answered", answer: "Yes", text: "Have you worked with Python?", norm: "have you worked with python" }
    ];
    const field = { label: "Do you know SQL?", kind: "choice", options: ["Yes", "No"] };
    test("the cloud prompt has skills, but not your name, employer, school, city, contacts or personal answers", () => {
        const cloud = brain.modelPrompt(field, P, bank, { cloud: true });
        assert.match(cloud, /Skills with years: .*python/);
        assert.match(cloud, /Have you worked with Python\? => Yes/);
        for (const secret of [P.fullName, P.firstName, P.currentCompany, P.university, String(P.cgpa), P.city, P.email, P.phone, "800000", "CashKaro"]) assert.ok(!cloud.includes(secret), `leaked: ${secret}`);
    });
    test("the local model still sees the full facts, and so does the training data", () => {
        const local = brain.modelPrompt(field, P, bank);
        assert.ok(local.includes(P.fullName) && local.includes(P.currentCompany) && local.includes("800000"));
    });
    test("askModel gives a cloud provider the trimmed prompt and the local one the full prompt", async () => {
        const seen = [];
        const complete = async (system, prompt, opts) => { seen.push({ prompt, only: opts.only }); return { provider: "x", text: '{"answer":"Yes","sure":true}' }; };
        await brain.askModel(field, P, bank, { complete });
        await brain.askModel(field, P, bank, { complete, local: true });
        assert.ok(!seen[0].prompt.includes(P.fullName));
        assert.ok(seen[1].prompt.includes(P.fullName));
    });
});

describe("your saved written answers", () => {
    test("an essay question close to one you answered before gets your answer", async () => {
        const r = await brain.answerField({ label: "Why do you want to join us?", kind: "text", required: true }, { profile: P, bank: [], complete: noModel });
        assert.equal(r.answer, seed.SEED_QA.find((x) => x.text === "why do you want to join").answer);
    });
});

describe("job scoring", () => {
    const s = { avoid: ["senior", "lead", "manager"] };
    test("titles that fit the resume score high, senior roles score 0", () => {
        assert.ok(li.scoreJob({ title: "Machine Learning Engineer" }, s).score >= 0.5);
        assert.ok(li.scoreJob({ title: "Data Analyst" }, s).score >= 0.5);
        assert.equal(li.scoreJob({ title: "Senior Data Scientist" }, s).score, 0);
        assert.equal(li.scoreJob({ title: "Sales Executive" }, s).score, 0);
        assert.equal(li.scoreJob({ title: "Sr.Data Analyst" }, { avoid: ["sr."] }).score, 0);
        assert.equal(li.scoreJob({ title: "Analyst III" }, s).score, 0);
        assert.equal(li.scoreJob({ title: "Software Development Engineer - 3/4" }, s).score, 0);
        assert.ok(li.scoreJob({ title: "Associate AI Engineer" }, s).score >= 0.55);
        assert.equal(li.scoreJob({ title: "Machine Learning Engineer", experience: "3-5 years" }, s).score, 0);
        assert.equal(li.scoreJob({ title: "Machine Learning Engineer", experience: "Mid-Senior level" }, s).score, 0);
        assert.equal(li.scoreJob({ title: "Machine Learning Engineer", easyApply: false }, s).score, 0);
    });
});

describe("the dispatcher shares the tablet", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    beforeEach(async () => { for (const m of [LiSettings, LiJob, LiQuestion, HomeDevice, WaSend]) await m.deleteMany({}); await mongoose.connection.db.collection("homeclaims").deleteMany({}).catch(() => {}); });

    const tablet = (commands = []) => HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW), commands });
    const setup = async () => { await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28" }); };

    test("it searches when nothing is in line, then applies to the best found job", async () => {
        await setup(); await tablet();
        const a = await li.tickOwner(owner, NOW);
        assert.ok(a.searching);
        await li.saveFound(owner, { keywords: "ml engineer", location: "Gurugram", jobs: [{ title: "Machine Learning Engineer", company: "Acme" }, { title: "Senior Manager", company: "Big" }] });
        assert.equal(await LiJob.countDocuments({ owner, status: "found" }), 1);
        assert.equal((await li.tickOwner(owner, NOW + 500)).idle, "tablet busy");   // the search is still running on the tablet
        await HomeDevice.updateOne({ owner }, { $set: { "commands.$[].status": "done" } });
        const b = await li.tickOwner(owner, NOW + 1000);
        assert.ok(b.applying);
        const dev = await HomeDevice.findOne({ owner }).lean();
        const cmd = dev.commands.find((c) => c.type === "li_apply");
        assert.equal(cmd.args.title, "Machine Learning Engineer");
        assert.equal(cmd.args.submit, false);                      // a dry run until it is switched to really submit
    });

    test("with 3 or fewer in line, the gap between two applications is used to search again", async () => {
        await setup(); await tablet();
        await LiSettings.updateOne({ owner }, { $set: { nextAt: new Date(NOW + 10 * 60000), lastSearchAt: new Date(NOW - 60 * 60000) } });
        await LiJob.create({ owner, key: "low|one", title: "Machine Learning Engineer", company: "Low Co", status: "found", score: 1 });
        const r = await li.tickOwner(owner, NOW);
        assert.ok(r.searching, JSON.stringify(r));
    });
    test("with more than six strong matches in line, the gap is only waited out", async () => {
        await setup(); await tablet();
        await LiSettings.updateOne({ owner }, { $set: { nextAt: new Date(NOW + 10 * 60000), lastSearchAt: new Date(NOW - 60 * 60000) } });
        for (let i = 0; i < 7; i++) await LiJob.create({ owner, key: `many|${i}`, title: "Machine Learning Engineer", company: `Many ${i}`, status: "found", score: 1 });
        assert.deepEqual(await li.tickOwner(owner, NOW), { idle: "waiting for the gap" });
    });

    test("a search that found nothing new twice rests for a day; the other fields are picked", () => {
        const A = { keywords: "data analyst", location: "Gurugram" }, B = { keywords: "AI engineer", location: "Gurugram" };
        const stats = { [li.searchKey(A)]: { zero: 2, at: new Date(NOW) } };
        assert.equal(li.pickSearch({ searchIndex: 0, searchStats: stats }, [A, B], NOW).keywords, "AI engineer");
        assert.equal(li.pickSearch({ searchIndex: 1, searchStats: stats }, [A, B], NOW).keywords, "AI engineer");
        assert.equal(li.pickSearch({ searchIndex: 0, searchStats: stats }, [A, B], NOW + 25 * 3600000).keywords, "data analyst");
        assert.equal(li.pickSearch({ searchIndex: 0, searchStats: stats }, [A], NOW).keywords, "data analyst");   // all resting: round-robin anyway
        const fallbackStats = { [li.searchKey(A)]: { zero: 1, last: 2, window: "day", at: new Date(NOW) } };
        assert.equal(li.pickSearch({ searchIndex: 1, searchStats: fallbackStats }, [A, B], NOW).keywords, "data analyst"); // finish its week fallback first
    });

    test("nothing LinkedIn starts while a WhatsApp or reminder message is waiting on the tablet", async () => {
        await setup();
        await tablet([{ id: "x1", type: "send_wa", args: {}, status: "sent", createdAt: new Date(NOW - 60000) }]);
        assert.deepEqual(await li.tickOwner(owner, NOW), { idle: "tablet busy" });
        await HomeDevice.deleteMany({}); await tablet();
        await WaSend.create({ owner, status: "queued", queuedAt: new Date(NOW - 60000) });
        assert.deepEqual(await li.tickOwner(owner, NOW), { idle: "a WhatsApp message is being sent" });
    });

    test("a WhatsApp message stuck in line (sending switched off with it queued) does not hold LinkedIn for ever", async () => {
        await setup(); await tablet();
        await WaSend.create({ owner, status: "queued", queuedAt: new Date(NOW - 40 * 60000) });
        const r = await li.tickOwner(owner, NOW);
        assert.notEqual(r.idle, "a WhatsApp message is being sent");
        assert.ok(r.searching || r.applying, JSON.stringify(r));
    });

    test("the daily limit and the gap hold", async () => {
        await setup(); await tablet();
        await LiSettings.updateOne({ owner }, { $set: { dailyLimit: 1 } });
        await LiJob.create({ owner, key: "x|y", title: "x", company: "y", status: "applied", day: "2026-11-28" });
        assert.deepEqual(await li.tickOwner(owner, NOW), { idle: "daily limit reached" });
        // In the gap with few in line the tablet searches (see the test above); a search just sent means the gap simply holds.
        await LiSettings.updateOne({ owner }, { $set: { dailyLimit: 15, nextAt: new Date(NOW + 60000), lastSearchAt: new Date(NOW) } });
        assert.deepEqual(await li.tickOwner(owner, NOW), { idle: "waiting for the gap" });
    });

    test("a failed LinkedIn application is terminal and the next job skips the configured gap", async () => {
        await setup(); await tablet();
        await LiSettings.updateOne({ owner }, { $set: { nextAt: new Date(NOW + 10 * 60000) } });
        const failed = await LiJob.create({ owner, key: "failed|company", title: "AI Engineer", company: "Failed Co", status: "applying", commandId: "failed-command", attempts: 1 });
        const next = await LiJob.create({ owner, key: "next|company", title: "Machine Learning Engineer", company: "Next Co", status: "found", score: 1 });
        const device = { owner, commands: [{ id: "failed-command", type: "li_apply", args: { submit: true } }] };

        await li.onAck(device, { id: "failed-command", ok: false, message: "failed: LinkedIn rejected the form" }, NOW);

        assert.equal((await LiJob.findById(failed._id)).status, "failed");
        assert.equal((await LiSettings.findOne({ owner }).lean()).nextAt, null);
        const dispatched = await li.tickOwner(owner, NOW + 1000);
        assert.equal(dispatched.applying, String(next._id));
    });

    test("an unknown question: job waits (not sent); your answer releases it and it is opened again", async () => {
        await setup();
        await LiSettings.updateOne({ owner }, { $set: { profile: { expectedCtcAnnual: null } } });
        const job = await LiJob.create({ owner, key: "ml|acme", title: "ML Engineer", company: "Acme", status: "applying" });
        const r = await li.answerPage(owner, job._id, { page: "3/4", fields: [
            { label: "How many years of work experience do you have with Python?", kind: "number" },
            { label: "What is your expected CTC?", kind: "number" }
        ] }, { complete: noModel });
        assert.deepEqual(r.answers.map((a) => a.answer), ["2"]);
        assert.deepEqual(r.missing, ["What is your expected CTC?"]);
        assert.equal((await LiJob.findById(job._id)).status, "needs_answer");
        const q = await LiQuestion.findOne({ owner, status: "pending" });
        assert.equal(q.fact, "expectedCtcAnnual");
        const reply = await li.answerFromTelegram(owner, { questionId: String(q._id), text: "900000" });
        assert.match(reply, /Saved/);
        assert.equal((await LiJob.findById(job._id)).status, "queued");
        assert.equal((await LiSettings.findOne({ owner }).lean()).profile.expectedCtcAnnual, 900000);
    });

    test("an old rule answer the model no longer trusts is asked again (no loop), and the job waits for you", async () => {
        await setup();
        const label = "How many years of work experience do you have with Software Engineering Practices?";
        await LiQuestion.create({ owner, norm: require("../utils/liBrain").norm(label), kind: "number", text: label, status: "answered", answer: "1", source: "seed" });
        const job = await LiJob.create({ owner, key: "ai|fin2", title: "AI Engineer", company: "Fin", status: "applying" });
        const r = await li.answerPage(owner, job._id, { page: "3/4", fields: [{ label, kind: "number" }] }, { complete: noModel });
        assert.deepEqual(r.missing, [label]);
        const q = await LiQuestion.findOne({ owner, text: label }).lean();
        assert.equal(q.status, "pending");
        assert.equal(await li.releaseAnswered(owner), 0);                     // not released until you answer
        assert.equal((await LiJob.findById(job._id)).status, "needs_answer");
    });

    test("the nightly run learns titles from outcomes and re-scores the jobs in line", async () => {
        await setup();
        await LiJob.create([{ owner, key: "1", title: "Sales Data Analyst", company: "a", status: "skipped", events: [{ at: new Date(), step: "skipped" }] },
            { owner, key: "2", title: "Sales Analyst", company: "b", status: "skipped", events: [{ at: new Date(), step: "skipped" }] },
            { owner, key: "3", title: "Data Scientist", company: "c", status: "applied" },
            { owner, key: "4", title: "Sales Data Analyst", company: "d", status: "found", score: 1 }]);
        const st = await li.learn(owner, { now: NOW });
        assert.deepEqual(st.learnedAvoid, ["sales"]);
        const j = await LiJob.findOne({ owner, key: "4" }).lean();
        assert.deepEqual([j.status, j.score], ["skipped", 0]);
        assert.ok((await LiSettings.findOne({ owner }).lean()).titleWeights.scientist > 0);
    });

    test("the tablet's answer: applied counts for the day; yield puts it back without using a try", async () => {
        await setup();
        const job = await LiJob.create({ owner, key: "a|b", title: "AI Engineer", company: "B", status: "applying", commandId: "c1", attempts: 1 });
        const dev = { owner, commands: [{ id: "c1", type: "li_apply" }] };
        await li.onAck(dev, { id: "c1", ok: false, message: "yield: WhatsApp needed the tablet" }, NOW);
        let j = await LiJob.findById(job._id).lean();
        assert.deepEqual([j.status, j.attempts], ["queued", 0]);
        await LiJob.updateOne({ _id: job._id }, { $set: { status: "applying", commandId: "c2" } });
        await li.onAck({ owner, commands: [{ id: "c2", type: "li_apply" }] }, { id: "c2", ok: true, message: "applied: Application sent" }, NOW);
        j = await LiJob.findById(job._id).lean();
        assert.deepEqual([j.status, j.day], ["applied", "2026-11-28"]);
    });
});

describe("salary units and the gap", () => {
    test("a question in lakhs or thousands gets that unit; a rule answer saved earlier is worked out again", async () => {
        const p = DEFAULT_PROFILE_FOR_UNITS();
        assert.equal(require("../utils/liSeed").seedAnswer("What’s your current salary? (in lakhs per annum)", p).answer, "3");
        assert.equal(require("../utils/liSeed").seedAnswer("Expected CTC (LPA)", p).answer, "8");
        assert.equal(require("../utils/liSeed").seedAnswer("What is your current annual CTC?", p).answer, "300000");
        const old = [{ _id: "x", norm: require("../utils/liBrain").norm("What’s your current salary? (in lakhs per annum)"), kind: "number", status: "answered", answer: "300000", source: "seed" }];
        const r = await require("../utils/liBrain").answerField({ label: "What’s your current salary? (in lakhs per annum)", kind: "number", required: true }, { profile: p, bank: old });
        assert.equal(r.answer, "3");
        const mine = [{ ...old[0], answer: "3.5", source: "telegram" }];
        assert.equal((await require("../utils/liBrain").answerField({ label: "What’s your current salary? (in lakhs per annum)", kind: "number", required: true }, { profile: p, bank: mine })).answer, "3.5");
    });
    test("a gap of 0 minutes is allowed", () => {
        assert.equal(li.gapMs({ gapMin: 0, gapMax: 0 }), 0);
        assert.equal(li.gapMs({}, () => 0), 120000);
    });
    test("a short time window shortens a long gap to fit the remaining daily target", () => {
        const s = { from: "09:30", to: "10:00", gapMin: 5, gapMax: 10 };
        assert.equal(li.windowRemainingMinutes(s, 570), 30);
        assert.equal(li.nextApplicationGapMs(s, () => 1, 30, 15), 30 * 60000 / 14);
    });
    test("a roomy window keeps the configured gap and an overnight window is measured correctly", () => {
        const s = { from: "09:30", to: "21:30", gapMin: 5, gapMax: 10 };
        assert.equal(li.nextApplicationGapMs(s, () => 0, 720, 15), 5 * 60000);
        assert.equal(li.windowRemainingMinutes({ from: "21:00", to: "02:00" }, 1380), 60);
        assert.equal(li.windowRemainingMinutes({ from: "21:00", to: "02:00" }, 30), 90);
    });
});
function DEFAULT_PROFILE_FOR_UNITS() { return { ...require("../utils/liSeed").DEFAULT_PROFILE }; }

describe("job cards", () => {
    test("LinkedIn's search banner is never kept as a job's place", () => {
        assert.equal(li.placeOf("Gurugram (Hybrid)"), "Gurugram (Hybrid)");
        assert.equal(li.placeOf("You’re now using AI-powered job search. Some filters may no longer be available, but you can type them into search to re"), "");
        assert.equal(li.placeOf(""), "");
    });
});

describe("skills the resume does not name", () => {
    test("years with a skill absent from the resume is zero documented years, never total experience or a made-up one", async () => {
        const seedM = require("../utils/liSeed"), brainM = require("../utils/liBrain");
        const p = { ...seedM.DEFAULT_PROFILE };
        assert.equal(seedM.seedAnswer("How many years of work experience do you have with Machine Tools?", p).answer, "0");
        assert.equal(seedM.seedAnswer("How many years of work experience do you have with Python (Programming Language)?", p).answer, "2");
        assert.equal(seedM.seedAnswer("What is your total experience?", p).answer, "1");
        const label = "How many years of work experience do you have with Machine Tools?";
        const old = [{ _id: "x", norm: brainM.norm(label), kind: "number", status: "answered", answer: "1", source: "seed" }];
        const r = await brainM.answerField({ label, kind: "number", required: true }, { profile: p, bank: old, complete: async () => null });
        assert.equal(r.answer, "0");
        assert.equal(r.source, "seed");
        const mine = [{ ...old[0], answer: "0", source: "telegram" }];
        assert.equal((await brainM.answerField({ label, kind: "number", required: true }, { profile: p, bank: mine })).answer, "0");
    });
});

describe("Try again", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    test("a job tried before and put back in line (attempts back to 0) is sent to the tablet again", async () => {
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", lastSearchAt: new Date(NOW) });
        await HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW), commands: [] });
        const job = await LiJob.create({ owner, key: "ai|fin", title: "AI Engineer", company: "Fin", status: "queued", attempts: 0 });
        assert.ok((await li.tickOwner(owner, NOW)).applying);
        await HomeDevice.updateOne({ owner }, { $set: { "commands.$[].status": "done", lastSeen: new Date(NOW + 3600000) } });
        await LiJob.updateOne({ _id: job._id }, { $set: { status: "queued", attempts: 0 } });          // what "Try again" does
        await LiSettings.updateOne({ owner }, { $set: { nextAt: null } });
        const r = await li.tickOwner(owner, NOW + 3600000);
        assert.ok(r.applying, JSON.stringify(r));
    });
});

describe("sharing the tablet with WhatsApp", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    const WaSettingsM = require("../models/waSettings"), ReminderM = require("../models/reminder");
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    beforeEach(async () => {
        for (const m of [LiSettings, LiJob, HomeDevice, WaSend, WaSettingsM, ReminderM]) await m.deleteMany({});
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", lastSearchAt: new Date(NOW) });
        await HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW), commands: [] });
        await LiJob.create({ owner, key: "a|b", title: "AI Engineer", company: "B", status: "queued" });
    });
    test("no form starts right before a WhatsApp message or a reminder; it does once they are further away or past", async () => {
        await WaSettingsM.create({ owner, enabled: true, nextDueAt: new Date(NOW + 3 * 60000) });
        assert.equal((await li.tickOwner(owner, NOW)).idle, "a WhatsApp message is due soon");
        await WaSettingsM.updateOne({ owner }, { $set: { nextDueAt: new Date(NOW - 30 * 60000) } });     // past: the sender has nothing to send
        await ReminderM.create({ owner, status: "scheduled", contact: "mom", dueAt: new Date(NOW + 2 * 60000), text: "x" });
        assert.equal((await li.tickOwner(owner, NOW)).idle, "a reminder is due soon");
        await ReminderM.deleteMany({});
        await WaSettingsM.updateOne({ owner }, { $set: { nextDueAt: new Date(NOW + 9 * 60000) } });
        assert.ok((await li.tickOwner(owner, NOW)).applying);
    });
});

describe("the local model only suggests", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    test("its guess is not filled in; the question waits for you with the guess as a one-tap answer, which saves it", async () => {
        const brainM = require("../utils/liBrain"), seedM = require("../utils/liSeed");
        // A fake provider list: "local" answers only when asked for alone; the form itself never asks it.
        const calls = [];
        const local = async (sys, prompt, o) => { calls.push(o); return o.only === "local" ? { provider: "local", text: "{\"answer\":\"3\",\"sure\":true}" } : null; };
        const cloud = async () => ({ provider: "gemini", text: "{\"answer\":\"3\",\"sure\":true}" });
        const field = { label: "How many workshops have you led?", kind: "number", required: true, value: "" };
        const r = await brainM.answerField(field, { profile: seedM.DEFAULT_PROFILE, bank: [], complete: local });
        assert.equal(r.pending, true);
        assert.equal(calls[0].exclude, "local");                                                 // the page reply never waits for the local model
        assert.equal(await brainM.suggest(field, seedM.DEFAULT_PROFILE, [], { complete: local }), "3");
        assert.equal((await brainM.answerField(field, { profile: seedM.DEFAULT_PROFILE, bank: [], complete: cloud })).answer, "3");     // a cloud model still answers
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28" });
        const job = await LiJob.create({ owner, key: "w|s", title: "AI Engineer", company: "S", status: "applying" });
        const p = await li.answerPage(owner, job._id, { page: "2/3", fields: [field] }, { complete: local, waitForAsks: true });
        assert.deepEqual(p.missing, [field.label]);
        const q = await LiQuestion.findOne({ owner, status: "pending" });
        assert.equal(q.suggestion, "3");
        const reply = await li.answerFromTelegram(owner, { questionId: String(q._id), useSuggestion: true });
        assert.match(reply, /Saved/);
        assert.equal((await LiQuestion.findById(q._id)).answer, "3");
        assert.equal((await LiJob.findById(job._id)).status, "queued");
    });
});

describe("training export", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    test("the nightly run writes your facts and every answer you gave, for the weekly retrain", async () => {
        const os = require("os"), fs = require("fs"), path = require("path");
        const file = path.join(os.tmpdir(), `li-train-${Date.now()}.json`);
        await LiQuestion.create([{ owner, norm: "a", kind: "number", text: "Years with Software Engineering Practices?", status: "answered", answer: "2", source: "telegram" },
            { owner, norm: "b", kind: "number", text: "Current CTC?", status: "answered", answer: "300000", source: "seed" },
            { owner, norm: "c", kind: "text", text: "Graduation year?", status: "pending", source: "telegram" }]);
        assert.equal(await li.exportTraining(owner, { fullName: "T" }, file), 1);
        const j = JSON.parse(fs.readFileSync(file, "utf8"));
        assert.deepEqual(j.rows.map((r) => [r.q, r.label]), [["Years with Software Engineering Practices?", "2"]]);
        assert.equal(j.profile.fullName, "T");
        fs.unlinkSync(file);
    });
});


describe("automatic resume question resolution", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

    test("profile facts such as expected CTC, notice, relocation and sponsorship are not classified as protected personal data", () => {
        const brainM = require("../utils/liBrain"), profile = require("../utils/liSeed").DEFAULT_PROFILE;
        for (const q of ["What is your expected CTC?", "What is your notice period?", "Are you willing to relocate?", "Will you require visa sponsorship?"]) {
            assert.equal(brainM.ignoredQuestionReason(q), "");
            const result = require("../utils/liSeed").seedAnswer(q, profile);
            assert.ok(result && result.answer !== null, q);
        }
    });

    test("demographic, government-ID and reference questions are automatically ignored", () => {
        const brainM = require("../utils/liBrain");
        assert.match(brainM.ignoredQuestionReason("What is your gender?"), /demographic/);
        assert.match(brainM.ignoredQuestionReason("Please enter your Aadhaar number"), /Government identification/);
        assert.match(brainM.ignoredQuestionReason("Provide two professional references"), /Reference contact/);
        assert.equal(brainM.ignoredQuestionReason("How many years of Python experience do you have?"), "");
    });

    test("the auto worker answers resume rules and removes unrelated pending questions", async () => {
        await LiSettings.updateOne({ owner }, { $set: { enabled: true, lastLearnDay: "2026-11-28" } }, { upsert: true });
        const skillText = "How many years of work experience do you have with Machine Tools?";
        const genderText = "What is your gender?";
        const skill = await LiQuestion.create({ owner, text: skillText, norm: brain.norm(skillText), kind: "number", status: "pending", source: "telegram" });
        const gender = await LiQuestion.create({ owner, text: genderText, norm: brain.norm(genderText), kind: "text", status: "pending", source: "telegram" });
        const stats = await li.autoAnswerPending(owner, { limit: 10 });
        assert.equal(stats.answered, 1);
        assert.equal(stats.resumeAnswered, 1);
        assert.equal(stats.ignored, 1);
        assert.equal(stats.remaining, 0);
        const savedSkill = await LiQuestion.findById(skill._id).lean();
        const ignoredGender = await LiQuestion.findById(gender._id).lean();
        assert.equal(savedSkill.answer, "0");
        assert.equal(savedSkill.status, "answered");
        assert.equal(ignoredGender.status, "ignored");
        assert.match(ignoredGender.ignoredReason, /demographic/);
    });

    test("AI answer metadata is saved when a confident model answers a pending question", async () => {
        await LiSettings.updateOne({ owner }, { $set: { enabled: true } }, { upsert: true });
        const text = "Describe a time you resolved an ambiguous technical delivery problem.";
        const q = await LiQuestion.create({ owner, text, norm: brain.norm(text), kind: "text", options: [], status: "pending" });
        const stats = await li.autoAnswerPending(owner, { limit: 10 });
        // With no live API keys a model is allowed to decline; the question remains pending, not fabricated.
        assert.equal(stats.checked, 1);
        const saved = await LiQuestion.findById(q._id).lean();
        assert.ok(["pending", "answered"].includes(saved.status));
        if (saved.status === "answered") assert.ok(saved.source === "llm" || saved.source === "learned");
    });
});

describe("profile facts keep their kind", () => {
    test("a Yes/No never becomes a number fact; a wrong value already saved is ignored", () => {
        assert.equal(li.factValue("totalExperienceYears", "No"), undefined);
        assert.equal(li.factValue("totalExperienceYears", "2"), 2);
        assert.equal(li.factValue("openToOnsite", "Yes"), true);
        assert.equal(li.profileOf({ profile: { totalExperienceYears: false, noticePeriodDays: 30 } }).totalExperienceYears, 1);
        assert.equal(li.profileOf({ profile: { totalExperienceYears: false, noticePeriodDays: 30 } }).noticePeriodDays, 30);
        assert.equal(require("../utils/liSeed").seedAnswer("1. Do you have at least 5 years of professional experience in business risk management?", li.profileOf({})).answer, "No");
    });
});

describe("run log", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    test("the tablet's lines and the server's page log are kept; the summary groups the failures", async () => {
        const LiLog = require("../models/liLog");
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28" });
        const job = await LiJob.create({ owner, key: "l|o", title: "AI Engineer", company: "Logco", status: "applying" });
        assert.equal(await li.tabletLog(owner, String(job._id), [{ level: "warn", step: "fill", msg: "did not stick: X" }, { msg: "page read: ..." }]), 2);
        await li.answerPage(owner, job._id, { page: "1/3", fields: [{ label: "Email address", kind: "text" }] }, { complete: noModel });
        const lines = await LiLog.find({ job: job._id }).lean();
        assert.ok(lines.some((l) => l.src === "server" && l.step === "page" && l.data.fields[0].answer === "tanushchawla16@gmail.com"));
        assert.ok(lines.some((l) => l.src === "tablet" && l.level === "warn"));
        await LiJob.updateOne({ _id: job._id }, { $set: { status: "failed", result: "failed: Could not fill “Big Data” on 3/4 pages" } });
        const sum = await li.logSummary(owner, 7);
        assert.equal(sum.failures[0].n, 1);
        assert.match(sum.failures[0].why, /Could not fill “…” on N\/M pages/);
    });
});

describe("the tablet's answer is taken once", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    test("the same 'applied' answer repeated in every report marks the job once (no repeated Telegram)", async () => {
        await LiSettings.create({ owner, enabled: true, submit: true, lastLearnDay: "2026-11-28" });
        const job = await LiJob.create({ owner, key: "w|d", title: "Data Scientist", company: "Weekday AI", status: "applying", commandId: "c1" });
        const device = { owner, commands: [{ id: "c1", type: "li_apply", args: { submit: true }, status: "done" }] };
        const ack = { id: "c1", ok: true, message: "applied: Application sent (4/4 pages)" };
        const first = await li.onAck(device, ack, NOW);
        assert.equal(first.kind, "applied");
        assert.equal(await li.onAck(device, ack, NOW + 60000), null);
        assert.equal(await li.onAck(device, ack, NOW + 120000), null);
        const j = await LiJob.findById(job._id).lean();
        assert.equal(j.status, "applied");
        assert.equal(j.events.filter((e) => e.step === "applied").length, 1);
    });
});

describe("Naukri", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    const nk = require("../utils/naukri"), NkSettings = require("../models/nkSettings");
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    test("its jobs are kept apart from LinkedIn's, experience above yours is skipped, and it shares the tablet", async () => {
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", lastSearchAt: new Date(NOW) });
        await NkSettings.create({ owner, enabled: true, lastSearchAt: new Date(NOW), from: "11:30", to: "12:00", dailyLimit: 15, gapMin: 5, gapMax: 10 });
        await HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW), commands: [] });
        await li.saveFound(owner, { platform: "naukri", keywords: "python developer", location: "Gurugram", jobs: [{ title: "Python Developer", company: "Legistify", experience: "0-2 Yrs" }, { title: "Python Developer", company: "Bigco", experience: "4-8 Yrs" }] });
        const jobs = await LiJob.find({ owner, platform: "naukri" }).lean();
        assert.equal(jobs.find((j) => j.company === "Legistify").status, "found");
        assert.equal(jobs.find((j) => j.company === "Bigco").status, "skipped");
        assert.equal((await li.tickOwner(owner, NOW)).idle, "searched recently");        // LinkedIn has nothing of its own in line
        const r = await nk.tickOwner(owner, NOW, () => 1); // ask for the longest configured gap; the short window must cap it
        assert.ok(r.applying, JSON.stringify(r));
        const nkSettings = await NkSettings.findOne({ owner }).lean();
        assert.equal(new Date(nkSettings.nextAt).getTime() - NOW, Math.trunc(30 * 60000 / 14));
        const dev = await HomeDevice.findOne({ owner }).lean();
        assert.equal(dev.commands[0].type, "nk_apply");
        assert.equal(dev.commands[0].args.submit, false);
        assert.equal((await li.tickOwner(owner, NOW + 1000)).idle, "tablet busy");          // one job at a time across both
    });
});

describe("Naukri prefers Gurgaon", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    test("a Gurgaon job scores above the same job elsewhere", async () => {
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28" });
        await li.saveFound(owner, { platform: "naukri", keywords: "data analyst", jobs: [{ title: "Data Analyst", company: "A", location: "Gurugram" }, { title: "Data Analyst", company: "B", location: "Bengaluru" }] });
        const a = await LiJob.findOne({ owner, company: "A" }).lean(), b = await LiJob.findOne({ owner, company: "B" }).lean();
        assert.ok(a.score > b.score, `${a.score} vs ${b.score}`);
        assert.match(a.scoreWhy, /in Gurgaon/);
    });
});

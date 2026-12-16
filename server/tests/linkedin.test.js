require("./fixtures/me");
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
const weakRead = [{ title: "Truck Driver", company: "Weak Co" }];   // one card read, none of it in line

describe("prebuilt answers (liSeed)", () => {
    test("years with a skill: your stated years (Python 2), a skill it lacks is 0, an unknown skill is left to the model", () => {
        assert.equal(seed.seedAnswer("How many years of work experience do you have with Python?*", P).answer, "2");
        assert.equal(seed.seedAnswer("How many years of work experience do you have with MongoDB?*", P).answer, "1");
        assert.equal(seed.seedAnswer("How many years of work experience do you have with Kubernetes?", P).answer, "0");
        assert.notEqual((seed.seedAnswer("How many years of work experience do you have with Zorblax?", P) || {}).key, "years_skill");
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
    });
    test("a number field keeps only the number", () => {
        assert.equal(brain.fit("about 3 years", { kind: "number" }), "3");
        assert.equal(brain.fit("3,00,000", { kind: "number" }), "300000");
    });
    test("a question you answered before is matched even when worded a little differently", async () => {
        const bank = [{ _id: 1, norm: brain.norm("What is your notice period in days?"), kind: "number", status: "answered", answer: "30", source: "telegram" }];
        const r = await brain.answerField({ label: "Notice period in days?*", kind: "number", required: true }, { profile: P, bank, complete: noModel });
        assert.equal(r.answer, "30");
        assert.equal(r.source, "telegram");
    });
    test("an unknown personal question is dismissed and never sent to a model", async () => {
        let called = false;
        const r = await brain.answerField({ label: "What is your expected CTC?", kind: "number", required: true }, { profile: { ...P, expectedCtcAnnual: null }, bank: [], complete: async () => { called = true; return { provider: "x", text: '{"answer":"900000","sure":true}' }; } });
        assert.equal(r.skip, true);
        assert.equal(r.discard, true);
        assert.equal(called, false);
    });
    test("the model answers what the rules do not know, only when it is sure and the answer fits", async () => {
        const field = { label: "Would you be able to contribute to a Node.js backend role?", kind: "choice", options: ["Yes", "No"], required: true };
        const sure = await brain.answerField(field, { profile: P, bank: [], complete: async () => ({ provider: "claude", text: '{"answer":"Yes","sure":true,"evidence":"node.js 1y"}' }) });
        assert.deepEqual([sure.answer, sure.source], ["Yes", "llm"]);
        const unsure = await brain.answerField(field, { profile: P, bank: [], complete: async () => ({ provider: "claude", text: '{"answer":"UNKNOWN","sure":false}' }) });
        assert.equal(unsure.discard, true);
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
        { status: "answered", answer: "Acme Pay", text: "Current company", norm: "current company" },
        { status: "answered", answer: "Yes", text: "Have you worked with Python?", norm: "have you worked with python" },
        { status: "answered", answer: "I shipped backend APIs at Acme Pay.", text: "Tell us about a backend project", norm: "tell us about a backend project" }
    ];
    const field = { label: "Do you know SQL?", kind: "choice", options: ["Yes", "No"] };
    test("the cloud prompt has skills, but not your name, employer, school, city, contacts or personal answers", () => {
        const cloud = brain.modelPrompt(field, P, bank, { cloud: true });
        assert.match(cloud, /Skills with years: .*python/);
        assert.match(cloud, /Have you worked with Python\? => Yes/);
        for (const secret of [P.fullName, P.firstName, P.currentCompany, P.university, String(P.cgpa), P.city, P.email, P.phone, "800000", "Acme Pay"]) assert.ok(!cloud.includes(secret), `leaked: ${secret}`);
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
        const r = await brain.answerField({ label: "Why do you want to join us?", kind: "text", required: true }, { profile: require("./fixtures/me"), bank: [], complete: noModel });
        assert.equal(r.answer, require("./fixtures/me").seedAnswers.find((x) => x.text === "why do you want to join").answer);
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
    const setup = async () => { await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", batchRefill: false }); };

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

    test("a new day puts aside yesterday's waiting jobs and searches fresh; a job found again comes back; queued ones stay", async () => {
        await setup(); await tablet();
        await LiSettings.updateOne({ owner }, { $set: { lastSearchAt: new Date(NOW - 60000) } });      // searched a minute ago
        const old = new Date(NOW - 26 * 3600e3);
        const base = { owner, platform: "linkedin", score: 1, attempts: 0, events: [], createdAt: old, updatedAt: old };
        await LiJob.collection.insertMany([
            { ...base, key: li.keyOf("Machine Learning Engineer", "Yesterday Co"), title: "Machine Learning Engineer", company: "Yesterday Co", status: "found" },
            { ...base, key: "old|queued", title: "Data Scientist", company: "Queued Co", status: "queued" }
        ]);
        await LiJob.create({ owner, key: "new|found", title: "AI Engineer", company: "Today Co", status: "found", score: 1 });
        const r = await li.tickOwner(owner, NOW);
        const by = async (key) => LiJob.findOne({ owner, key }).lean();
        const OLD = li.keyOf("Machine Learning Engineer", "Yesterday Co");
        assert.equal((await by(OLD)).status, "skipped");
        assert.match((await by(OLD)).result, /^Put aside: /);
        assert.ok(["queued", "applying"].includes((await by("old|queued")).status), "a job you queued yourself stays (and goes first)");
        assert.equal((await by("old|queued")).result || "", "");
        assert.equal((await by("new|found")).status, "found", "today's job stays");
        assert.equal((await LiSettings.findOne({ owner }).lean()).lineDay, "2026-11-28");
        assert.ok(r.applying || r.searching, JSON.stringify(r));
        // the same day: nothing more is put aside
        await LiJob.collection.insertOne({ ...base, key: "old|second", title: "ML Engineer", company: "Second Co", status: "found" });
        await HomeDevice.updateOne({ owner }, { $set: { "commands.$[].status": "done" } });
        await li.tickOwner(owner, NOW + 1000);
        assert.equal((await by("old|second")).status, "found", "only the day's first run puts jobs aside");
        // today's search finds yesterday's job again: back in line
        await li.saveFound(owner, { keywords: "ml engineer", location: "Gurugram", jobs: [{ title: "Machine Learning Engineer", company: "Yesterday Co" }] });
        const back = await by(OLD);
        assert.equal(back.status, "found");
        assert.equal(back.result, "");
    });

    test("with 3 or fewer in line, the gap between two applications is used to search again", async () => {
        await setup(); await tablet();
        await LiSettings.updateOne({ owner }, { $set: { nextAt: new Date(NOW + 10 * 60000), lastSearchAt: new Date(NOW - 60 * 60000) } });
        await LiJob.create({ owner, key: "low|one", title: "Machine Learning Engineer", company: "Low Co", status: "found", score: 1 });
        const r = await li.tickOwner(owner, NOW);
        assert.ok(r.searching, JSON.stringify(r));
    });
    test("with more than seven strong matches in line, the gap is waited out and no search runs in the middle of applying", async () => {
        await setup(); await tablet();
        await LiSettings.updateOne({ owner }, { $set: { nextAt: new Date(NOW + 10 * 60000), lastSearchAt: new Date(NOW - 5 * 60000), searchesVersion: 6 } });
        for (let i = 0; i < 8; i++) await LiJob.create({ owner, key: `many|${i}`, title: "Machine Learning Engineer", company: `Many ${i}`, status: "found", score: 1 });
        assert.deepEqual(await li.tickOwner(owner, NOW), { idle: "waiting for the gap" });
        await LiSettings.updateOne({ owner }, { $set: { lastSearchAt: new Date(NOW - 25 * 60000) } });
        assert.deepEqual(await li.tickOwner(owner, NOW + 61000), { idle: "waiting for the gap" });
    });

    test("a line of seven or fewer is refilled by searches before the next application; a healthy line is not", async () => {
        await setup(); await tablet();
        await LiSettings.updateOne({ owner }, { $set: { batchRefill: true, lastSearchAt: new Date(NOW - 10 * 60000), searchesVersion: 6 } });
        for (let i = 0; i < 3; i++) await LiJob.create({ owner, key: `few|${i}`, title: "Machine Learning Engineer", company: `Few ${i}`, status: "found", score: 1 });
        assert.ok((await li.tickOwner(owner, NOW)).searching);
    });

    test("a full line no longer stops the search for new jobs, and a company card is opened while few forms wait", async () => {
        await setup(); await tablet();
        for (let i = 0; i < 7; i++) await LiJob.create({ owner, key: `full|${i}`, title: "Machine Learning Engineer", company: `Full ${i}`, status: "found", score: 1 });
        const company = await LiJob.create({ owner, key: "own|site", title: "AI Engineer", company: "Own Site Co", status: "found", score: 0.6, easyApply: false });
        await LiSettings.updateOne({ owner }, { $set: { lastSearchAt: new Date(NOW), searchesVersion: 6 } });
        assert.equal((await li.tickOwner(owner, NOW)).applying, String(company._id));
    });

    test("with company sites off, a company-site card is never opened and no search asks for them", async () => {
        await setup(); await tablet();
        await require("../models/jobAutopilotSettings").updateOne({ owner }, { $set: { companyOn: false } }, { upsert: true });
        await LiJob.create({ owner, key: "off|site", title: "AI Engineer", company: "Own Site Co", status: "found", score: 1, easyApply: false });
        await LiSettings.updateOne({ owner }, { $set: { lastSearchAt: new Date(NOW - 60 * 60000), searchesVersion: 6 } });
        const r = await li.tickOwner(owner, NOW);
        assert.ok(r.searching, JSON.stringify(r));
        const sent = (await require("../models/homeDevice").findOne({ owner, kind: "hub" }).lean()).commands;
        assert.deepEqual(sent.map((c) => [c.type, Boolean(c.args.companySite)]), [["li_search", false]]);
        await require("../models/jobAutopilotSettings").deleteMany({ owner });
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

    test("every default search is one job role: no OR query, no repeats", () => {
        const keys = LiSettings.DEFAULT_SEARCHES.map(li.searchKey);
        assert.equal(new Set(keys).size, keys.length);
        assert.ok(LiSettings.DEFAULT_SEARCHES.length >= 20);
        for (const x of LiSettings.DEFAULT_SEARCHES) assert.ok(x.keywords && !/\sOR\s/.test(x.keywords), x.keywords);
    });

    test("a combined query is split into its roles (location and on/off kept, repeats collapse, a plain query is untouched)", () => {
        assert.deepEqual(li.splitSearches([
            { keywords: '"AI Engineer" OR "Junior AI Engineer" OR ("ML Engineer")', location: "Pune", on: false },
            { keywords: "AI Engineer", location: "Pune" },
            { keywords: '"Exact Phrase"', location: "" },
            { keywords: "  " }
        ]), [
            { keywords: "AI Engineer", location: "Pune", on: false },
            { keywords: "Junior AI Engineer", location: "Pune", on: false },
            { keywords: "ML Engineer", location: "Pune", on: false },
            { keywords: '"Exact Phrase"', location: "", on: true }
        ]);
    });

    test("an account saved with combined queries moves to one role per search, once; later combined saves are split too", async () => {
        await LiSettings.create({ owner, searchesVersion: 3, searchIndex: 5, searches: [{ keywords: '"Data Analyst" OR "BI Analyst"', location: "" }, { keywords: "Custom Role", location: "Delhi" }] });
        const s = await li.settingsOf(owner);
        assert.equal(s.searchesVersion, 7);
        assert.equal(s.searchIndex, 0);
        const words = s.searches.map((x) => x.keywords);
        assert.deepEqual(words.slice(0, 3), ["Data Analyst", "BI Analyst", "Custom Role"]);
        assert.equal(s.searches[2].location, "Delhi");
        assert.ok(words.includes("AI Engineer"));                                   // the default roles it lacked came in once
        assert.equal(new Set(s.searches.map(li.searchKey)).size, s.searches.length);
        assert.ok(s.searches.every((x) => !/\sOR\s/.test(x.keywords)));
        assert.deepEqual((await LiSettings.findOne({ owner }).lean()).searches.map((x) => x.keywords), words);   // saved, not only returned
        await LiSettings.updateOne({ owner }, { $push: { searches: { keywords: "Python Developer OR Backend Developer", location: "", on: true } } });
        const again = await li.settingsOf(owner);
        assert.ok(again.searches.every((x) => !/\sOR\s/.test(x.keywords)));
        assert.equal(again.searches.filter((x) => x.keywords === "Python Developer").length, 1);
    });

    test("the tablet is sent one job role at a time, never an OR query", async () => {
        await setup(); await tablet();
        const r = await li.tickOwner(owner, NOW);
        assert.equal(r.searching, "AI Engineer");
        const cmd = (await HomeDevice.findOne({ owner }).lean()).commands.find((c) => c.type === "li_search");
        assert.equal(cmd.args.keywords, "AI Engineer");
    });

    test("a role that gives too little is followed by its week fallback and then the next role on the very next ticks", async () => {
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", searchesVersion: 5, searches: [{ keywords: "AI Engineer" }, { keywords: "Data Analyst" }] });
        await tablet();
        const done = () => HomeDevice.updateOne({ owner }, { $set: { "commands.$[].status": "done" } });
        const first = await li.tickOwner(owner, NOW);
        assert.deepEqual([first.searching, first.window], ["AI Engineer", "day"]);
        await li.saveFound(owner, { keywords: "AI Engineer", location: "", window: "day", jobs: weakRead });      // nothing fits
        assert.equal((await LiSettings.findOne({ owner }).lean()).lastSearchAt, null);
        await done();
        const second = await li.tickOwner(owner, NOW + 60000);                     // next minute, not 3 to 15 minutes later
        assert.deepEqual([second.searching, second.window], ["AI Engineer", "week"]);
        await li.saveFound(owner, { keywords: "AI Engineer", location: "", window: "week", jobs: weakRead });
        await done();
        const third = await li.tickOwner(owner, NOW + 120000);
        assert.equal(third.searching, "Data Analyst");
    });

    test("quick move-on has a budget: after QUICK_BUDGET searches in half an hour the usual 3 to 15 minute pace is kept", async () => {
        const LiLog = require("../models/liLog");
        await LiLog.deleteMany({});
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", searchesVersion: 5, lastSearchAt: new Date(NOW), searches: [{ keywords: "AI Engineer" }, { keywords: "Data Analyst" }] });
        const weak = (kw) => li.saveFound(owner, { keywords: kw, location: "", window: "day", jobs: weakRead });
        for (let i = 0; i < li.QUICK_BUDGET; i++) await weak("AI Engineer");                     // each one writes its own log line
        assert.equal((await LiSettings.findOne({ owner }).lean()).lastSearchAt, null, "still within the budget: the next role goes at once");
        await LiSettings.updateOne({ owner }, { $set: { lastSearchAt: new Date(NOW), searchesVersion: 6 } });
        await weak("Data Analyst");                                                              // one more than the budget in 30 minutes
        assert.equal(new Date((await LiSettings.findOne({ owner }).lean()).lastSearchAt).getTime(), NOW, "over the budget: the usual pace");
        await LiLog.deleteMany({});
    });

    test("a job found by an old combined query is found again by its title, one found by a single role by that role", async () => {
        assert.equal(li.searchToFind({ title: "Data Analyst", search: '"Data Analyst" OR "BI Analyst"' }), "Data Analyst");
        assert.equal(li.searchToFind({ title: "Associate Data Analyst", search: "Data Analyst" }), "Data Analyst");
        assert.equal(li.searchToFind({ title: "ML Engineer", search: "" }), "ML Engineer");
        await setup(); await tablet();
        await LiJob.create({ owner, key: "legacy|co", title: "Python Developer", company: "Legacy Co", search: '"Python Developer" OR "Backend Developer"', status: "found", score: 1 });
        const r = await li.tickOwner(owner, NOW);
        assert.ok(r.applying, JSON.stringify(r));
        const cmd = (await HomeDevice.findOne({ owner }).lean()).commands.find((c) => c.type === "li_apply");
        assert.equal(cmd.args.search, "Python Developer");
    });

    test("a job link the tablet read is kept (clean, LinkedIn only, never wiped) and sent back so the job is opened directly", async () => {
        assert.equal(li.cleanJobUrl("https://linkedin.com/jobs/view/data-analyst-at-acme-4123456789?trk=x"), "https://www.linkedin.com/jobs/view/4123456789/");
        assert.equal(li.cleanJobUrl("https://www.linkedin.com/jobs/search/?keywords=a&currentJobId=4123456789&f_AL=true"), "https://www.linkedin.com/jobs/view/4123456789/");
        for (const bad of ["http://www.linkedin.com/jobs/view/4123456789", "https://evil.com/jobs/view/4123456789", "https://www.linkedin.com.evil.com/jobs/view/4123456789", "https://www.linkedin.com/jobs/view/12/", "", null]) assert.equal(li.cleanJobUrl(bad), "", String(bad));
        await setup(); await tablet();
        await li.saveFound(owner, { keywords: "Python Developer", location: "", window: "day", jobs: [{ title: "Python Developer", company: "Link Co", easyApply: true, url: "https://www.linkedin.com/jobs/view/4123456789/?refId=x" }, { title: "Python Developer", company: "NoLink Co", easyApply: true, url: "https://evil.com/jobs/view/4123456789" }] });
        assert.equal((await LiJob.findOne({ owner, title: "Python Developer", company: "Link Co" }).lean()).jobUrl, "https://www.linkedin.com/jobs/view/4123456789/");
        assert.equal((await LiJob.findOne({ owner, company: "NoLink Co" }).lean()).jobUrl, "", "a link to another site is not kept");
        // The same job read again without a link keeps the one it has.
        await li.saveFound(owner, { keywords: "Python Developer", location: "", window: "day", jobs: [{ title: "Python Developer", company: "Link Co", easyApply: true }] });
        assert.equal((await LiJob.findOne({ owner, company: "Link Co" }).lean()).jobUrl, "https://www.linkedin.com/jobs/view/4123456789/");
        await LiJob.updateOne({ owner, company: "NoLink Co" }, { $set: { status: "skipped" } });
        const r = await li.tickOwner(owner, NOW);
        assert.ok(r.applying, JSON.stringify(r));
        const cmd = (await HomeDevice.findOne({ owner }).lean()).commands.find((c) => c.type === "li_apply");
        assert.equal(cmd.args.url, "https://www.linkedin.com/jobs/view/4123456789/");
    });

    test("a search that read no card at all does not rest its role or move on at once; the one-time reset wakes roles rested by it", async () => {
        const LiLog = require("../models/liLog");
        await LiLog.deleteMany({});
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", searchesVersion: 5, lastSearchAt: new Date(NOW), searches: [{ keywords: "Software Engineer" }, { keywords: "Data Analyst" }] });
        for (let i = 0; i < 3; i++) await li.saveFound(owner, { keywords: "Software Engineer", location: "", window: i % 2 ? "week" : "day", jobs: [] });
        const s = await LiSettings.findOne({ owner }).lean();
        assert.equal(((s.searchStats || {})[li.searchKey({ keywords: "Software Engineer", location: "" })] || {}).zero || 0, 0, "reading nothing is not a run with nothing new");
        assert.equal(new Date(s.lastSearchAt).getTime(), NOW, "and the next role does not go at once");
        assert.equal(li.pickSearch({ ...s, searchIndex: 0 }, s.searches, NOW + 3600e3).keywords, "Software Engineer", "so the role is not resting");
        await LiLog.deleteMany({}); await LiSettings.deleteMany({});
        // Version 4 settings with roles rested by earlier empty reads: reset once.
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", searchesVersion: 4, lastSearchAt: new Date(NOW), searchStats: { "software engineer|": { zero: 2, at: new Date(NOW), last: 0, window: "week" } }, searches: [{ keywords: "Software Engineer" }] });
        const woke = await li.settingsOf(owner);
        assert.equal(woke.searchesVersion, 7);
        assert.deepEqual(woke.searchStats, {});
        assert.equal((await LiSettings.findOne({ owner }).lean()).lastSearchAt, null);
        assert.equal((await li.settingsOf(owner)).searchesVersion, 7, "only once");
    });

    test("the tablet's own trouble (LinkedIn would not open, nothing on screen) puts the job back in line instead of failing it", async () => {
        assert.ok(li.tabletTrouble("failed: LinkedIn's job search did not open (screen: ). Is LinkedIn signed in?"));
        assert.ok(li.tabletTrouble("failed: The form closed by itself (screen: )"));
        assert.ok(li.tabletTrouble("failed: Took too long (screen: Jobs | Home)"));
        assert.ok(!li.tabletTrouble("failed: Could not fill “Phone” on 2/3 pages"));
        assert.ok(!li.tabletTrouble("not_found: The job was not in LinkedIn's search any more"));
        await setup(); await tablet();
        await LiJob.create({ owner, key: "trouble|co", title: "Python Developer", company: "Trouble Co", status: "found", score: 1 });
        const r = await li.tickOwner(owner, NOW);
        assert.ok(r.applying, JSON.stringify(r));
        const device = await HomeDevice.findOne({ owner }).lean();
        const cmd = device.commands.find((c) => c.type === "li_apply");
        const ack = (id, msg) => li.onAck(device, { id, ok: false, message: msg }, NOW + 90e3);
        const out = await ack(cmd.id, "failed: LinkedIn's job search did not open (screen: ). Is LinkedIn signed in?");
        assert.equal(out.kind, "retry");
        const job = await LiJob.findOne({ owner, key: "trouble|co" }).lean();
        assert.equal(job.status, "found", "back in line");
        assert.equal(new Date((await LiSettings.findOne({ owner }).lean()).nextAt).getTime(), NOW + 90e3 + 5 * 60e3, "applying waits 5 minutes");
        // The third try that still finds the tablet in trouble fails it for good.
        await LiJob.updateOne({ _id: job._id }, { $set: { status: "applying", commandId: cmd.id, attempts: 3 } });
        const last = await ack(cmd.id, "failed: LinkedIn's job search did not open (screen: ). Is LinkedIn signed in?");
        assert.equal(last.kind, "failed");
        assert.equal((await LiJob.findOne({ _id: job._id }).lean()).status, "failed");
    });

    test("a role that gives enough keeps the usual pace", async () => {
        await LiSettings.create({ owner, enabled: true, from: "00:00", to: "23:59", lastLearnDay: "2026-11-28", searchesVersion: 5, lastSearchAt: new Date(NOW), searches: [{ keywords: "ML Engineer" }, { keywords: "Data Analyst" }] });
        for (let i = 0; i < 12; i++) await LiJob.create({ owner, key: `stock|${i}`, title: "Machine Learning Engineer", company: `Stock ${i}`, status: "found", score: 1 });
        const jobs = [1, 2, 3, 4, 5].map((i) => ({ title: "Machine Learning Engineer", company: `Good Co ${i}` }));
        await li.saveFound(owner, { keywords: "ML Engineer", location: "", window: "day", jobs });
        assert.equal(new Date((await LiSettings.findOne({ owner }).lean()).lastSearchAt).getTime(), NOW);
    });

    test("an urgent refill (line of 7 or fewer) goes on with the next search at once until about 10 more jobs joined", async () => {
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", searchesVersion: 5, lastSearchAt: new Date(NOW), searches: [{ keywords: "ML Engineer" }, { keywords: "Data Analyst" }] });
        const jobs = [1, 2, 3, 4, 5].map((i) => ({ title: "Machine Learning Engineer", company: `Good Co ${i}` }));
        await li.saveFound(owner, { keywords: "ML Engineer", location: "", window: "day", jobs });
        assert.equal((await LiSettings.findOne({ owner }).lean()).lastSearchAt, null);
    });

    test("nothing LinkedIn starts while a WhatsApp command runs on the tablet or a reminder is queued; a routine sender message takes its turn too", async () => {
        await setup();
        await tablet([{ id: "x1", type: "send_wa", args: {}, status: "sent", createdAt: new Date(NOW - 60000) }]);
        assert.deepEqual(await li.tickOwner(owner, NOW), { idle: "tablet busy" });
        await HomeDevice.deleteMany({}); await tablet();
        await WaSend.create({ owner, status: "queued", kind: "reminder", queuedAt: new Date(NOW - 60000) });
        assert.deepEqual(await li.tickOwner(owner, NOW), { idle: "a reminder is being sent" });
        await WaSend.deleteMany({});
        await WaSend.create({ owner, status: "queued", queuedAt: new Date(NOW - 60000) });          // the routine sender: one after another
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
        await LiSettings.updateOne({ owner }, { $set: { lastSearchAt: new Date(NOW), searchesVersion: 6 } });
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

    test("resume-supported experience is auto-filled; unknown personal fields are dismissed without Telegram", async () => {
        await setup();
        await LiSettings.updateOne({ owner }, { $set: { profile: { expectedCtcAnnual: null } } });
        const job = await LiJob.create({ owner, key: "ml|acme", title: "ML Engineer", company: "Acme", status: "applying" });
        const r = await li.answerPage(owner, job._id, { page: "3/4", fields: [
            { label: "How many years of work experience do you have with Python?", kind: "number" },
            { label: "What is your expected CTC?", kind: "number" }
        ] }, { complete: noModel });
        assert.deepEqual(r.answers.map((a) => a.answer), ["1"]);   // capped at the total experience (1 year): no form gets more
        assert.deepEqual(r.missing, []);
        assert.equal((await LiJob.findById(job._id)).status, "applying");
        const q = await LiQuestion.findOne({ owner, text: "What is your expected CTC?" }).lean();
        assert.equal(q.status, "ignored");
        assert.match(q.ignoredReason, /personal|profile/i);
        assert.equal(await LiQuestion.countDocuments({ owner, status: "pending" }), 0);
    });

    test("an unsupported old resume-rule experience value is discarded instead of repeatedly asking", async () => {
        await setup();
        const label = "How many years of work experience do you have with Software Engineering Practices?";
        await LiQuestion.create({ owner, norm: require("../utils/liBrain").norm(label), kind: "number", text: label, status: "answered", answer: "1", source: "seed" });
        const job = await LiJob.create({ owner, key: "ai|fin2", title: "AI Engineer", company: "Fin", status: "applying" });
        const r = await li.answerPage(owner, job._id, { page: "3/4", fields: [{ label, kind: "number" }] }, { complete: noModel });
        assert.deepEqual(r.missing, []);
        const q = await LiQuestion.findOne({ owner, text: label }).lean();
        assert.equal(q.status, "ignored");
        assert.match(q.ignoredReason, /not evidenced/i);
        assert.equal((await LiJob.findById(job._id)).status, "applying");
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

    test("a company-site card stays in line at night, and a company-site search brings back one scored out before", async () => {
        await setup();
        await LiJob.create([{ owner, key: "1", title: "Data Scientist", company: "c", status: "found", easyApply: false, score: 0.5 },
            { owner, key: li.keyOf("Data Scientist", "d"), title: "Data Scientist", company: "d", status: "skipped", easyApply: false, score: 0, scoreWhy: "not Easy Apply" }]);
        await li.saveFound(owner, { keywords: "data scientist", companySite: true, jobs: [{ title: "Data Scientist", company: "d", easyApply: false }] });
        assert.equal((await LiJob.findOne({ owner, company: "d" }).lean()).status, "found");
        await li.learn(owner, { now: NOW });
        assert.equal((await LiJob.findOne({ owner, company: "c" }).lean()).status, "found");
        // Any later search that sees it again leaves its score as it is: it is not put out for having no Easy Apply.
        await li.saveFound(owner, { keywords: "data scientist", jobs: [{ title: "Data Scientist", company: "d", easyApply: false }] });
        assert.ok((await LiJob.findOne({ owner, company: "d" }).lean()).score >= 0.35);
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
    test("years with an unknown skill is not answered with total experience; an old rule answer is not reused", async () => {
        const seedM = require("../utils/liSeed"), brainM = require("../utils/liBrain");
        const p = { ...seedM.DEFAULT_PROFILE };
        assert.equal(seedM.seedAnswer("How many years of work experience do you have with Machine Tools?", p), null);
        assert.equal(seedM.seedAnswer("How many years of work experience do you have with Python (Programming Language)?", p).answer, "2");
        assert.equal(seedM.seedAnswer("What is your total experience?", p).answer, "1");
        const label = "How many years of work experience do you have with Machine Tools?";
        const old = [{ _id: "x", norm: brainM.norm(label), kind: "number", status: "answered", answer: "1", source: "seed" }];
        const r = await brainM.answerField({ label, kind: "number", required: true }, { profile: p, bank: old, complete: async () => null });
        assert.equal(r.discard, true, JSON.stringify(r));
        const mine = [{ ...old[0], answer: "0", source: "telegram" }];
        assert.equal((await brainM.answerField({ label, kind: "number", required: true }, { profile: p, bank: mine })).answer, "0");
    });
});

describe("Try again", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });
    test("a job tried before and put back in line (attempts back to 0) is sent to the tablet again", async () => {
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", lastSearchAt: new Date(NOW), batchRefill: false });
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
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", lastSearchAt: new Date(NOW), batchRefill: false });
        await HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW), commands: [] });
        await LiJob.create({ owner, key: "a|b", title: "AI Engineer", company: "B", status: "queued" });
    });
    test("no form starts right before a due reminder; a routine WhatsApp message (P3) due soon does not stop it, and it goes once the reminder is past", async () => {
        await WaSettingsM.create({ owner, enabled: true, nextDueAt: new Date(NOW + 3 * 60000) });
        assert.ok((await li.tickOwner(owner, NOW)).applying, "the routine sender's next message does not hold LinkedIn");
        await LiJob.updateOne({ owner, key: "a|b" }, { $set: { status: "queued" } });
        await HomeDevice.updateOne({ owner }, { $set: { commands: [] } }); await LiSettings.updateOne({ owner }, { $set: { nextAt: null } });
        await ReminderM.create({ owner, status: "scheduled", contact: "mom", dueAt: new Date(NOW + 2 * 60000), text: "x" });
        assert.equal((await li.tickOwner(owner, NOW)).idle, "a reminder is due soon");
        await ReminderM.deleteMany({});
        assert.ok((await li.tickOwner(owner, NOW)).applying);
    });
});

describe("AI providers auto-answer supported questions", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

    test("local Ollama answers first (Groq is only the backup) and can fill a resume-grounded text field", async () => {
        const calls = [];
        const complete = async (_system, _prompt, options) => {
            calls.push(options);
            if (options.only === "local") return { provider: "local", text: JSON.stringify({ answer: "I inspect logs, reproduce the issue, and test the fix.", sure: true, evidence: "production backend experience" }) };
            return null;
        };
        const field = { label: "Describe your approach to debugging backend APIs", kind: "text", required: true, value: "" };
        const result = await brain.answerField(field, { profile: P, bank: [], complete });
        assert.equal(result.source, "llm");
        assert.equal(result.provider, "local");
        assert.match(result.answer, /inspect logs/);
        assert.equal(calls[0].only, "local");
        assert.equal(calls.length, 1, "a usable local answer means the cloud is never called");

        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28" });
        const job = await LiJob.create({ owner, key: "w|s", title: "Backend Engineer", company: "S", status: "applying" });
        const page = await li.answerPage(owner, job._id, { page: "2/3", fields: [field] }, { complete });
        assert.deepEqual(page.missing, []);
        assert.equal(page.answers[0].source, "llm");
        const saved = await LiQuestion.findOne({ owner, text: field.label }).lean();
        assert.equal(saved.status, "answered");
        assert.equal(saved.aiProvider, "local");
    });

    test("the next provider is tried when Groq returns UNKNOWN and model evidence must be quoted", async () => {
        const attempts = [];
        const field = { label: "Why does this backend role fit your experience?", kind: "text", required: true };
        const result = await brain.askModel(field, { ...P, skillYears: { python: 1 } }, [], {
            providers: ["groq", "claude"],
            complete: async (_system, _prompt, options) => {
                attempts.push(options.only);
                if (options.only === "groq") return { provider: "groq", text: '{"answer":"UNKNOWN","sure":false}' };
                return { provider: "claude", text: '{"answer":"The role aligns with my production backend experience.","sure":true,"evidence":"production backend experience"}' };
            }
        });
        assert.deepEqual(attempts, ["groq", "claude"]);
        assert.equal(result.provider, "claude");
        const fabricated = await brain.askModel(field, { ...P, skillYears: { python: 1 } }, [], {
            providers: ["claude"],
            complete: async () => ({ provider: "claude", text: '{"answer":"I led a 20-person team","sure":true,"evidence":"20-person team"}' })
        });
        assert.equal(fabricated, null);
    });

    test("an old personal question is auto-dismissed and an AI-answerable question is saved and releases its job", async () => {
        await LiSettings.updateOne({ owner }, { $set: { enabled: true, lastLearnDay: "2026-11-28" } }, { upsert: true });   // an earlier test's background work may have made the row
        const project = await LiQuestion.create({ owner, norm: brain.norm("Tell us about a machine learning project"), kind: "text", text: "Tell us about a machine learning project", status: "pending", source: "telegram" });
        const gender = await LiQuestion.create({ owner, norm: brain.norm("What is your Aadhaar number?"), kind: "text", text: "What is your Aadhaar number?", status: "pending", source: "telegram" });
        const j1 = await LiJob.create({ owner, key: "p|one", title: "ML Engineer", company: "One", status: "needs_answer", waitingFor: [project._id] });
        const j2 = await LiJob.create({ owner, key: "p|two", title: "ML Engineer", company: "Two", status: "needs_answer", waitingFor: [gender._id] });
        const result = await li.autoResolvePendingQuestions(owner, { limit: 10, complete: async (_system, _prompt, options) => options.only === "local" ? null : ({
            provider: "groq",
            text: JSON.stringify({ answer: "I built a network intrusion detector using scikit-learn and Flask.", sure: true, evidence: "network intrusion detection" })
        }) });
        assert.equal(result.answered, 1);
        assert.equal(result.ignored, 1);
        assert.equal(result.remaining, 0);
        assert.equal((await LiQuestion.findById(project._id)).status, "answered");
        assert.equal((await LiQuestion.findById(project._id)).source, "llm");
        assert.equal((await LiQuestion.findById(gender._id)).status, "ignored");
        assert.equal((await LiJob.findById(j1._id)).status, "queued");
        assert.equal((await LiJob.findById(j2._id)).status, "queued");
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
        assert.ok(lines.some((l) => l.src === "server" && l.step === "page" && l.data.fields[0].answer === "testa@example.com"));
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
    test("its default searches are the same single job roles as LinkedIn's, and a combined query saved earlier is split once", async () => {
        const fresh = await nk.settingsOf(owner);
        assert.deepEqual(fresh.searches.map((x) => x.keywords), LiSettings.DEFAULT_SEARCHES.map((x) => x.keywords));
        await NkSettings.deleteMany({});
        await NkSettings.create({ owner, searchesVersion: 3, searchIndex: 4, searches: [{ keywords: '"Data Analyst" OR "BI Analyst"', location: "" }, { keywords: "Custom Role", location: "Delhi" }] });
        const s = await nk.settingsOf(owner);
        assert.equal(s.searchesVersion, 5);
        assert.deepEqual(s.searches.map((x) => x.keywords).slice(0, 3), ["Data Analyst", "BI Analyst", "Custom Role"]);
        assert.ok(s.searches.every((x) => !/\sOR\s/.test(x.keywords)));
        assert.equal(new Set(s.searches.map(li.searchKey)).size, s.searches.length);
        await NkSettings.deleteMany({});
    });

    test("a Naukri role that gives too little is followed by the next role on the next tick, one role at a time", async () => {
        await NkSettings.deleteMany({}); await HomeDevice.deleteMany({}); await LiSettings.deleteMany({}); await LiJob.deleteMany({});
        await NkSettings.create({ owner, enabled: true, searchesVersion: 5, from: "11:30", to: "12:30", searches: [{ keywords: "Data Analyst" }, { keywords: "AI Engineer" }] });
        await HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW), commands: [] });
        const done = () => HomeDevice.updateOne({ owner }, { $set: { "commands.$[].status": "done" } });
        const first = await nk.tickOwner(owner, NOW);
        assert.equal(first.searching, "Data Analyst");
        await li.saveFound(owner, { platform: "naukri", keywords: "Data Analyst", location: "", jobs: weakRead });      // nothing in line
        assert.equal((await NkSettings.findOne({ owner }).lean()).lastSearchAt, null);
        await done();
        const second = await nk.tickOwner(owner, NOW + 60000);                    // the next minute, not 3 to 15 minutes later
        assert.equal(second.searching, "AI Engineer");
        const cmd = (await HomeDevice.findOne({ owner }).lean()).commands.filter((c) => c.type === "nk_search").map((c) => c.args.keywords);
        assert.deepEqual(cmd, ["Data Analyst", "AI Engineer"]);
        for (const m of [NkSettings, LiSettings, LiJob, HomeDevice]) await m.deleteMany({});
    });

    test("its jobs are kept apart from LinkedIn's, experience above yours is skipped, and it shares the tablet", async () => {
        await LiSettings.create({ owner, enabled: true, lastLearnDay: "2026-11-28", searchesVersion: 5, lastSearchAt: new Date(NOW) });
        await NkSettings.create({ owner, enabled: true, searchesVersion: 5, lastSearchAt: new Date(NOW), from: "11:30", to: "12:00", dailyLimit: 15, gapMin: 5, gapMax: 10 });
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

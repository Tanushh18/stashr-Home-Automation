require("./fixtures/me");
const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const done = require("../utils/jobs/done");
const apps = require("../utils/jobs/applications");
const eventLog = require("../utils/eventLog");
const EventLog = require("../models/EventLog");
const JobDone = require("../models/jobDone");
const JobApplication = require("../models/jobApplication");
const LiJob = require("../models/liJob");

describe("the register of applied roles", () => {
    let mongod; const owner = new mongoose.Types.ObjectId();
    before(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); await JobDone.init(); });
    after(async () => { await mongoose.disconnect(); await mongod.stop(); });
    beforeEach(async () => { for (const m of [JobDone, JobApplication, LiJob, EventLog]) await m.deleteMany({}); });

    test("the same company and role is one application, whatever the city, the spelling of the company or the site", async () => {
        await done.remember(owner, { company: "Acme Pvt Ltd", title: "Data Analyst (Remote)", location: "Pune", via: "linkedin" });
        assert.match(await apps.duplicateOf(owner, { company: "Acme", title: "Data Analyst", location: "Delhi", applyUrl: "https://jobs.lever.co/acme/1" }), /Already applied/);
        assert.equal(await apps.duplicateOf(owner, { company: "Acme", title: "Data Engineer", location: "Pune", applyUrl: "https://jobs.lever.co/acme/2" }), "");
    });

    test("it is filled from what was applied before, once, and clearing the old jobs keeps it", async () => {
        const me = new mongoose.Types.ObjectId();
        await LiJob.collection.insertOne({ owner: me, key: "a|b", title: "ML Engineer", company: "Beta", status: "applied", platform: "linkedin", appliedAt: new Date("2026-12-01") });
        await done.backfill(me);
        await LiJob.deleteMany({});
        assert.equal(await done.isDone(me, "Beta", "ML Engineer"), true);
        assert.equal(await done.isDone(me, "Beta", "ML Engineer", "no-such-ref"), true);
    });

    test("a confirmation marks an unconfirmed entry confirmed and never adds a second one", async () => {
        const role = { company: "Gamma", title: "Backend Developer", ref: "app1" };
        await done.remember(owner, { ...role, confirmed: false });
        await done.remember(owner, role);
        const rows = await JobDone.find({ owner }).lean();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].confirmed, true);
        assert.equal(await done.isDone(owner, "Gamma", "Backend Developer", "app1"), false, "its own entry does not stop sending it again by hand");
    });

    test("an empty clean-up run and everyday outcomes are not errors", async () => {
        await apps.removeFailed(owner);
        eventLog.record("company-apply", "removed: Removed because it failed", "info");
        eventLog.record("linkedin", "result: not_found: The job was not in LinkedIn's search any more", "warn");
        eventLog.record("linkedin", "result: failed: could not fill the form", "warn");
        eventLog.record("tablet", "next: could not fill the form", "warn");
        eventLog.record("server", "POST /linkedin/questions/x/draft -> 503", "error");
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(await eventLog.today(), 1);
    });
});

test("a failed question is read out of the tablet's line and a company form's message", () => {
    const { parse } = require("../utils/formFailures");
    assert.deepEqual(parse("linkedin", "could not fill “Please enter your LinkedIn profile URL” (text): never found on screen again; the last screen showed:"), { label: "Please enter your LinkedIn profile URL", reason: "never found on screen again" });
    assert.equal(parse("company", "Could not fill: Is your primary programming language Go? (no option \"Python\"; typed \"Python\", list: empty)").label, "Is your primary programming language Go?");
    assert.equal(parse("linkedin", "page read: all fine"), null);
});

test("the company finder's board name, and abroad allowed only when asked for", () => {
    assert.equal(require("../utils/jobs/companyBot").slugOf("Acme Technologies Pvt. Ltd. (India)"), "acme");
    const { elsewhere } = require("../utils/jobs/discovery");
    assert.equal(elsewhere("London, United Kingdom", ["india"]), true);
    assert.equal(elsewhere("London, United Kingdom", ["india", "anywhere"]), false);
});

test("the tablet is told when a search or a job is for the company's own site", () => {
    const { cleanCommand } = require("../utils/home");
    assert.equal(cleanCommand("hub", "li_search", { keywords: "ml engineer", companySite: true }).args.companySite, true);
    assert.equal(cleanCommand("hub", "li_apply", { jobId: "a".repeat(24), title: "t", company: "c", companySite: true }).args.companySite, true);
});

test("a job that needs a security clearance is never in line", async () => {
    const { notWanted } = require("../utils/jobs/applications");
    assert.equal(await notWanted({ title: "Backend Software Engineer - TS/SCI", location: "Remote" }, { preferences: { countries: ["anywhere"] } }), "Needs a US security clearance");
    assert.equal(await notWanted({ title: "AI Sales Specialist", location: "India" }, { preferences: { targetRoles: ["AI Engineer"] } }), "A sales job");
});

test("a company-site job whose link was not read is listed to apply yourself, not counted as applied", async () => {
    const { MongoMemoryServer } = require("mongodb-memory-server");
    const mongoose = require("mongoose");
    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    try {
        const owner = new mongoose.Types.ObjectId();
        await require("../models/liJob").create({ owner, key: "a|b", title: "Analyst", company: "B", status: "external" });
        const list = await require("../utils/jobs/manual").manualJobs(owner);
        assert.deepEqual(list.map((j) => [j.company, j.why]), [["B", "The company's link could not be read from LinkedIn"]]);
        assert.equal(await require("../models/jobDone").countDocuments({ owner }), 0);
    } finally { await mongoose.disconnect(); await mongod.stop(); }
});

test("city spellings match, and a form that refused Submit is not counted", async () => {
    const vm = require("vm"), fs = require("fs"), path = require("path");
    const window = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "assets", "jobs", "jobfill.js"), "utf8"), { window, document: {}, location: {} });
    assert.equal(window.__sja.matchOption("Gurugram", ["Gurgaon, Haryana, India", "Delhi, India"], "Location"), "Gurgaon, Haryana, India");
    const { MongoMemoryServer } = require("mongodb-memory-server");
    const mongoose = require("mongoose");
    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    try {
        const A = require("../models/jobApplication");
        const id = new mongoose.Types.ObjectId();
        await A.collection.insertOne({ _id: id, owner: new mongoose.Types.ObjectId(), status: "submission_unconfirmed", error: { category: "rejected_on_submit" }, submission: { intentAt: new Date() } });
        await require("../utils/jobs/applications").recover();
        const a = await A.findById(id).lean();
        assert.equal(a.status, "failed");
        assert.equal(a.submission.intentAt, null);
    } finally { await mongoose.disconnect(); await mongod.stop(); }
});

test("a short company name is matched as a whole word, and wrong mail is taken off it", async () => {
    const { matchJob } = require("../utils/liGmailMonitor");
    assert.equal(matchJob([{ company: "Ema", title: "Engineer" }], Date.now(), "a@rubrik.com", "Thank you for your email"), null);
    const { MongoMemoryServer } = require("mongodb-memory-server");
    const mongoose = require("mongoose");
    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    try {
        const A = require("../models/jobApplication"), D = require("../models/jobDone"), done = require("../utils/jobs/done");
        const owner = new mongoose.Types.ObjectId(), id = new mongoose.Types.ObjectId();
        await A.collection.insertOne({ _id: id, owner, company: "Ema", status: "assessment_received", submission: { outcome: "confirmed", intentAt: new Date() }, emails: [{ eventType: "assessment", from: "x@hackerrankmail.com", subject: "Welcome to HackerRank" }] });
        await require("../utils/jobs/applications").repairEmailStatus(owner);
        assert.equal((await A.findById(id).lean()).status, "submitted");
        await done.remember(owner, { company: "B", title: "Analyst", ref: "r1", confirmed: false });
        await done.refuse(["r1"]);
        assert.equal((await D.findOne({ ref: "r1" }).lean()).via, "refused");
        assert.equal(await done.isDone(owner, "B", "Analyst"), false);
    } finally { await mongoose.disconnect(); await mongod.stop(); }
});

test("mail is read as its kind, adverts are not", () => {
    const { kindOf, matchJob } = require("../utils/liGmailMonitor");
    assert.equal(kindOf("Thank you for applying to Acme", "We will be in touch about next steps.", "", "no-reply@acme.com"), "confirmation");
    assert.equal(kindOf("Asha, your application was sent to Acme", "See the next steps.", "", "jobs-noreply@linkedin.com"), "confirmation");
    assert.equal(kindOf("Action required: complete your profile", "Acme needs a few details.", "", "jobs@acme.com"), "action");
    assert.equal(kindOf("Congrats! You're shortlisted for Paytm SBI RuPay card", "", "", "x@paytmoffers.in"), "");
    const at = Date.parse("2026-12-10T00:00:00Z");
    const jobs = [{ company: "Acme", title: "Engineer", applied: true, appliedAt: new Date(at) }];
    assert.equal(matchJob(jobs, at + 3600000, "a@acme.com", "Acme"), jobs[0]);
});

test("the model may only press an allowed button that the tablet listed", async () => {
    const { pickButton, allowed } = require("../utils/jobs/nav");
    const buttons = [{ text: "Sign in with Google" }, { text: "Share" }, { text: "Apply for This Job" }, { text: "Submit Application" }];
    assert.deepEqual(allowed(buttons, "open").map((b) => b.i), [2, 3]);
    assert.deepEqual(allowed([{ text: "Next" }, { text: "Submit" }], "submit").map((b) => b.i), [1]);
    assert.deepEqual(await pickButton({ buttons: [{ text: "Log in" }] }), { i: -1 });
});

test("an employer asked 'current (or most recent)' is answered, and a self-rating is never guessed", async () => {
    const seed = require("../utils/liSeed"), brain = require("../utils/liBrain");
    const profile = { currentCompany: "Acme Pay", github: "https://github.com/x" };
    for (const q of ["Who is your current (or most recent) employer?", "Who is your current or previous employer?"]) assert.equal(seed.seedAnswer(q, profile)?.answer, "Acme Pay", q);
    const r = await brain.answerField({ label: "How would you rate yourself in Java?", kind: "select", options: ["1", "8"], required: true }, { profile, bank: [], complete: async () => ({ text: "{\"sure\":true,\"answer\":\"8\"}" }) });
    assert.equal(r.skip, true);
});

test("a posting titled in Korean is not applied to", async () => {
    const apps = require("../utils/jobs/applications");
    assert.equal(await apps.notWanted({ title: "[쿠팡] Data Protection (주니어)", location: "Seoul, South Korea" }, { preferences: {} }), "Posted in a language you do not read");
});

test("only the chosen countries are wanted, and only English postings", async () => {
    const apps = require("../utils/jobs/applications");
    const prefs = { countries: ["india", "united states", "united kingdom", "united arab emirates", "canada", "germany"] };
    for (const loc of ["Bengaluru", "London, UK", "Dubai", "Toronto, Canada", "Berlin", "New York, NY", "Remote"]) assert.equal(await apps.notWanted({ title: "Data Analyst", location: loc }, { preferences: prefs }), "", loc);
    for (const loc of ["Seoul, South Korea", "Taipei, Taiwan", "Dublin, Ireland", "Sydney, Australia", "Warsaw, Poland"]) assert.match(await apps.notWanted({ title: "Data Analyst", location: loc }, { preferences: prefs }), /Outside your countries/, loc);
    assert.equal(await apps.notWanted({ title: "Softwareentwickler Python", location: "Berlin" }, { preferences: prefs }), "Posted in a language you do not read");
});

test("the one-time delete only asks for old failed or withdrawn forms without email", async () => {
    const apps = require("../utils/jobs/applications"), JobApplication = require("../models/jobApplication");
    const real = JobApplication.deleteMany;
    let q = null;
    JobApplication.deleteMany = async (x) => { q = x; return { deletedCount: 2 }; };
    try { assert.equal(await apps.purgeOld("o", 1000), 2); } finally { JobApplication.deleteMany = real; }
    assert.deepEqual(q.status, { $in: ["failed", "withdrawn"] });
    assert.equal(q.owner, "o");
    assert.deepEqual(q["emails.0"], { $exists: false });
    assert.equal(q.statusAt.$lt.getTime(), 1000);
});

test("jobs that demand US citizenship or clearance are skipped, and Indian picks India", async () => {
    const { citizensOnly } = require("../utils/jobs/discovery");
    assert.equal(citizensOnly("This role requires U.S. citizenship and an active U.S. Government Secret security clearance.", "Remote - USA"), true);
    assert.equal(citizensOnly("Applicants must be a US citizen.", "Austin, TX"), true);
    assert.equal(citizensOnly("We hire regardless of citizenship. No security clearance is required.", "Austin, TX"), false);
    assert.equal(citizensOnly("A security clearance is a plus.", "Austin, TX"), false);
    assert.equal(citizensOnly("This team requires US citizenship for federal work.", "Bengaluru, India"), false);
    const vm = require("vm"), fs = require("fs"), path = require("path"), window = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "assets", "jobs", "jobfill.js"), "utf8"), { window, document: {}, location: {} });
    assert.equal(window.__sja.matchOption("Indian", ["British Indian Ocean Territory", "India", "Indonesia"], "What is your nationality?"), "India");
});

test("the model only ever picks one of the page's options, never flips a yes, and is not asked about self-identification", async () => {
    const ai = require("../utils/jobs/aiOrchestrator"), { pickOption } = require("../utils/jobs/optionMatch");
    const real = ai.run;
    let asked = 0;
    ai.run = async (task, o) => { asked++; const d = { choice: 0 }; return o.validate(d) === true ? { ok: true, data: d } : { ok: false }; };
    try {
        assert.deepEqual(await pickOption({ label: "Nationality", value: "Indian", options: ["India", "Indonesia"] }), { option: "India" });
        assert.deepEqual(await pickOption({ label: "Need a visa?", value: "Yes", options: ["No", "Yes"] }), { option: "" });
        assert.deepEqual(await pickOption({ label: "Gender", value: "Male", options: ["Man"] }), { option: "" });
        assert.equal(asked, 2);
    } finally { ai.run = real; }
});

test("a lone \"Acknowledged\" choice is a consent", () => {
    const { categoryOf } = require("../utils/jobs/fieldAnswers");
    assert.equal(categoryOf({ label: "[Document Policy]", kind: "select", options: ["Acknowledged"] }), "consent");
    assert.equal(categoryOf({ label: "Preferred team", kind: "select", options: ["Platform"] }), "general");
});

test("what you do on the tablet picture is checked before it is passed on", () => {
    const { action } = require("../utils/jobs/assist");
    assert.deepEqual(action({ type: "tap", x: 4, y: -1 }), { type: "tap", x: 1, y: 0 });
    assert.deepEqual(action({ type: "type", text: "123456" }), { type: "type", text: "123456" });
    assert.equal(action({ type: "type", text: "" }), null);
    assert.equal(action({ type: "key", key: "F5" }), null);
    assert.equal(action({ type: "navigate", url: "https://x" }), null);
});

test("Greenhouse's wording for an emailed code is recognised", () => {
    const fs = require("fs"), path = require("path");
    const src = fs.readFileSync(path.join(__dirname, "..", "assets", "jobs", "jobfill.js"), "utf8");
    const re = eval(src.match(/visibleText\((\/\(enter \(the \)\?.*?\/i)\)\) add\("email_code"/)[1]);
    assert.equal(re.test("A verification code was sent to you"), true);
    assert.equal(re.test("Your application was sent"), false);
});

test("a job that needs a code waits for you instead of holding the tablet", async () => {
    const assist = require("../utils/jobs/assist"), Settings = require("../models/jobAutopilotSettings");
    const real = Settings.findOne;
    Settings.findOne = () => ({ select: () => ({ lean: async () => ({ assistUntil: null }) }) });
    try { assert.deepEqual((await assist.fromTablet("o", { _id: "a" }, {})).actions, [{ type: "skip" }]); } finally { Settings.findOne = real; }
});

test("the tablet's own wording for an emailed code is kept in the side queue", () => {
    const fs = require("fs"), path = require("path");
    const said = fs.readFileSync(path.join(__dirname, "../assets/jobs/jobfill.js"), "utf8").match(/add\("email_code", "([^"]+)"/)[1];
    const src = fs.readFileSync(path.join(__dirname, "../utils/jobs/applications.js"), "utf8");
    const re = new RegExp(src.match(/const CODE_TEXT = \/(.+)\/i;/)[1], "i");
    assert.ok(re.test(said));
});

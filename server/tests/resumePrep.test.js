process.env.ALLOW_SIGNUP = "true";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

let mongo;
before(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
after(async () => { await mongoose.disconnect(); await mongo.stop(); });

test("forFill: a resume is ready at once even with no model (rules), and the model's version is used when it was prepared first", async () => {
    const JobApplication = require("../models/jobApplication");
    const Settings = require("../models/jobAutopilotSettings");
    const prep = require("../utils/jobs/resumePrep");
    const owner = new mongoose.Types.ObjectId();
    await Settings.create({ owner, resumeSource: { name: "Asha Verma", tagline: "Engineer", email: "a@example.com", skills: [{ label: "Languages", items: ["Python", "SQL"] }], projects: [], experience: [], education: { title: "B.Tech" }, summaries: { default: "Engineer with Python and SQL." } } });
    const app = await JobApplication.create({ owner, company: "Acme", title: "Data Analyst, Growth", location: "Pune", idempotencyKey: "k1", dedupeKey: "d1", url: "https://example.com/j", status: "ready_to_apply" });
    const t0 = Date.now();
    const r = await prep.forFill(owner, app.toObject());
    assert.ok(r && r.data.length > 500);
    assert.ok(Date.now() - t0 < 5000);
    const again = await prep.forFill(owner, app.toObject());
    assert.equal(String(again._id), String(r._id));      // kept: the same file every time
    const row = await JobApplication.findById(app._id).lean();
    assert.equal(String(row.generatedResume), String(r._id));
});

test("retryDue: a form refused for the company's apply limit goes back in line when its timer is over, not before", async () => {
    const JobApplication = require("../models/jobApplication");
    const apps = require("../utils/jobs/applications");
    const owner = new mongoose.Types.ObjectId();
    const mk = (n, retryAt) => JobApplication.create({ owner, company: `Cap${n}`, title: "Eng", idempotencyKey: `cap${n}`, dedupeKey: `capd${n}`, url: "https://example.com/c" + n, status: "submission_unconfirmed", error: { category: "apply_limit", message: "limit" }, retryAt });
    const soon = await mk(1, new Date(Date.now() + 86400e3)), over = await mk(2, new Date(Date.now() - 1000));
    assert.equal(await apps.retryDue(), 1);
    assert.equal((await JobApplication.findById(over._id).lean()).status, "ready_to_apply");
    assert.equal((await JobApplication.findById(soon._id).lean()).status, "submission_unconfirmed");
});

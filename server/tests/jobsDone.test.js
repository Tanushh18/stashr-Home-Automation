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

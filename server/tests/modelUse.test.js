process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const use = require("../utils/modelUse");
const ModelUse = require("../models/modelUse");

let mongo;
before(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
after(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { use._pending.clear(); await ModelUse.deleteMany({}); });

describe("counting what the models are used for", () => {
    test("counts are kept in memory, written once, and added up over the days asked", async () => {
        const owner = new mongoose.Types.ObjectId();
        use.bump(owner, "place_arrive"); use.bump(owner, "place_arrive"); use.bump(owner, "plan_added_sec", 1800);
        assert.equal(await ModelUse.countDocuments({}), 0);                                  // nothing written yet
        await use.flush();
        const row = await ModelUse.findOne({ owner }).lean();
        assert.equal(row.counts.place_arrive, 2); assert.equal(row.counts.plan_added_sec, 1800);
        use.bump(owner, "place_arrive");
        const s = await use.summary(owner, 7);                                                // summary writes what is waiting too
        assert.equal(s.totals.place_arrive, 3);
        // an old day outside the window is not counted
        await ModelUse.create({ owner, day: "2026-01-01", counts: { place_arrive: 50 }, expireAt: new Date(Date.now() + 86400000) });
        assert.equal((await use.summary(owner, 7)).totals.place_arrive, 3);
        // another account is never mixed in
        assert.deepEqual((await use.summary(new mongoose.Types.ObjectId(), 7)).totals, {});
    });

    test("a failed write is tried again, not lost", async () => {
        const owner = new mongoose.Types.ObjectId();
        use.bump(owner, "eta_estimate", 4);
        const real = ModelUse.updateOne; ModelUse.updateOne = async () => { throw new Error("down"); };
        try { await use.flush(); } finally { ModelUse.updateOne = real; }
        await use.flush();
        assert.equal((await ModelUse.findOne({ owner }).lean()).counts.eta_estimate, 4);
    });
});

describe("what the counts say, in words", () => {
    test("nothing used yet is said as such", () => {
        const u = use.usageLines({});
        assert.equal(u.used, false); assert.deepEqual(u.lines, []);
    });

    test("each model that was used gets a line: what it decided, and how it did against the owner's own rules", () => {
        const u = use.usageLines({ place_arrive: 6, place_leave: 5, auto_fired: 9, auto_agree: 7, auto_disagree: 1, plan_resting: 120, plan_stretch: 80, plan_added_sec: 144000, dest_confirmed: 4, dest_blocked: 2, eta_estimate: 40, habit_late: 1 });
        const text = u.lines.join("\n");
        assert.equal(u.used, true);
        assert.match(text, /recognised 11 arrivals and departures/);
        assert.match(text, /fired 9 times; the model, working it out on its own, agreed 7 of 8 \(88%\)/);
        assert.match(text, /told resting phones to sleep 120 times, 80 of them longer because of a routine \(about 80 location checks saved/);
        assert.match(text, /looked at 6 trips that looked like heading home; 4 confirmed, 2 stopped as a false “coming home”/);
        assert.match(text, /worked out 40 arrival times/);
        assert.match(text, /sent 1 “late today” reminder/);
    });

    test("automations that fired but the model had no opinion on are not counted as agreement", () => {
        const text = use.usageLines({ place_arrive: 1, auto_fired: 3 }).lines.join("\n");
        assert.match(text, /had no opinion yet/);
    });
});

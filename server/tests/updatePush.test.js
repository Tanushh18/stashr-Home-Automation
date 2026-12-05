const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

describe("a new Stashr Hub build is pushed to the tablets", () => {
    let mongo, HomeDevice, push;
    const NOW = Date.parse("2026-12-05T10:00:00Z");
    before(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); HomeDevice = require("../models/homeDevice"); push = require("../utils/updatePush"); });
    after(async () => { await mongoose.disconnect(); await mongo.stop(); });
    beforeEach(async () => { await HomeDevice.deleteMany({}); await require("../models/appRollout").deleteMany({}); push._reset(); });

    const tablet = (name, versionCode, extra = {}) => HomeDevice.create({ owner: new mongoose.Types.ObjectId(), name, kind: "hub", online: true, lastSeen: new Date(NOW), status: { agent: "stashr-hub", versionCode }, ...extra });

    test("only online tablets on an older build are asked, once, and not again within the hour", async () => {
        const old = await tablet("Old", 40);
        await tablet("New", 41);
        await tablet("Offline", 30, { lastSeen: new Date(NOW - 24 * 3600 * 1000) });
        const latest = { version: "1.4.1", versionCode: 41 };
        assert.equal(await push.tick(NOW, { latest }), 1);
        const cmd = (await HomeDevice.findById(old._id).lean()).commands.map((c) => [c.type, c.status]);
        assert.deepEqual(cmd, [["check_update", "pending"]]);
        assert.equal(await push.tick(NOW + 6 * 60 * 1000, { latest }), 0);           // already asked
        assert.equal(await push.tick(NOW + 3 * 60 * 1000, { latest }), 0);           // not every minute
    });

    test("a release held on the rollout page is not pushed", async () => {
        await tablet("Old", 40);
        await require("../models/appRollout").create({ app: "hub", defaultMode: "hold", rules: {} });
        require("../utils/rollout").forget("hub");
        assert.equal(await push.tick(NOW, { latest: { version: "1.4.1", versionCode: 41 } }), 0);
    });
});

const test = require("node:test");
const assert = require("node:assert");
const tenant = require("../utils/tenant");
const LiSettings = require("../models/liSettings");
const HomeDevice = require("../models/homeDevice");
const seed = require("../utils/liSeed");
const li = require("../utils/linkedin");
const brain = require("../utils/liBrain");

test("the friend's work sees only his own tables", async () => {
    assert.equal(LiSettings.collection.collectionName, "lisettings");
    await tenant.asFriend(async () => {
        await Promise.resolve();
        assert.equal(LiSettings.collection.collectionName, "yashasvi_lisettings");
        assert.equal(HomeDevice.collection.collectionName, "yashasvi_homedevices");
        assert.equal(new HomeDevice({}).collection.collectionName, "yashasvi_homedevices");
    });
    assert.equal(HomeDevice.collection.collectionName, "homedevices");
});

test("no personal fact is written in the code: an empty profile answers nothing about anyone", async () => {
    for (const [k, v] of Object.entries(seed.DEFAULT_PROFILE)) assert.ok(v === null || (Array.isArray(v) && !v.length) || (k === "skillYears" && !Object.keys(v).length), k);
    const profile = li.profileOf({ profile: {} });
    for (const label of ["Gender", "Date of birth", "Religion", "Phone number", "Email", "Current company"]) {
        const r = await brain.answerField({ label, kind: "text", required: true }, { profile, bank: [], complete: async () => ({ ok: false, text: "" }) });
        assert.ok(r.skip || r.pending, `${label}: ${r.answer}`);
    }
});

test("two people get their own answers to the same question", async () => {
    const ask = (p, label) => brain.answerField({ label, kind: "text", required: true }, { profile: li.profileOf({ profile: p }), bank: [], complete: async () => ({ ok: false, text: "" }) });
    const a = { firstName: "Asha", phone: "9000000001", gender: "Female" }, b = { firstName: "Ben", phone: "9000000002", gender: "Male" };
    for (const label of ["First name", "Phone number", "Gender"]) assert.notEqual((await ask(a, label)).answer, (await ask(b, label)).answer, label);
});

test("sign in, forced password change, code, tablet link; the two sides never see each other", async () => {
    const { MongoMemoryServer } = require("mongodb-memory-server");
    const mongoose = require("mongoose");
    const request = require("supertest");
    const bcrypt = require("bcrypt");
    process.env.SECRET_KEY = process.env.SECRET_KEY || "test-secret";
    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    try {
        const app = require("../app");
        const Account = require("../models/friendAccount");
        await Account.create({ username: "pal", passHash: await bcrypt.hash("first-pass", 8), role: "friend" });
        await Account.create({ username: "boss", passHash: await bcrypt.hash("boss-pass-1", 8), role: "admin", mustChange: false });
        const as = (t) => ({ Authorization: `Bearer ${t}` });
        assert.equal((await request(app).post("/api/friend/login").send({ username: "pal", password: "nope" })).status, 401);
        let r = await request(app).post("/api/friend/login").send({ username: "pal", password: "first-pass" });
        assert.equal(r.body.mustChange, true);
        const old = r.body.token;
        assert.equal((await request(app).post("/api/friend/pair-code").set(as(old)).send({})).status, 403);
        r = await request(app).post("/api/friend/password").set(as(old)).send({ current: "first-pass", password: "second-pass" });
        const token = r.body.token;
        assert.equal((await request(app).get("/api/friend/me").set(as(old))).status, 401);
        r = await request(app).post("/api/friend/profile").set(as(token)).send({ values: { firstName: "Pal", email: "pal@example.com", phone: "9000000002", totalExperienceYears: "2", willingToRelocate: "yes" } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.basics.find((b) => b.key === "phone").value, "9000000002");
        assert.equal((await request(app).post("/api/friend/settings").set(as(token)).send({ enabled: true })).status, 400);
        const code = (await request(app).post("/api/friend/pair-code").set(as(token)).send({})).body.code;
        r = await request(app).post("/home/agent/link").send({ code, name: "pal", kind: "hub" });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        const device = r.body.token;
        r = await request(app).post("/home/agent/report").set(as(device)).send({ status: { agent: "stashr-hub", battery: 80 } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal((await request(app).get("/home/agent/friend/counts").set(as(device))).body.lifetime.total, 0);
        const count = (n) => mongoose.connection.db.collection(n).countDocuments({});
        r = await request(app).post("/api/friend/profile").set(as(token)).send({ values: { skillExperience: "Python 2, React 1.5 years; SQL: 3", nightShifts: "no", currentAddress: "12 Some Road" } });
        const prof = (await mongoose.connection.db.collection("pal_lisettings").findOne({})).profile;
        assert.deepEqual([prof.skillYears.python, prof.skillYears.react, prof.skillYears.sql], [2, 1.5, 3]);
        assert.ok(prof.moreFacts.includes("night or rotational") && !prof.moreFacts.includes("Some Road"));
        for (const path of ["/home/agent/dashboard", "/home/agent/map", "/home/agent/slideshow", "/home/agent/today", "/home/agent/media"]) {
            assert.equal((await request(app).get(path).set(as(device))).status, 403, path);
        }
        assert.equal(await count("pal_homedevices"), 1);
        assert.equal(await count("homedevices"), 0);
        assert.equal(await count("pal_lisettings"), 1);
        assert.equal(await count("lisettings"), 0);
        const boss = (await request(app).post("/api/friend/login").send({ username: "boss", password: "boss-pass-1" })).body.token;
        const me = (await request(app).get("/api/friend/me").set(as(boss))).body;
        assert.ok(me.applicants.length === 1 && !me.questions && !me.basics);
        // a second applicant gets tables of their own
        assert.equal((await request(app).post("/api/friend/admin/users").set(as(boss)).send({ username: "kim", password: "kim-first-1" })).status, 201);
        let k = (await request(app).post("/api/friend/login").send({ username: "kim", password: "kim-first-1" })).body.token;
        k = (await request(app).post("/api/friend/password").set(as(k)).send({ current: "kim-first-1", password: "kim-second-1" })).body.token;
        const kim = await request(app).post("/api/friend/profile").set(as(k)).send({ values: { firstName: "Kim" } });
        assert.equal(kim.body.basics.find((b) => b.key === "phone").value, "", "nothing of another applicant");
        assert.equal(await count("kim_lisettings"), 1);
        assert.equal((await mongoose.connection.db.collection("kim_lisettings").findOne({})).profile.flag, "kim");
        const kimCode = (await request(app).post("/api/friend/pair-code").set(as(k)).send({})).body.code;
        assert.equal((await request(app).post("/home/agent/link").send({ code: kimCode, name: "pal", kind: "hub" })).status, 400, "the name must be the account's own");
        assert.equal((await request(app).post("/api/friend/password").set(as(boss)).send({ current: "boss-pass-1", password: "another-1" })).status, 403);
    } finally { await mongoose.disconnect(); await mongod.stop(); }
});

test("Groq keys: 3 in 10 are the friend's, never both", () => {
    const tenant = require("../utils/tenant"), { shareOf } = require("../utils/groqPool");
    const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `k${n}`);
    const mine = shareOf(keys), his = tenant.asFriend(() => shareOf(keys));
    assert.deepEqual([mine.length, his.length], [6, 3]);
    assert.ok(!his.some((k) => mine.includes(k)));
});

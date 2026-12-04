const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");
const bcrypt = require("bcrypt");

describe("Leads app", () => {
    let mongo, app, Lead, LeadAppUser;
    const ADMIN = "tanushchawla16@gmail.com";
    const owner = new mongoose.Types.ObjectId();
    const adminToken = async () => {
        await request(app).post("/register").send({ name: "Admin", email: ADMIN, password: "master-pass", cpassword: "master-pass" });
        return (await request(app).post("/login").send({ email: ADMIN, password: "master-pass", client: "mobile" })).body.token;
    };
    const login = (mobileNumber, mpin) => request(app).post("/leads-app/login").send({ mobileNumber, mpin });

    before(async () => {
        process.env.SECRET_KEY = process.env.SECRET_KEY || "test-secret";
        mongo = await MongoMemoryServer.create();
        await mongoose.connect(mongo.getUri());
        app = require("../app");
        Lead = require("../models/Lead");
        LeadAppUser = require("../models/LeadAppUser");
    });
    after(async () => { await mongoose.disconnect(); await mongo.stop(); });
    beforeEach(async () => {
        await Promise.all([Lead.deleteMany({}), LeadAppUser.deleteMany({}), require("../models/schema").deleteMany({})]);
        await Lead.create([
            { ownerId: owner, phone: "+919811111111", name: "A", origin: "Calling data", status: "" },
            { ownerId: owner, phone: "+919811111112", name: "B", origin: "OLF Data", status: "Interested" },
            { ownerId: owner, phone: "+919811111113", name: "C", origin: "Calling data", archived: true }
        ]);
        await LeadAppUser.create({ name: "Mukta", mobileNumber: "9811000000", mpinHash: await bcrypt.hash("1234", 10), origins: ["Calling data"] });
    });

    test("a copied Tasks user signs in with the same mobile and MPIN and sees only their lists", async () => {
        assert.equal((await login("9811000000", "9999")).status, 401);
        const s = (await login("+91 98110 00000", "1234")).body;
        assert.ok(s.accessToken && s.refreshToken);
        const auth = { Authorization: "Bearer " + s.accessToken };
        const r = await request(app).get("/leads-app/leads").set(auth);
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.leads.map((l) => l.name), ["A"]);                       // not OLF Data, not archived
        const me = await request(app).get("/leads-app/me").set(auth);
        assert.deepEqual(me.body.lists, [{ name: "Calling data", count: 1 }]);
        const other = await Lead.findOne({ name: "B" });
        assert.equal((await request(app).patch(`/leads-app/leads/${other._id}`).set(auth).send({ status: "Converted" })).status, 404);
        const mine = await Lead.findOne({ name: "A" });
        const p = await request(app).patch(`/leads-app/leads/${mine._id}`).set(auth).send({ status: "Follow-up", notes: "call Monday" });
        assert.equal(p.body.lead.status, "Follow-up");
        assert.equal((await Lead.findById(mine._id)).updatedByName, "Mukta");
    });

    test("the session stays signed in through a refresh token, which rotates", async () => {
        const s = (await login("9811000000", "1234")).body;
        const r1 = await request(app).post("/leads-app/refresh").send({ refreshToken: s.refreshToken });
        assert.equal(r1.status, 200);
        assert.ok(r1.body.accessToken);
        assert.equal((await request(app).post("/leads-app/refresh").send({ refreshToken: s.refreshToken })).status, 401);   // used once
        assert.equal((await request(app).get("/leads-app/me").set({ Authorization: "Bearer " + r1.body.accessToken })).status, 200);
        assert.equal((await request(app).get("/leads-app/me").set({ Authorization: "Bearer nope" })).body.code, "expired");
    });

    test("someone who registers in the app waits for approval", async () => {
        assert.equal((await request(app).post("/leads-app/register").send({ name: "Ravi", mobileNumber: "9899000000", mpin: "4321" })).status, 201);
        assert.equal((await login("9899000000", "4321")).body.code, "pending");
        await LeadAppUser.updateOne({ mobileNumber: "9899000000" }, { $set: { approved: true, origins: ["OLF Data"] } });
        const s = (await login("9899000000", "4321")).body;
        const r = await request(app).get("/leads-app/leads").set({ Authorization: "Bearer " + s.accessToken });
        assert.deepEqual(r.body.leads.map((l) => l.name), ["B"]);
    });

    test("only a signed-in Stashr user can reach the admin list", async () => {
        assert.equal((await request(app).get("/api/leads-app/users")).status, 401);
    });

    test("a number finds its lead however it is typed; New and no status are one chip, first; newest leads stay on top", async () => {
        const auth = { Authorization: "Bearer " + (await login("9811000000", "1234")).body.accessToken };
        await Lead.create([
            { ownerId: owner, phone: "+919876500001", name: "D", origin: "Calling data", status: "New", alternatePhones: ["+919999012345"] },
            { ownerId: owner, phone: "+919811111114", name: "E", origin: "Calling data", status: "Interested" }
        ]);
        const names = async (qs) => (await request(app).get("/leads-app/leads?" + qs).set(auth)).body.leads.map((l) => l.name);
        for (const typed of ["98765 00001", "+91 98765-00001", "098765 00001", "0091 9876500001", "76500"]) assert.deepEqual(await names("q=" + encodeURIComponent(typed)), ["D"], typed);
        assert.deepEqual(await names("q=" + encodeURIComponent("99990 12345")), ["D"]);              // the other number
        assert.deepEqual(await names("q=1111"), ["E", "A"]);                                            // digits never match names or notes
        assert.deepEqual(await names("status="), ["D", "A"]);                                           // "New" and blank together
        assert.deepEqual(await names("status=New"), ["D", "A"]);
        assert.deepEqual(await names("status=all"), ["E", "D", "A"]);                                   // newest first
        await request(app).patch(`/leads-app/leads/${(await Lead.findOne({ name: "A" }))._id}`).set(auth).send({ notes: "x" });
        assert.deepEqual(await names("status=all"), ["E", "D", "A"]);                                   // an edit does not move it
        const me = (await request(app).get("/leads-app/me").set(auth)).body;
        assert.deepEqual(me.statuses[0], { name: "", count: 2 });
        assert.equal(me.statuses.filter((s) => s.name === "New").length, 0);
    });
});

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
        process.env.ALLOW_SIGNUP = "true"; process.env.REGISTRY_ADMINS = ADMIN; process.env.CRYPTO_SECRET_KEY = process.env.CRYPTO_SECRET_KEY || "test-crypto-secret";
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

    test("leads are split by ad banner, a new banner adds itself, and your name for it shows in the app", async () => {
        const sync = require("../utils/leadSheetSync");
        const LeadBanner = require("../models/LeadBanner");
        await LeadBanner.deleteMany({});
        const csv = "created_time,ad_id,ad_name,adset_name,form_name,full_name,phone_number\n"
            + "2026-12-01,ag:1,Banner-01,Sale,Sale_Leads,Ravi,p:+919811111121\n"
            + "2026-12-01,ag:2,Banner-01,Construction-02,Construction-02,Sita,p:+919811111122\n"
            + "2026-12-01,ag:3,Banner-03 –,Sale,Sale_Leads,A,p:+919811111111";
        const rows = sync.leadsFromCsv(csv);
        assert.deepEqual(rows.map((r) => r.banner.key), ["sale|banner-01", "construction|banner-01", "sale|banner-03"]);
        const realFetch = global.fetch;
        global.fetch = async () => ({ ok: true, text: async () => csv });
        try { await sync.syncSource({ _id: new mongoose.Types.ObjectId(), ownerId: owner, gid: "0", sheetId: "s", label: "Calling data" }); } finally { global.fetch = realFetch; }
        assert.equal((await Lead.findOne({ phone: "+919811111111" })).banner, "sale|banner-03");       // an earlier lead gets its banner too
        const auth = { Authorization: "Bearer " + await adminToken() };
        const list = (await request(app).get("/api/leads-app/banners").set(auth)).body.banners;
        assert.deepEqual(list.map((b) => [b.label, b.count]), [["Construction · Banner-01", 1], ["Sale · Banner-01", 1], ["Sale · Banner-03", 1]]);
        const sale = list.find((b) => b.label === "Sale · Banner-01");
        assert.equal((await request(app).patch(`/api/leads-app/banners/${sale.id}`).set(auth).send({ name: "Sector 37D" })).body.label, "Sector 37D");
        assert.equal((await request(app).get(`/api/leads-app/banners/${sale.id}/leads`).set(auth)).body.leads[0].name, "Ravi");
        const app1 = { Authorization: "Bearer " + (await login("9811000000", "1234")).body.accessToken };
        const seen = (await request(app).get("/leads-app/leads").set(app1)).body.leads;
        assert.equal(seen.find((l) => l.name === "Ravi").banner, "Sector 37D");
        assert.equal((await request(app).get("/api/leads-app/banners").set(app1)).status, 401);
    });

    test("the session stays signed in through a refresh token, which rotates", async () => {
        const s = (await login("9811000000", "1234")).body;
        const r1 = await request(app).post("/leads-app/refresh").send({ refreshToken: s.refreshToken });
        assert.equal(r1.status, 200);
        assert.ok(r1.body.accessToken);
        // The app and the page inside it share a token: the second to arrive is not signed out…
        assert.equal((await request(app).post("/leads-app/refresh").send({ refreshToken: s.refreshToken })).status, 200);
        // …but an hour after its first use it is dead.
        const u = await LeadAppUser.findOne({ mobileNumber: "9811000000" }).lean();
        await LeadAppUser.updateOne({ _id: u._id }, { $set: { refreshTokens: u.refreshTokens.map((t) => (t.usedAt ? { ...t, usedAt: new Date(Date.now() - 2 * 3600000) } : t)) } });
        assert.equal((await request(app).post("/leads-app/refresh").send({ refreshToken: s.refreshToken })).status, 401);
        assert.equal((await request(app).get("/leads-app/me").set({ Authorization: "Bearer " + r1.body.accessToken })).status, 200);
        assert.equal((await request(app).get("/leads-app/me").set({ Authorization: "Bearer nope" })).body.code, "expired");
    });

    test("public registration is disabled; existing provisioned users can still sign in", async () => {
        const blocked = await request(app).post("/leads-app/register").send({ name: "Ravi", mobileNumber: "9899000000", mpin: "4321" });
        assert.equal(blocked.status, 403);
        assert.equal(blocked.body.code, "registration_disabled");
        assert.equal(await LeadAppUser.countDocuments({ mobileNumber: "9899000000" }), 0);
        const existing = await login("9811000000", "1234");
        assert.equal(existing.status, 200);
        assert.ok(existing.body.accessToken);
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

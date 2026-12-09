const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

const ADMIN = "tanushchawla16@gmail.com";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.REGISTRY_ADMINS = ADMIN;
process.env.LEADS_WA_OWNER = ADMIN;
process.env.HOME_ROUTING = "off";

describe("Send lead WhatsApp", () => {
    let mongo, app, User, Lead, HomeDevice, WaSend, WaSettings, ShareContact;

    before(async () => {
        mongo = await MongoMemoryServer.create();
        await mongoose.connect(mongo.getUri());
        app = require("../app");
        User = require("../models/schema");
        Lead = require("../models/Lead");
        HomeDevice = require("../models/homeDevice");
        WaSend = require("../models/waSend");
        WaSettings = require("../models/waSettings");
        ShareContact = require("../utils/leadWhatsApp").ShareContact;
    });

    after(async () => {
        await mongoose.disconnect();
        await mongo.stop();
    });

    beforeEach(async () => {
        await Promise.all([
            User.deleteMany({}), Lead.deleteMany({}), HomeDevice.deleteMany({}),
            WaSend.deleteMany({}), WaSettings.deleteMany({}), ShareContact.deleteMany({})
        ]);
    });

    test("queues Send lead from normal WhatsApp and explicitly keeps the recipient chat unarchived", async () => {
        await request(app).post("/register").send({
            name: "Admin", email: ADMIN, password: "master-pass", cpassword: "master-pass"
        });
        const login = await request(app).post("/login").send({
            email: ADMIN, password: "master-pass", client: "mobile"
        });
        assert.equal(login.status, 200);
        const auth = { Authorization: "Bearer " + login.body.token };

        const codeResponse = await request(app).post("/home/pair-codes").set(auth).send({
            kind: "hub", name: "Hall tablet"
        });
        assert.ok(codeResponse.body.code);
        const paired = await request(app).post("/home/agent/pair").send({ code: codeResponse.body.code });
        assert.ok(paired.body.token);

        const hubAuth = { Authorization: "Bearer " + paired.body.token };
        const report = await request(app).post("/home/agent/report").set(hubAuth).send({
            status: { agent: "stashr-hub" }
        });
        assert.equal(report.status, 200);
        await HomeDevice.updateMany({}, { $set: { lastSeen: new Date(), online: true } });

        const admin = await User.findOne({ email: ADMIN });
        const lead = await Lead.create({
            ownerId: admin._id, name: "Test lead", phone: "919811111111",
            status: "New", requirement: "Residential construction"
        });

        const response = await request(app).post(`/api/shine/leads/${lead._id}/share`).set(auth).send({
            phone: "9810000001", name: "Papa", note: "Please call today"
        });
        assert.equal(response.status, 200, JSON.stringify(response.body));

        const send = await WaSend.findById(response.body.sendId);
        assert.ok(send);
        assert.equal(send.account, "normal");

        const hub = await HomeDevice.findOne({ owner: admin._id, kind: "hub" });
        const command = hub.commands.find((item) => item.type === "send_wa" && item.args.sendId === String(send._id));
        assert.ok(command);
        assert.equal(command.args.account, "normal");
        assert.equal(command.args.archive, false);
    });

    test("several leads go out together on a timer, one every gap", async () => {
        await request(app).post("/register").send({ name: "Admin", email: ADMIN, password: "master-pass", cpassword: "master-pass" });
        const login = await request(app).post("/login").send({ email: ADMIN, password: "master-pass", client: "mobile" });
        const auth = { Authorization: "Bearer " + login.body.token };
        const code = await request(app).post("/home/pair-codes").set(auth).send({ kind: "hub", name: "Hall tablet" });
        const paired = await request(app).post("/home/agent/pair").send({ code: code.body.code });
        await request(app).post("/home/agent/report").set({ Authorization: "Bearer " + paired.body.token }).send({ status: { agent: "stashr-hub" } });
        await HomeDevice.updateMany({}, { $set: { lastSeen: new Date(), online: true } });
        const admin = await User.findOne({ email: ADMIN });
        const a = await Lead.create({ ownerId: admin._id, name: "A", phone: "919811111111", status: "New" });
        const b = await Lead.create({ ownerId: admin._id, name: "B", phone: "919822222222", status: "New" });

        const one = await request(app).post("/api/shine/leads/share-batch").set(auth).send({ ids: [String(a._id)], phone: "9810000001" });
        assert.equal(one.status, 200, JSON.stringify(one.body));
        await WaSend.deleteMany({});
        await mongoose.model("LeadShareBatch").deleteMany({});

        const res = await request(app).post("/api/shine/leads/share-batch").set(auth).send({ ids: [String(a._id), String(b._id)], phone: "9810000001", delayMin: 30, gapMin: 2 });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.batch.total, 2);
        assert.equal(await WaSend.countDocuments({}), 0, "nothing goes before the timer");
        const lw = require("../utils/leadWhatsApp");
        const t0 = Date.now() + 31 * 60000;
        const seen = (t) => HomeDevice.updateMany({}, { $set: { lastSeen: new Date(t), online: true } });
        await seen(t0);
        await lw.tickBatches(t0);
        assert.equal(await WaSend.countDocuments({}), 1);
        await WaSend.updateMany({}, { $set: { status: "sent", doneAt: new Date(t0) } });
        await seen(t0 + 60000);
        await lw.tickBatches(t0 + 60000);
        assert.equal(await WaSend.countDocuments({}), 1, "waits for the gap");
        await seen(t0 + 121000);
        await lw.tickBatches(t0 + 121000);
        assert.equal(await WaSend.countDocuments({}), 2);
        const list = await request(app).get("/api/shine/leads/share-batch").set(auth);
        assert.equal(list.status, 200);
    });

    test("document recipients include the three configured numbers and retain other saved people", async () => {
        const saved = await ShareContact.create({ name: "We Three", phone: "+919876543210" });
        const contacts = await require("../utils/leadWhatsApp").contacts();
        const phones = new Set(contacts.map((c) => c.phone));
        const savedPhones = contacts.filter((contact) => contact.id !== String(saved._id));
        assert.equal(savedPhones.length, 3, "the three configured recipients are added using the WhatsApp normalizer");
        assert.ok(phones.has(saved.phone));
        assert.ok(contacts.some((c) => c.id === String(saved._id) && c.name === "We Three"));
    });
});

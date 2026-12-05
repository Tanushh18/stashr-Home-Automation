const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");
const bcrypt = require("bcrypt");

process.env.SECRET_KEY = process.env.SECRET_KEY || "test-secret";
process.env.CRYPTO_SECRET_KEY = process.env.CRYPTO_SECRET_KEY || "test-crypto-secret";
delete process.env.LEADS_WA_OWNER;
process.env.ALLOW_SIGNUP = "true";

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse("2026-12-05T06:00:00Z");   // 5 Dec 2026, 11:30 in India

describe("Reminders: repeat, tasks, leads, the board and the live queue", () => {
    let mongo, app, Reminder, WaSend, HomeDevice, Lead, LeadAppUser, sender, reminders, board, realTablet;
    const ADMIN = "tanushchawla16@gmail.com";

    before(async () => {
        mongo = await MongoMemoryServer.create();
        await mongoose.connect(mongo.getUri());
        app = require("../app");
        Reminder = require("../models/reminder");
        WaSend = require("../models/waSend");
        HomeDevice = require("../models/homeDevice");
        Lead = require("../models/Lead");
        LeadAppUser = require("../models/LeadAppUser");
        sender = require("../utils/waSender");
        reminders = require("../utils/reminders");
        board = require("../utils/reminderBoard");
        realTablet = sender.tabletOf;
    });
    after(async () => { sender.tabletOf = realTablet; await mongoose.disconnect(); await mongo.stop(); });
    beforeEach(async () => {
        sender.tabletOf = realTablet;
        for (const M of [Reminder, WaSend, HomeDevice, Lead, LeadAppUser, require("../models/schema"), require("../models/bill"), require("../models/billSettings"), require("../models/homeSettings"), require("../models/homeEvent")]) await M.deleteMany({});
    });

    const tabletOn = async (owner) => {
        const tablet = await HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW) });
        sender.tabletOf = async () => tablet;
        return tablet;
    };
    /** The tablet answers the queued send. */
    const answer = (status, at) => WaSend.updateOne({ status: "queued" }, { $set: { status, doneAt: new Date(at), result: status === "failed" ? "WhatsApp closed" : "" } });

    test("a repeating reminder goes from normal WhatsApp (chat kept), counts each send and comes back every N days", async () => {
        const owner = new mongoose.Types.ObjectId();
        const tablet = await tabletOn(owner);
        const { reminder } = await reminders.createScheduled(owner, { contact: "dad", title: "Gas", text: "book the gas cylinder", when: "+10m", repeatDays: 3 }, "Yash", "web", NOW);
        assert.equal(reminder.repeatDays, 3);
        const due = reminder.dueAt.getTime();

        await reminders.tickAll(due + 1000);
        const send = await WaSend.findOne({ owner }).lean();
        assert.equal(send.account, "normal");
        assert.equal(send.kind, "reminder");
        assert.equal(send.text, "*Gas*\nbook the gas cylinder");
        const cmd = (await HomeDevice.findById(tablet._id).lean()).commands.find((c) => c.type === "send_wa");
        assert.equal(cmd.args.archive, false);                                  // never archived

        await answer("sent", due + 5000);
        await reminders.tickAll(due + 10000);
        let r = await Reminder.findById(reminder._id).lean();
        assert.equal(r.status, "scheduled");                                     // comes back
        assert.equal(r.sentCount, 1);
        assert.equal(r.dueAt.getTime(), due + 3 * DAY);
        assert.equal(r.history.length, 1);
        assert.equal(r.history[0].status, "sent");

        // A failed send of a repeating reminder keeps the series going, with the error kept.
        await reminders.tickAll(due + 3 * DAY + 1000);
        await answer("failed", due + 3 * DAY + 2000);
        await reminders.tickAll(due + 3 * DAY + 70000);
        r = await Reminder.findById(reminder._id).lean();
        assert.equal(r.status, "scheduled");
        assert.equal(r.sentCount, 1);
        assert.equal(r.error, "WhatsApp closed");
        assert.equal(r.dueAt.getTime(), due + 6 * DAY);

        // Done stops it.
        await reminders.markDone(owner, reminder._id, NOW);
        await reminders.tickAll(due + 7 * DAY);
        assert.equal((await Reminder.findById(reminder._id).lean()).status, "done");
        assert.equal(await WaSend.countDocuments({ owner, status: "queued" }), 0);
    });

    test("a one-time reminder ends as sent; done while it is being sent keeps it done; send now puts it back in line", async () => {
        const owner = new mongoose.Types.ObjectId();
        await tabletOn(owner);
        const { reminder } = await reminders.createScheduled(owner, { contact: "mom", text: "medicine", when: "+1h", kind: "task", repeatDays: 2 }, "", "web", NOW);
        await reminders.tickAll(NOW + 3600000 + 1000);
        assert.equal((await WaSend.findOne({ owner }).lean()).text, "✅ Task: medicine");
        assert.equal((await reminders.markDone(owner, reminder._id)).status, 409);   // being sent right now
        await answer("sent", NOW + 3600000 + 2000);
        await reminders.tickAll(NOW + 3600000 + 3000);
        await reminders.markDone(owner, reminder._id, NOW + 3600000 + 4000);
        assert.equal((await Reminder.findById(reminder._id).lean()).status, "done");

        const once = (await reminders.createScheduled(owner, { contact: "mom", text: "once", when: "+2h" }, "", "web", NOW)).reminder;
        const now = await reminders.sendNow(owner, once._id, NOW);
        assert.equal(now.reminder.dueAt.getTime(), NOW);
        assert.equal(reminders.nextDue(NOW - 10 * DAY, 3, NOW).getTime(), NOW + 2 * DAY);
    });

    test("linked to a lead: to someone else the lead's details go under the message; to the lead, its own number", async () => {
        const owner = new mongoose.Types.ObjectId();
        await tabletOn(owner);
        const lead = await Lead.create({ ownerId: owner, phone: "+919811111111", name: "Ravi", origin: "Calling data", requirement: "2 BHK" });
        const a = await reminders.createScheduled(owner, { contact: "dad", text: "call Ravi", when: "+1m", leadId: String(lead._id) }, "", "web", NOW);
        assert.equal(a.reminder.leadName, "Ravi");
        await reminders.tickAll(NOW + 61000);
        const s1 = await WaSend.findOne({ owner }).lean();
        assert.match(s1.text, /^call Ravi\n\n\*Lead\*\nName: Ravi\nPhone: \+919811111111/);
        assert.match(s1.text, /Requirement: 2 BHK/);
        await answer("sent", NOW + 62000);

        const b = await reminders.createScheduled(owner, { contact: "lead", text: "Namaste, site visit kal?", when: "+5m", leadId: String(lead._id) }, "", "web", NOW);
        assert.equal(b.reminder.phone, "919811111111");
        assert.equal(b.reminder.name, "Ravi");
        await reminders.tickAll(NOW + 10 * 60000);
        const s2 = await WaSend.findOne({ owner, status: "queued" }).lean();
        assert.equal(s2.phone, "919811111111");
        assert.equal(s2.text, "Namaste, site visit kal?");

        assert.ok((await reminders.createScheduled(owner, { contact: "lead", text: "x", when: "+5m" }, "", "web", NOW)).error);
        assert.ok((await reminders.createScheduled(owner, { contact: "custom", phone: "12", text: "x", when: "+5m" }, "", "web", NOW)).error);
        assert.ok((await reminders.createScheduled(owner, { contact: "dad", text: "x", when: "+5m", repeatDays: 400 }, "", "web", NOW)).error);
        assert.equal((await reminders.createScheduled(owner, { contact: "custom", phone: "98100 00000", name: "Ramu", text: "x", when: "+5m" }, "", "web", NOW)).reminder.phone, "919810000000");
    });

    test("two or more leads on one reminder: every lead goes under the message, and each lead's page lists it", async () => {
        const owner = new mongoose.Types.ObjectId();
        await tabletOn(owner);
        const a = await Lead.create({ ownerId: owner, phone: "+919811111111", name: "Ravi", origin: "Calling data" });
        const b = await Lead.create({ ownerId: owner, phone: "+919822222222", name: "Sita", origin: "OLF Data" });
        const c = await Lead.create({ ownerId: owner, phone: "+919833333333", name: "Mohan", origin: "Calling data" });
        const r = await reminders.createScheduled(owner, { contact: "dad", text: "call these", when: "+1m", leadIds: [String(a._id), String(b._id)] }, "", "web", NOW);
        assert.deepEqual(r.reminder.leads.map((l) => l.name), ["Ravi", "Sita"]);
        assert.equal(r.reminder.leadName, "Ravi");
        await reminders.tickAll(NOW + 61000);
        const s = await WaSend.findOne({ owner }).lean();
        assert.match(s.text, /\*Lead 1 of 2\*[\s\S]*Ravi[\s\S]*\*Lead 2 of 2\*[\s\S]*Sita/);
        await answer("sent", NOW + 62000);

        assert.match((await reminders.createScheduled(owner, { contact: "lead", text: "x", when: "+5m", leadIds: [String(a._id), String(b._id)] }, "", "web", NOW)).error, /one lead/);
        assert.ok((await reminders.createScheduled(owner, { contact: "dad", text: "x", when: "+5m", leadIds: [String(a._id), String(new mongoose.Types.ObjectId())] }, "", "web", NOW)).error);

        const w = await reminders.createScheduled(owner, { contact: "dad", text: "later", when: "+1h", leadIds: `${a._id},${b._id}` }, "", "web", NOW);
        const u = await reminders.updateScheduled(owner, w.reminder._id, { leadIds: [String(c._id), String(b._id), String(a._id)] }, NOW);
        assert.deepEqual(u.reminder.leads.map((l) => l.name), ["Mohan", "Sita", "Ravi"]);
        const kept = await reminders.updateScheduled(owner, w.reminder._id, { text: "later today" }, NOW);
        assert.equal(kept.reminder.leads.length, 3);
        assert.equal((await Reminder.find({ "leads.id": b._id })).length, 2);
    });

    test("the board: own reminders, bills, vehicles and place automations with how often each went and what is still to go", async () => {
        const owner = new mongoose.Types.ObjectId();
        await require("../models/billSettings").create({ owner, group: "We Three", days: [3, 1, 0] });
        const today = require("../utils/bills").ist(NOW);
        const plus = (n) => new Date(Date.parse(today + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
        await require("../models/bill").create({ owner, name: "Electricity", dueDate: plus(2), status: "unpaid", waSent: ["3"] });
        await require("../models/homeSettings").create({ owner, places: [{ id: "p1", name: "Office", group: "We Three", arriveText: "Reached office", leaveText: "Left office" }] });
        const HomeEvent = require("../models/homeEvent");
        await HomeEvent.create([
            { owner, kind: "place", text: "Papa reached Office: sending “Reached office” to We Three on WhatsApp.", at: new Date(NOW - DAY) },
            { owner, kind: "place", text: "Papa left Office: sending “Left office” to We Three on WhatsApp.", at: new Date(NOW - 3600000) },
            { owner, kind: "place_skipped", text: "Papa reached Office, but…", at: new Date(NOW) }
        ]);
        await reminders.createScheduled(owner, { contact: "mom", text: "pills", when: "+1h", repeatDays: 1 }, "", "web", NOW);

        const b = await board.board(owner, NOW);
        assert.deepEqual(b.bills.map((x) => [x.title, x.sentCount, x.toGo]), [["Electricity", 1, ["1 day before", "on the day"]]]);
        assert.equal(b.places[0].title, "Office automation");
        assert.equal(b.places[0].sentCount, 2);
        assert.equal(b.reminders[0].toGo[0], "every 1 day");
        assert.equal(b.leadShares.length, 0);                                    // only admins see lead sends
    });

    test("the live queue: what is on the tablet, what is due and waiting, what comes next", async () => {
        const owner = new mongoose.Types.ObjectId();
        const tablet = await tabletOn(owner);
        await WaSend.create({ owner, phone: "919899334123", name: "Parveen", text: "lead details", kind: "lead", account: "normal", status: "queued", device: tablet._id });
        await Reminder.create({ owner, status: "scheduled", contact: "mom", name: "Mukta", phone: "919811946056", text: "due one", dueAt: new Date(NOW - 60000) });
        await Reminder.create({ owner, status: "scheduled", contact: "mom", name: "Mukta", phone: "919811946056", text: "later", dueAt: new Date(NOW + 3600000) });
        const q = await board.live(owner, NOW);
        assert.deepEqual(q.onTablet.map((s) => [s.to, s.kind, s.account]), [["Parveen", "lead", "normal"]]);
        assert.deepEqual(q.dueReminders.map((r) => r.title), ["due one"]);
        assert.deepEqual(q.upcoming.map((r) => r.title), ["later"]);
        await reminders.tickAll(NOW);                                            // the tablet is busy: the due one waits
        assert.equal(await WaSend.countDocuments({ owner }), 1);
    });

    test("the website API: admins link leads, everyone gets the board and the queue, send now and done work", async () => {
        await request(app).post("/register").send({ name: "Admin", email: ADMIN, password: "master-pass", cpassword: "master-pass" });
        const token = (await request(app).post("/login").send({ email: ADMIN, password: "master-pass", client: "mobile" })).body.token;
        const auth = { Authorization: "Bearer " + token };
        const lead = await Lead.create({ ownerId: new mongoose.Types.ObjectId(), phone: "+919811111111", name: "Ravi", origin: "Calling data" });

        const found = await request(app).get("/api/reminders/leads?q=rav").set(auth);
        assert.deepEqual(found.body.leads.map((l) => l.name), ["Ravi"]);
        const made = await request(app).post("/api/reminders").set(auth).send({ contact: "dad", title: "Follow up", text: "call Ravi", when: "+1h", repeatDays: 7, leadId: lead.id, kind: "task" });
        assert.equal(made.status, 201);
        assert.deepEqual([made.body.kind, made.body.repeatDays, made.body.lead.name, made.body.sentCount], ["task", 7, "Ravi", 0]);
        const list = await request(app).get("/api/reminders").set(auth);
        assert.equal(list.body.canLinkLeads, true);
        assert.equal(list.body.reminders[0].title, "Follow up");

        const edited = await request(app).patch(`/api/reminders/${made.body.id}`).set(auth).send({ repeatDays: 2, text: "call Ravi today" });
        assert.deepEqual([edited.body.repeatDays, edited.body.text, edited.body.lead.name], [2, "call Ravi today", "Ravi"]);
        assert.equal((await request(app).post(`/api/reminders/${made.body.id}/send-now`).set(auth)).status, 200);
        assert.equal((await request(app).post(`/api/reminders/${made.body.id}/done`).set(auth)).body.status, "done");
        assert.equal((await request(app).get("/api/reminders/board").set(auth)).status, 200);
        const q = await request(app).get("/api/reminders/queue").set(auth);
        assert.equal(q.status, 200);
        assert.ok(Array.isArray(q.body.onTablet) && Array.isArray(q.body.leadBatches));

        // Someone who is not an admin cannot link a lead or search leads.
        await request(app).post("/register").send({ name: "Guest", email: "guest@example.com", password: "master-pass", cpassword: "master-pass" });
        const gt = (await request(app).post("/login").send({ email: "guest@example.com", password: "master-pass", client: "mobile" })).body.token;
        const g = { Authorization: "Bearer " + gt };
        assert.equal((await request(app).post("/api/reminders").set(g).send({ contact: "dad", text: "x", when: "+1h", leadId: lead.id })).status, 403);
        assert.equal((await request(app).get("/api/reminders/leads?q=rav").set(g)).status, 403);
        assert.equal((await request(app).post("/api/reminders").set(g).send({ contact: "dad", text: "x", when: "+1h" })).status, 201);
    });

    test("the Leads app: a reminder on a lead in my lists, to me or to the lead, sent from the Stashr account", async () => {
        await request(app).post("/register").send({ name: "Admin", email: ADMIN, password: "master-pass", cpassword: "master-pass" });
        const ownerUser = await require("../models/schema").findOne({ email: ADMIN }).lean();
        const owner = new mongoose.Types.ObjectId();
        const mine = await Lead.create({ ownerId: owner, phone: "+919811111111", name: "A", origin: "Calling data" });
        const other = await Lead.create({ ownerId: owner, phone: "+919811111112", name: "B", origin: "OLF Data" });
        await LeadAppUser.create({ name: "Mukta", mobileNumber: "9811000000", mpinHash: await bcrypt.hash("1234", 10), origins: ["Calling data"] });
        const s = (await request(app).post("/leads-app/login").send({ mobileNumber: "9811000000", mpin: "1234" })).body;
        const auth = { Authorization: "Bearer " + s.accessToken };

        assert.equal((await request(app).post(`/leads-app/leads/${other._id}/reminders`).set(auth).send({ text: "x", when: "+1h" })).status, 404);
        const toMe = await request(app).post(`/leads-app/leads/${mine._id}/reminders`).set(auth).send({ to: "me", text: "call A", when: "+1h", repeatDays: 3 });
        assert.equal(toMe.status, 201);
        assert.deepEqual([toMe.body.contact, toMe.body.phone, toMe.body.repeatDays, toMe.body.via], ["custom", "919811000000", 3, "leads-app"]);
        const saved = await Reminder.findById(toMe.body.id).lean();
        assert.equal(String(saved.owner), String(ownerUser._id));
        assert.equal(saved.withLead, true);
        const toLead = await request(app).post(`/leads-app/leads/${mine._id}/reminders`).set(auth).send({ to: "lead", text: "Namaste", when: "+2h" });
        assert.deepEqual([toLead.body.contact, toLead.body.phone], ["lead", "919811111111"]);
        const list = await request(app).get(`/leads-app/leads/${mine._id}/reminders`).set(auth);
        assert.equal(list.body.reminders.length, 2);
        assert.equal((await request(app).delete(`/leads-app/reminders/${toMe.body.id}`).set(auth)).body.status, "cancelled");
    });
});

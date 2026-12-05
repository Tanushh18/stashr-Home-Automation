const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";

const Reminder = require("../models/reminder");
const WaSend = require("../models/waSend");
const HomeDevice = require("../models/homeDevice");
const sender = require("../utils/waSender");
const reminders = require("../utils/reminders");

const TZ = "Asia/Kolkata";
const NOW = Date.parse("2026-11-25T06:00:00Z");   // 25 Nov 2026, 11:30 in India

describe("time: wall-clock times are in the account's timezone", () => {
    test("a date and time in India is 5h30m earlier in UTC", () => {
        assert.equal(new Date(reminders.zonedToUtc(2026, 11, 30, 18, 0, TZ)).toISOString(), "2026-11-30T12:30:00.000Z");
    });
    test("relative times: +10m, +3h, after 3 hr, 10 min", () => {
        assert.equal(reminders.parseWhen("+10m", NOW, TZ).dueAt, NOW + 600000);
        assert.equal(reminders.parseWhen("+3h", NOW, TZ).dueAt, NOW + 3 * 3600000);
        assert.equal(reminders.parseWhen("after 3 hr", NOW, TZ).dueAt, NOW + 3 * 3600000);
        assert.equal(reminders.parseWhen("10 min", NOW, TZ).dueAt, NOW + 600000);
    });
    test("a typed date: 30/11/26 18:00 and 30/11/2026 18:00", () => {
        const want = Date.parse("2026-11-30T12:30:00Z");
        assert.equal(reminders.parseWhen("30/11/26 18:00", NOW, TZ).dueAt, want);
        assert.equal(reminders.parseWhen("30/11/2026 18:00", NOW, TZ).dueAt, want);
    });
    test("bad input is refused with a reason", () => {
        assert.ok(reminders.parseWhen("31/02/26 10:00", NOW, TZ).error);
        assert.ok(reminders.parseWhen("24/11/26 10:00", NOW, TZ).error);          // already passed
        assert.ok(reminders.parseWhen("look at applicants", NOW, TZ).error);
        assert.ok(reminders.parseWhen("30/11/26 25:00", NOW, TZ).error);
    });
    test("tomorrow 9:00 means 9:00 in the account's timezone", () => {
        assert.equal(new Date(reminders.presetDue("tom", NOW, TZ)).toISOString(), "2026-11-26T03:30:00.000Z");
    });
});

describe("the four contacts", () => {
    test("numbers are the ones given, with the country code", () => {
        const phones = reminders.CONTACTS.filter((c) => c.channel !== "group").map((c) => c.phone);
        assert.deepEqual(phones, ["918130483894", "919811946056", "919899334123", "919310994032"]);
        assert.deepEqual(reminders.CONTACTS.map((c) => c.name), ["Tanush", "Mukta", "Parveen", "ShineOne Estate", "We Three"]);
    });
});

let mongo;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { for (const M of [Reminder, WaSend, HomeDevice]) await M.deleteMany({}); });

describe("the Telegram flow: /reminder -> who -> when -> text -> schedule", () => {
    test("builds a reminder one question at a time, then schedules it", async () => {
        const owner = new mongoose.Types.ObjectId();
        let view = await reminders.start(owner, "Yash");
        assert.match(view.text, /Who should get it/);
        const id = view.reply_markup.inline_keyboard[0][0].callback_data.split(":")[2];

        let r = await reminders.callback(owner, `rm:to:${id}:mom`, "Yash", NOW);
        assert.match(r.view.text, /When should it go to Mukta/);

        r = await reminders.callback(owner, `rm:when:${id}:3h`, "Yash", NOW);
        assert.match(r.view.text, /What should the message say|Type the message/);

        r = await textInputAt(owner, "look at applicants on unstop", NOW);
        assert.match(r.text, /Check it, then schedule/);
        assert.match(r.text, /Mukta/);

        r = await reminders.callback(owner, `rm:ok:${id}`, "Yash", NOW);
        assert.equal(r.toast, "✅ Scheduled");
        const saved = await Reminder.findById(id).lean();
        assert.equal(saved.status, "scheduled");
        assert.equal(saved.account, "normal");
        assert.equal(saved.phone, "919811946056");
        assert.equal(saved.text, "look at applicants on unstop");
    });

    test("a typed date is taken as India time", async () => {
        const owner = new mongoose.Types.ObjectId();
        const view = await reminders.start(owner, "Yash");
        const id = view.reply_markup.inline_keyboard[0][0].callback_data.split(":")[2];
        await reminders.callback(owner, `rm:to:${id}:dad`, "", NOW);
        await reminders.callback(owner, `rm:when:${id}:date`, "", NOW);
        const r = await textInputAt(owner, "30/11/26 18:00", NOW);
        assert.match(r.text, /What should the message say|Type the message|message to send/);
        const doc = await Reminder.findById(id).lean();
        assert.equal(new Date(doc.dueAt).toISOString(), "2026-11-30T12:30:00.000Z");
    });

    test("a scheduled reminder can be changed in place and cancelled", async () => {
        const owner = new mongoose.Types.ObjectId();
        const doc = await Reminder.create({ owner, status: "scheduled", step: "ready", contact: "tanush", name: "Tanush", phone: "918130483894", text: "old", dueAt: new Date(NOW + 3600000) });
        const id = String(doc._id);
        await reminders.callback(owner, `rm:f:${id}:text`, "", NOW);
        const edited = await textInputAt(owner, "new text", NOW);
        assert.match(edited.text, /Scheduled reminder/);
        assert.equal((await Reminder.findById(id).lean()).text, "new text");
        await reminders.callback(owner, `rm:x:${id}`, "", NOW);
        assert.equal((await Reminder.findById(id).lean()).status, "cancelled");
    });

    test("another person's reminder cannot be touched", async () => {
        const owner = new mongoose.Types.ObjectId();
        const doc = await Reminder.create({ owner, status: "scheduled", contact: "mom", name: "Mom", phone: "x", text: "t", dueAt: new Date(NOW + 3600000) });
        const r = await reminders.callback(new mongoose.Types.ObjectId(), `rm:x:${doc._id}`, "", NOW);
        assert.equal(r.toast, "This reminder is gone.");
        assert.equal((await Reminder.findById(doc._id).lean()).status, "scheduled");
    });
});

/* Typed input is read with the clock of the test. */
async function textInputAt(owner, text, now) {
    const realNow = Date.now;
    Date.now = () => now;
    try { return await reminders.textInput(owner, text, now); } finally { Date.now = realNow; }
}

describe("sending: from the normal WhatsApp, one at a time, never over a queued message", () => {
    const tabletFor = (owner) => ({ _id: new mongoose.Types.ObjectId(), owner, kind: "hub", name: "Hub", commands: [] });
    const realTablet = sender.tabletOf;
    afterAll(() => { sender.tabletOf = realTablet; });

    test("a due reminder is handed to the tablet as a normal-WhatsApp message", async () => {
        const owner = new mongoose.Types.ObjectId();
        const tablet = await HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW) });
        sender.tabletOf = async () => tablet;
        const doc = await Reminder.create({ owner, status: "scheduled", contact: "dad", name: "Parveen", phone: "919899334123", text: "ring the bank", dueAt: new Date(NOW - 1000) });
        await reminders.tickAll(NOW);
        const sent = await WaSend.findOne({ owner }).lean();
        assert.ok(sent, "a WhatsApp send was queued");
        assert.equal(sent.account, "normal");
        assert.equal(sent.kind, "reminder");
        assert.equal(sent.text, "ring the bank");
        assert.equal(sent.phone, "919899334123");
        assert.equal((await Reminder.findById(doc._id).lean()).status, "sending");
        // The tablet must not archive the chat after a reminder (only lead sheets do that).
        const stored = await HomeDevice.findById(tablet._id).lean();
        const cmd = stored.commands.find((c) => c.type === "send_wa");
        assert.equal(cmd.args.archive, false);

        // The tablet answers: the reminder is marked sent.
        await WaSend.updateOne({ _id: sent._id }, { $set: { status: "sent", doneAt: new Date(NOW + 5000) } });
        await reminders.tickAll(NOW + 10000);
        assert.equal((await Reminder.findById(doc._id).lean()).status, "sent");
    });

    test("waits while another message is queued on the tablet", async () => {
        const owner = new mongoose.Types.ObjectId();
        const tablet = tabletFor(owner);
        sender.tabletOf = async () => tablet;
        await WaSend.create({ owner, phone: "1", text: "sheet", kind: "scheduled", status: "queued", queuedAt: new Date(NOW) });
        const doc = await Reminder.create({ owner, status: "scheduled", contact: "mom", name: "Mom", phone: "919811946056", text: "t", dueAt: new Date(NOW - 1000) });
        await reminders.tickAll(NOW);
        assert.equal((await Reminder.findById(doc._id).lean()).status, "scheduled");
    });

    test("a reminder due while the tablet is offline waits for it", async () => {
        const owner = new mongoose.Types.ObjectId();
        sender.tabletOf = async () => null;
        const doc = await Reminder.create({ owner, status: "scheduled", contact: "dad", name: "Dad", phone: "919899334123", text: "t", dueAt: new Date(NOW - 1000) });
        await reminders.tickAll(NOW);
        assert.equal((await Reminder.findById(doc._id).lean()).status, "scheduled");
    });
});

describe("the calendar: pick the day, the hour and the minute with buttons", () => {
    test("the date step shows a month grid, past days cannot be picked, and the picked time is India time", async () => {
        const owner = new mongoose.Types.ObjectId();
        const view = await reminders.start(owner, "Yash");
        const id = view.reply_markup.inline_keyboard[0][0].callback_data.split(":")[2];
        await reminders.callback(owner, `rm:to:${id}:tanush`, "", NOW);
        const cal = await reminders.callback(owner, `rm:when:${id}:date`, "", NOW);
        const days = cal.view.reply_markup.inline_keyboard.flat().filter((b) => /^rm:cd:/.test(b.callback_data));
        // NOW is 25 Nov 2026 in India: 25 to 30 Nov are pickable, nothing earlier.
        assert.deepEqual(days.map((b) => b.callback_data.split(":")[3]), ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"]);
        const hours = await reminders.callback(owner, `rm:cd:${id}:2026-11-30`, "", NOW);
        assert.match(hours.view.text, /30 Nov 2026/);
        const minutes = await reminders.callback(owner, `rm:ch:${id}:2026-11-30:18`, "", NOW);
        assert.equal(minutes.view.reply_markup.inline_keyboard[0].length, 4);
        const picked = await reminders.callback(owner, `rm:cm:${id}:2026-11-30:18:00`, "", NOW);
        assert.match(picked.view.text, /Type the message/);
        assert.equal((await Reminder.findById(id).lean()).dueAt.toISOString(), "2026-11-30T12:30:00.000Z");
    });

    test("a time that has already passed is refused and the calendar comes back", async () => {
        const owner = new mongoose.Types.ObjectId();
        const view = await reminders.start(owner, "Yash");
        const id = view.reply_markup.inline_keyboard[0][0].callback_data.split(":")[2];
        await reminders.callback(owner, `rm:to:${id}:mom`, "", NOW);
        await reminders.callback(owner, `rm:when:${id}:date`, "", NOW);
        // 25 Nov 2026 at 10:00 India time has already gone (NOW is 11:30)
        const r = await reminders.callback(owner, `rm:cm:${id}:2026-11-25:10:00`, "", NOW);
        assert.match(r.view.text, /already passed/);
        assert.match(r.view.text, /Pick the day/);
        assert.equal((await Reminder.findById(id).lean()).dueAt, null);
    });
});

describe("Tanush's reminders go to Telegram, not WhatsApp", () => {
    test("a due Tanush reminder is sent as a Telegram card, and the tablet is not used", async () => {
        const owner = new mongoose.Types.ObjectId();
        const User = require("../models/schema");
        const bot = require("../utils/telegramBot");
        const realFind = User.findById, realCard = bot.sendReminderCard;
        const cards = [];
        User.findById = async () => ({ _id: owner });
        bot.sendReminderCard = async (user, html) => { cards.push(html); return true; };
        try {
            const doc = await Reminder.create({ owner, status: "scheduled", contact: "tanush", name: "Tanush", phone: "918130483894", text: "call the bank", dueAt: new Date(NOW - 1000) });
            await reminders.tickAll(NOW);
            assert.equal((await Reminder.findById(doc._id).lean()).status, "sent");
            assert.equal(cards.length, 1);
            assert.match(cards[0], /REMINDER/);
            assert.match(cards[0], /<blockquote>call the bank<\/blockquote>/);
            assert.equal(await WaSend.countDocuments({ owner }), 0);
        } finally {
            User.findById = realFind; bot.sendReminderCard = realCard;
        }
    });
});


describe("the We Three group reminder", () => {
    test("it reaches the tablet as a group send, kept in the chat, and the tablet command keeps the group name", async () => {
        const owner = new mongoose.Types.ObjectId();
        const tablet = await HomeDevice.create({ owner, name: "Hub", kind: "hub", status: { agent: "stashr-hub" }, online: true, lastSeen: new Date(NOW) });
        const realTablet = sender.tabletOf;
        sender.tabletOf = async () => tablet;
        try {
            const doc = await Reminder.create({ owner, status: "scheduled", contact: "wethree", name: "We Three", phone: "", text: "dinner at 8", dueAt: new Date(NOW - 1000) });
            await reminders.tickAll(NOW);
            const send = await WaSend.findOne({ owner }).lean();
            assert.ok(send, "a send was queued");
            assert.equal(send.text, "dinner at 8");
            const stored = await HomeDevice.findById(tablet._id).lean();
            const cmd = stored.commands.find((c) => c.type === "send_wa");
            assert.equal(cmd.args.group, "We Three");
            assert.equal(cmd.args.archive, false);
            assert.equal((await Reminder.findById(doc._id).lean()).status, "sending");
        } finally { sender.tabletOf = realTablet; }
    });

    test("the tablet command is accepted with a group name and no number", () => {
        const home = require("../utils/home");
        const sendId = "a".repeat(24);
        const cmd = home.cleanCommand("hub", "send_wa", { group: "We Three", text: "hi", sendId });
        assert.ok(cmd, "accepted");
        assert.equal(cmd.args.group, "We Three");
        assert.equal(home.cleanCommand("hub", "send_wa", { text: "hi", sendId }), null, "a number is still needed for a person");
    });
});

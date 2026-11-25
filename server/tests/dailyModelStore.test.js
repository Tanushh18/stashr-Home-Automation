const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

const store = require("../utils/dailyModelStore");
const HomeDevice = require("../models/homeDevice");
const HomeEvent = require("../models/homeEvent");
const HomeSettings = require("../models/homeSettings");
const PlaceSample = require("../models/placeSample");
const LearnedPlace = require("../models/learnedPlace");
const TelegramNotification = require("../models/TelegramNotification");
const DailyStat = require("../models/dailyStat");

const TZ = "Asia/Kolkata";
const homeSpot = { lat: 28.6139, lon: 77.209, radius: 200 };
const north = (m) => 28.6139 + m / 111195;
const at = (date, h, m = 0) => Date.parse(`${date}T00:00:00+05:30`) + (h * 60 + m) * 60_000;
const NOW = at("2026-11-25", 11, 0);
let mongo, owner, phone;

before(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
after(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
    for (const m of [HomeDevice, HomeEvent, HomeSettings, PlaceSample, LearnedPlace, TelegramNotification, DailyStat]) await m.deleteMany({});
    owner = new mongoose.Types.ObjectId();
    await HomeSettings.create({ owner, homeSpot, timezone: TZ, usage: { "2026-11-24": { minutes: 95 } } });
    phone = await HomeDevice.create({ owner, kind: "phone", name: "Mukta phone", person: "Mukta", lastSeen: new Date(NOW - 60_000), status: { battery: { pct: 67, charging: false }, wifi: false, location: { lat: north(3710), lon: 77.209, acc: 20, at: NOW - 60_000, act: "still", speed: 0 } } });
});

const sample = (date, h, m, meters, extra = {}) => PlaceSample.create({ owner, phone: phone._id, at: new Date(at(date, h, m)), lat: north(meters), lon: 77.209, acc: 20, act: "still", expireAt: new Date(NOW + 86400000), ...extra });

describe("the day's numbers come from what Stashr keeps", () => {
    test("collectDay: phone movement, events, TV, Telegram, one row", async () => {
        const D = "2026-11-24";
        await sample(D, 9, 0, 20); await sample(D, 9, 10, 20); await sample(D, 9, 20, 3000, { act: "drive" }); await sample(D, 9, 30, 6000, { act: "drive" });
        await HomeEvent.create({ owner, kind: "presence_away", text: "left", at: new Date(at(D, 9, 15)) });
        await HomeEvent.create({ owner, kind: "presence_home", text: "back", at: new Date(at(D, 18, 0)) });
        await TelegramNotification.create({ owner, category: "home", body: "x", status: "sent", createdAt: new Date(at(D, 10, 0)) });
        await TelegramNotification.create({ owner, category: "home", body: "y", status: "failed", createdAt: new Date(at(D, 11, 0)) });
        const settings = await HomeSettings.findOne({ owner }).lean();
        const m = await store.collectDay(owner, D, { settings, tz: TZ, now: NOW });
        assert.equal(m["phone|Mukta|reports"], 4);
        assert.equal(m["phone|Mukta|km"], 6);
        assert.equal(m["home|arrivals"], 1);
        assert.equal(m["home|leaves"], 1);
        assert.equal(m["tv|minutes"], 95);
        assert.equal(m["telegram|total"], 2);
        assert.equal(m["telegram|failed"], 1);
        assert.equal(m["money|tx"], undefined);                        // no money entries at all: not "zero"
    });

    test("a source counts only from its first record: before it, zero means 'not kept', not 'none'", async () => {
        await sample("2026-11-22", 9, 0, 20);
        await HomeEvent.create({ owner, kind: "presence_home", text: "back", at: new Date(at("2026-11-24", 18, 0)) });
        await TelegramNotification.create({ owner, category: "home", body: "x", status: "sent", createdAt: new Date(at("2026-11-24", 10, 0)) });
        const settings = await HomeSettings.findOne({ owner }).lean();
        const before = await store.collectDay(owner, "2026-11-22", { settings, tz: TZ, now: NOW });
        assert.equal(before["phone|Mukta|reports"], 1);
        assert.equal(before["telegram|total"], undefined);             // the history of notifications began on the 24th
        assert.equal(before["home|arrivals"], undefined);              // so did the timeline
        const after = await store.collectDay(owner, "2026-11-24", { settings, tz: TZ, now: NOW });
        assert.equal(after["telegram|total"], 1);
        assert.equal(after["home|arrivals"], 1);
        await sample("2026-11-25", 9, 0, 20);                          // something happened that day (a phone reported), but no Telegram message
        const quietLater = await store.collectDay(owner, "2026-11-25", { settings, tz: TZ, now: NOW });
        assert.equal(quietLater["telegram|total"], 0);                 // after the first record a day with none is really none
    });

    test("ensureHistory stores finished days that have data, once; empty days are not invented", async () => {
        await sample("2026-11-23", 9, 0, 20); await sample("2026-11-24", 9, 0, 20);
        const settings = await HomeSettings.findOne({ owner }).lean();
        assert.equal(await store.ensureHistory(owner, { settings, tz: TZ, now: NOW }), 2);
        assert.equal(await store.ensureHistory(owner, { settings, tz: TZ, now: NOW }), 0);
        const rows = await DailyStat.find({ owner }).sort({ date: 1 }).lean();
        assert.deepEqual(rows.map((r) => r.date), ["2026-11-23", "2026-11-24"]);
        assert.ok(rows.every((r) => r.complete === true));
    });
});

describe("rows made by older rules", () => {
    test("an old row is made again, and an old row of a day with no data is removed", async () => {
        await sample("2026-11-23", 9, 0, 20);
        const settings = await HomeSettings.findOne({ owner }).lean();
        const oldMetrics = { "telegram|total": 0, "home|arrivals": 0 };
        await DailyStat.create({ owner, date: "2026-11-23", metrics: oldMetrics, complete: true, expireAt: new Date(NOW + 86400000) });      // v defaults to 1
        await DailyStat.create({ owner, date: "2026-11-20", metrics: oldMetrics, complete: true, expireAt: new Date(NOW + 86400000) });      // a day Stashr kept nothing for
        await store.ensureHistory(owner, { settings, tz: TZ, now: NOW });
        const fresh = await DailyStat.findOne({ owner, date: "2026-11-23" }).lean();
        assert.equal(fresh.v, 2);
        assert.equal(fresh.metrics["telegram|total"], undefined);
        assert.equal(fresh.metrics["phone|Mukta|reports"], 1);
        assert.equal(await DailyStat.countDocuments({ owner, date: "2026-11-20" }), 0);
    });
});

describe("phones now and the overview", () => {
    test("a phone at a learned place is named, with what it is doing", async () => {
        await LearnedPlace.create({ owner, places: [{ id: "a", name: "Office", lat: north(3700), lon: 77.209, radiusM: 80 }] });
        const settings = await HomeSettings.findOne({ owner }).lean();
        const list = await store.phonesNow(owner, { settings, tz: TZ, now: NOW });
        assert.equal(list.length, 1);
        assert.equal(list[0].place, "Office");
        assert.match(list[0].sentence, /^Mukta is at Office, standing still, battery 67%\.$/);
    });

    test("overview: still learning with two days, then ready and flags a long quiet", async () => {
        for (const d of ["2026-11-23", "2026-11-24"]) await sample(d, 9, 0, 20);
        let o = await store.overview(owner, { now: NOW });
        assert.equal(o.date, "2026-11-25");
        assert.equal(o.days, 2);
        assert.equal(o.ready, false);
        // Six ordinary past days with a short longest quiet, then a day that is quiet for hours.
        await DailyStat.deleteMany({ owner });
        const days = ["2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24"];
        for (const [i, d] of days.entries()) for (let h = 6; h <= 22; h++) for (const mm of [0, 20, 40]) await sample(d, h, mm, 20);
        o = await store.overview(owner, { now: NOW });
        assert.equal(o.ready, true);
        assert.equal(o.days, 8);
        // Today (so far, to 11:00) has only a 06:00 report: it has been quiet since, which is far more than usual.
        await PlaceSample.deleteMany({ owner, at: { $gte: new Date(at("2026-11-25", 0)) } });
        await sample("2026-11-25", 6, 0, 20);
        o = await store.overview(owner, { now: NOW });
        const quiet = o.unusual.find((u) => u.metric === "phone|Mukta|silentMaxMin");
        assert.ok(quiet, "the long quiet is flagged");
        assert.equal(quiet.direction, "high");
        assert.equal(o.phones.length, 1);
    });

    test("dates and day starts follow the household's time zone", () => {
        assert.equal(store.dateOf(Date.parse("2026-11-24T20:00:00Z"), TZ), "2026-11-25");   // 01:30 the next day in India
        assert.equal(store.dayStartMs("2026-11-25", TZ), Date.parse("2026-11-24T18:30:00Z"));
        assert.equal(store.addDays("2026-11-30", 1), "2026-12-01");
    });
});

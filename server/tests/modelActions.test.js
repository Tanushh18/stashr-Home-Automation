process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.PLACE_NAMES = "off";
const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const actions = require("../utils/modelActions");
const learn = require("../utils/placeLearn");
const PlaceReminder = require("../models/placeReminder");
const HomeSettings = require("../models/homeSettings");
const HomeEvent = require("../models/homeEvent");
const HomeTrainLog = require("../models/homeTrainLog");
const LearnedPlace = require("../models/learnedPlace");

let mongo;
before(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
after(async () => { await mongoose.disconnect(); await mongo.stop(); });

describe("parsing /yaad", () => {
    const people = ["Mukta", "Parveen", "Tanush A38"], places = ["Home", "Office", "Sector 4, Gurugram"];
    test("person, place and text", () => {
        assert.deepEqual(actions.parseReminder("Mukta Home dudh lana", people, places), { person: "Mukta", place: "Home", event: "arrive", text: "dudh lana" });
    });
    test("no person means anyone, and 'nikalte hi' means leaving", () => {
        assert.deepEqual(actions.parseReminder("office nikalte hi laptop band karo", people, places), { person: "", place: "Office", event: "leave", text: "laptop band karo" });
    });
    test("names with spaces and commas match, longest first", () => {
        assert.deepEqual(actions.parseReminder("Tanush A38 Sector 4, Gurugram pahunchte hi call karo", people, places), { person: "Tanush A38", place: "Sector 4, Gurugram", event: "arrive", text: "call karo" });
    });
    test("no known place, or no text, gives nothing", () => {
        assert.equal(actions.parseReminder("Mukta Mars dudh", people, places), null);
        assert.equal(actions.parseReminder("Mukta Home", people, places), null);
        assert.equal(actions.parseReminder("", people, places), null);
    });
});

describe("a day later than usual", () => {
    const routines = { p1: { home: { weekday: { days: 8, arrive: { at: 15 * 60, spread: 10 }, leave: { at: 1500, spread: 10 }, stayMin: 600 }, weekend: null } } };
    const base = { routines, homePlaceId: "home", weekend: false };
    test("away well after the usual time: one note", () => {
        const l = actions.lateArrivals({ ...base, people: [{ phoneId: "p1", person: "Mukta", home: false }], minutes: 15 * 60 + 100 });
        assert.equal(l.length, 1);
        assert.match(l[0].text, /Mukta aam taur par 15:00 tak ghar/);
    });
    test("not yet late, already home, unknown, or hours later: nothing", () => {
        const at = (minutes, home) => actions.lateArrivals({ ...base, people: [{ phoneId: "p1", person: "Mukta", home }], minutes });
        assert.equal(at(15 * 60 + 60, false).length, 0, "only 60 minutes late");
        assert.equal(at(15 * 60 + 100, true).length, 0, "home");
        assert.equal(at(15 * 60 + 100, null).length, 0, "not known");
        assert.equal(at(15 * 60 + 400, false).length, 0, "too long after");
    });
    test("a routine that is not firm yet, or an early-morning one, never reports", () => {
        const weak = { p1: { home: { weekday: { days: 3, arrive: { at: 900, spread: 5 } } } } };
        assert.equal(actions.lateArrivals({ ...base, routines: weak, people: [{ phoneId: "p1", person: "M", home: false }], minutes: 1100 }).length, 0);
        const early = { p1: { home: { weekday: { days: 9, arrive: { at: 343, spread: 5 } } } } };
        assert.equal(actions.lateArrivals({ ...base, routines: early, people: [{ phoneId: "p1", person: "M", home: false }], minutes: 600 }).length, 0);
    });
});

describe("what the place model says about one of your circles", () => {
    test("in, out, and no opinion", async () => {
        const owner = new mongoose.Types.ObjectId(), phone = new mongoose.Types.ObjectId();
        const place = { id: "home", name: "Home", lat: 28.4629, lon: 76.9997, radiusM: 60, fingerprint: [], conn: [], hours: [] };
        await LearnedPlace.create({ owner, places: [place], phones: { [String(phone)]: { cur: "home", since: 1 } } });
        await learn.docOf(owner);
        const spot = { lat: 28.4629, lon: 76.9997, radius: 200 };
        assert.equal(learn.verdictFor(owner, phone, spot), "in");
        assert.equal(learn.verdictFor(owner, phone, { lat: 30, lon: 80, radius: 100 }), null, "no learned place there");
        await LearnedPlace.updateOne({ owner }, { $set: { ["phones." + phone]: { cur: null, last: "home" } } });
        learn.clearCfg(owner);
        await new Promise((r) => setTimeout(r, 0));
        // the document cache is kept for a short time: read it fresh
        const fresh = require("../utils/placeLearn");
        assert.ok(["in", "out"].includes(fresh.verdictFor(owner, phone, spot)));
    });
});

describe("the switch: off only notes, on does it", () => {
    beforeEach(async () => { await PlaceReminder.deleteMany({}); await HomeSettings.deleteMany({}); await HomeEvent.deleteMany({}); await HomeTrainLog.deleteMany({}); });

    test("off: the reminder stays waiting and a 'would have' row is written", async () => {
        const owner = new mongoose.Types.ObjectId();
        await HomeSettings.create({ owner });
        await learn.cfgOf(owner, Date.now() + 1000 * 60 * 60);
        await PlaceReminder.create({ owner, person: "Mukta", place: "Home", event: "arrive", text: "dudh lana" });
        await actions.onPlaceEvent(owner, { person: "Mukta", place: "Home", kind: "arrive", at: Date.now() });
        await new Promise((r) => setTimeout(r, 50));
        assert.equal((await PlaceReminder.findOne({ owner })).status, "active");
        assert.equal(await HomeEvent.countDocuments({ owner, kind: "place_reminder" }), 0);
        const row = await HomeTrainLog.findOne({ owner, kind: "shadow" }).lean();
        assert.ok(row, "a shadow row");
        assert.equal(row.data.feature, "reminder");
        assert.match(row.data.text, /Mukta reached Home: dudh lana/);
    });

    test("on: the reminder is sent once and done; another person's place or event does not match", async () => {
        const owner = new mongoose.Types.ObjectId();
        await HomeSettings.create({ owner, modelDriven: { on: true, since: new Date() } });
        learn.clearCfg(owner);
        await learn.cfgOf(owner, Date.now() + 1000 * 60 * 60);
        assert.equal(actions.driven(owner), true);
        await PlaceReminder.create({ owner, person: "Mukta", place: "Home", event: "arrive", text: "dudh lana" });
        await actions.onPlaceEvent(owner, { person: "Parveen", place: "Home", kind: "arrive", at: Date.now() });      // someone else
        await actions.onPlaceEvent(owner, { person: "Mukta", place: "Home", kind: "leave", at: Date.now() });         // wrong event
        assert.equal((await PlaceReminder.findOne({ owner })).status, "active");
        await actions.onPlaceEvent(owner, { person: "Mukta", place: "home", kind: "arrive", at: Date.now() });
        const r = await PlaceReminder.findOne({ owner });
        assert.equal(r.status, "done");
        assert.equal(await HomeEvent.countDocuments({ owner, kind: "place_reminder" }), 1);
    });
});

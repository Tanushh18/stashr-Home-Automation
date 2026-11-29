process.env.ALLOW_SIGNUP = "true";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.PLACE_NAMES = "off";                 // no lookups on the internet from a test
const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

const learn = require("../utils/placeLearn");
const model = require("../utils/placeModel");
const { hashId } = require("../utils/roomModel");
const PlaceSample = require("../models/placeSample");
const LearnedPlace = require("../models/learnedPlace");
const HomeSettings = require("../models/homeSettings");
const HomeDevice = require("../models/homeDevice");
const HomeEvent = require("../models/homeEvent");
const User = require("../models/schema");
const { TZ, at, PLACES, month } = require("./helpers/placeSim");

let mongo, app, owner, phone, token;
const mac = (id) => { const h = crypto.createHash("md5").update(String(id)).digest("hex"); return "02:00:" + h.slice(0, 8).replace(/(..)/g, "$1:").slice(0, -1); };
const auth = () => ({ Authorization: `Bearer ${token}` });

/** The simulated month as rows in the database, the way observe() would have stored them (ids hashed with this household's key). */
const rowsOf = (samples, phoneId) => samples.map((s) => ({
    owner, phone: phoneId, at: new Date(s.at), lat: Number.isFinite(s.lat) ? s.lat : 0, lon: Number.isFinite(s.lon) ? s.lon : 0, acc: s.acc, speed: s.speed, act: s.act, same: false,
    conn: s.conn ? hashId(owner, mac(s.conn)) : "", wifi: (s.wifi || []).map((w) => ({ b: hashId(owner, mac(w.b)), r: w.r })), expireAt: new Date(Date.now() + 120 * 24 * 3600 * 1000)
}));

before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    app = require("../app");
    await request(app).post("/register").send({ name: "Ana", email: "ana@example.com", password: "master-pass", cpassword: "master-pass" });
    token = (await request(app).post("/login").send({ email: "ana@example.com", password: "master-pass", client: "mobile" })).body.token;
    owner = (await User.findOne({ email: "ana@example.com" }))._id;
});
after(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
    await PlaceSample.deleteMany({}); await LearnedPlace.deleteMany({}); await HomeSettings.deleteMany({}); await HomeDevice.deleteMany({}); await HomeEvent.deleteMany({});
    learn.forget(owner);
    phone = await HomeDevice.create({ owner, name: "Parveen", kind: "phone", person: "Parveen", tokenHash: "x".repeat(64), tokenHint: "abcd" });
    await HomeSettings.create({ owner, homeSpot: { lat: PLACES.home.lat, lon: PLACES.home.lon, radius: 200 } });
});

describe("keeping samples", () => {
    test("a report becomes one sample with hashed Wi-Fi ids; the same spot a minute later adds nothing", async () => {
        const loc = { lat: 28.61, lon: 77.2, acc: 30, at: Date.now(), speed: 0, act: "still" };
        const scan = { wifi: [{ b: "AA:BB:CC:00:00:01", r: -50 }, { b: "AA:BB:CC:00:00:02", r: -60 }, { b: "bad", r: 5 }] };
        await learn.observe(owner, phone, { loc, scan, bssid: "aa:bb:cc:00:00:01", now: Date.now() });
        await learn.observe(owner, phone, { loc: { ...loc, at: Date.now() + 60000 }, scan, bssid: "aa:bb:cc:00:00:01", now: Date.now() + 60000 });
        const rows = await PlaceSample.find({}).lean();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].wifi.length, 2);                                                  // the junk entry is dropped
        for (const w of rows[0].wifi) assert.match(w.b, /^[0-9a-f]{12}$/);                     // hashed: no address is kept
        assert.ok(!JSON.stringify(rows[0]).toLowerCase().includes("aa:bb:cc"));
        assert.equal(rows[0].conn, hashId(owner, "aa:bb:cc:00:00:01"));
        assert.ok(new Date(rows[0].expireAt).getTime() > Date.now() + 119 * 24 * 3600 * 1000);   // deleted by the database after 120 days
    });

    test("learning switched off keeps nothing", async () => {
        await learn.setSettings(owner, { enabled: false });
        await learn.observe(owner, phone, { loc: { lat: 28.61, lon: 77.2, acc: 30, at: Date.now() }, now: Date.now() });
        assert.equal(await PlaceSample.countDocuments({}), 0);
    });

    test("a position that is not a position is ignored", async () => {
        assert.equal(await learn.observe(owner, phone, { loc: { lat: "x", lon: 77, at: Date.now() } }), null);
        assert.equal(await learn.observe(owner, phone, { loc: null }), null);
        assert.equal(await PlaceSample.countDocuments({}), 0);
    });
});

describe("learning from a month", () => {
    const { samples } = month(7);
    const early = samples.filter((s) => s.at < at(41, "00:00"));

    test("the nightly training finds the four places, names Home from the home spot, and scores itself", async () => {
        await PlaceSample.insertMany(rowsOf(early, phone._id));
        const r = await learn.train(owner, { now: at(41, "03:00") });
        assert.equal(r.places, 4);
        const doc = await LearnedPlace.findOne({ owner }).lean();
        assert.equal(doc.places.length, 4);
        const home = doc.places.find((p) => model.dist(p, PLACES.home) < 80);
        assert.equal(home.name, "Home");
        assert.equal(home.source, "auto");
        assert.equal(doc.places.filter((p) => !p.name).length, 3);                              // the others wait for a name
        assert.ok(doc.accuracy.overall.precision >= 0.9 && doc.accuracy.overall.recall >= 0.9, JSON.stringify(doc.accuracy.overall));
        assert.ok(doc.trainedAt);
    });

    test("training also learns which place follows which, and scores that", async () => {
        await PlaceSample.insertMany(rowsOf(early, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const doc = await LearnedPlace.findOne({ owner }).lean();
        const mk = doc.markov[String(phone._id)];
        assert.ok(mk && mk.o1 && mk.o2 && mk.o0);
        assert.ok(doc.accuracy.nextPlace.n > 20, JSON.stringify(doc.accuracy.nextPlace));
        assert.ok(doc.accuracy.nextPlace.top1 >= 0.7, JSON.stringify(doc.accuracy.nextPlace));
        assert.ok(doc.places.every((p) => Number.isFinite(p.accMedian)));
    });

    test("a place named on the owner's saved Places is named from it", async () => {
        await HomeSettings.updateOne({ owner }, { $set: { places: [{ id: "p1", name: "Office", lat: PLACES.office.lat, lon: PLACES.office.lon, radius: 60 }] } });
        learn.forget(owner);
        await PlaceSample.insertMany(rowsOf(early, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const doc = await LearnedPlace.findOne({ owner }).lean();
        assert.equal(doc.places.find((p) => model.dist(p, PLACES.office) < 80).name, "Office");
    });

    test("training again keeps the names a person gave", async () => {
        await PlaceSample.insertMany(rowsOf(early, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const market = (await LearnedPlace.findOne({ owner }).lean()).places.find((p) => model.dist(p, PLACES.market) < 80);
        await learn.setName(owner, market.id, "  Sabzi <b>mandi</b> ", "user");
        await learn.train(owner, { now: at(42, "03:00") });
        const again = (await LearnedPlace.findOne({ owner }).lean()).places.find((p) => p.id === market.id);
        assert.ok(again, "the market lost its id");
        assert.equal(again.name, "Sabzi mandi");                                               // markup is stripped
    });

    test("too little to learn from gives nothing, and does not throw", async () => {
        assert.equal(await learn.train(owner), null);
        await PlaceSample.insertMany(rowsOf(early.slice(0, 10), phone._id));
        assert.equal(await learn.train(owner), null);
    });

    test("the first model is made as soon as there are days of samples, without waiting for 3 am", async () => {
        await PlaceSample.insertMany(rowsOf(early, phone._id));
        await learn.tickAll(at(41, "15:00"));
        assert.ok((await LearnedPlace.findOne({ owner }).lean()).trainedAt);
    });

    test("a missed or failed 3 am run is tried again the next hour, until the 8 am report; a finished one is not repeated", async () => {
        await PlaceSample.insertMany(rowsOf(early, phone._id));
        await learn.train(owner, { now: at(44, "03:00") });                                      // a model already exists
        const trainedAt = async () => new Date((await LearnedPlace.findOne({ owner }).lean()).trainedAt).getTime();
        const lastDay = async () => ((await HomeSettings.findOne({ owner }).lean()).placeLearning || {}).lastTrainDay || "";
        // 03:00 of day 45: the run fails (the database errors), so the day is not marked done
        const realFind = PlaceSample.find;
        PlaceSample.find = () => { throw new Error("boom"); };
        try { await learn.tickAll(at(45, "03:00")); } finally { PlaceSample.find = realFind; }
        assert.equal(await lastDay(), "");
        await learn.tickAll(at(45, "03:01"));                                                    // the same hour is not tried twice
        assert.equal(await trainedAt(), at(44, "03:00"));
        await learn.tickAll(at(45, "04:00"));                                                    // the next hour catches up
        assert.equal(await trainedAt(), at(45, "04:00"));
        assert.ok(await lastDay());
        await learn.tickAll(at(45, "05:00"));                                                    // done for the day
        assert.equal(await trainedAt(), at(45, "04:00"));
        // a night the server was down for 03:00–07:59 is left to the next night (not trained in the day)
        await learn.tickAll(at(46, "09:00"));
        assert.equal(await trainedAt(), at(45, "04:00"));
        await learn.tickAll(at(47, "03:00"));
        assert.equal(await trainedAt(), at(47, "03:00"));
    });
});

describe("arriving, leaving, naming", () => {
    const { samples } = month(7);
    const train = samples.filter((s) => s.at < at(41, "00:00")), live = samples.filter((s) => s.at >= at(40, "12:00") && s.at < at(42, "23:59"));
    const asked = [];
    let realAsk;
    before(() => { const bot = require("../utils/telegramBot"); realAsk = bot.askPlaceName; bot.askPlaceName = async (u, o) => { asked.push(o); return true; }; });
    after(() => { require("../utils/telegramBot").askPlaceName = realAsk; });

    const replayLive = async () => {
        for (const s of live) {
            await learn.observe(owner, phone, { loc: { lat: s.lat, lon: s.lon, acc: s.acc, at: s.at, speed: s.speed, act: s.act }, scan: { wifi: (s.wifi || []).map((w) => ({ b: mac(w.b), r: w.r })) }, bssid: s.conn ? mac(s.conn) : "", now: s.at });
        }
    };

    test("a named place is announced on arrival with its name and left with how long the stay was; an unnamed one is asked about once", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const doc = await LearnedPlace.findOne({ owner }).lean();
        const office = doc.places.find((p) => model.dist(p, PLACES.office) < 80);
        await learn.setName(owner, office.id, "Office", "user");
        asked.length = 0;
        await replayLive();
        const lines = (await HomeEvent.find({}).sort({ at: 1 }).lean()).map((e) => [e.kind, e.text]);
        const reached = lines.filter(([k, t]) => k === "learned_arrived" && /reached Office/.test(t));
        assert.ok(reached.length >= 2, JSON.stringify(lines.slice(0, 6)));
        assert.match(reached[0][1], /Parveen reached Office · \d\d:\d\d · \d+% sure/);
        const left = lines.filter(([k, t]) => k === "learned_left" && /left Office/.test(t));
        assert.ok(left.length >= 2);
        assert.ok(left.some(([, t]) => /stayed 8 h \d+ min/.test(t)), JSON.stringify(left));       // a whole day at the office (the first line is the partly replayed first day)
        // Home is the presence watch's to say, so the learned model keeps it on the timeline only
        assert.ok(lines.some(([k]) => k === "learned_home"));
        assert.ok(!lines.some(([k, t]) => k === "learned_arrived" && /Home/.test(t)));
        // the market and the class have no name: one question each, never repeated within three days
        assert.ok(asked.length >= 1 && asked.length <= 2, String(asked.length));
        assert.equal(new Set(asked.map((a) => a.placeId)).size, asked.length);
        assert.match(asked[0].text, /place you keep going to/);
        const after = await LearnedPlace.findOne({ owner }).lean();
        for (const a of asked) assert.ok(after.asked[a.placeId] > 0);
        // the state machine remembers the places before a trip (the destination model needs them)
        const st = after.phones[String(phone._id)];
        assert.ok(st.last, JSON.stringify(st));
        assert.ok(after.places.some((p) => p.id === st.last));
    });

    test("a tap on Telegram names the place for good; 'not now' stops the asking", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const places = (await LearnedPlace.findOne({ owner }).lean()).places.filter((p) => !p.name);
        const r = await learn.nameFromTelegram(owner, places[0].id, "1");
        assert.equal(r.place.name, "Office");
        assert.equal(r.place.source, "user");
        const skipped = await learn.nameFromTelegram(owner, places[1].id, "x");
        assert.equal(skipped.skipped, true);
        assert.ok((await LearnedPlace.findOne({ owner }).lean()).asked[places[1].id] > Date.now() + 20 * 24 * 3600 * 1000);
        assert.equal(await learn.nameFromTelegram(owner, places[0].id, "99"), null);
        assert.equal(await learn.setName(owner, "zzzzzzzzzz", "Gym"), null);
    });

    test("two places that are really one can be merged, and one can be forgotten", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const [a, b, c] = (await LearnedPlace.findOne({ owner }).lean()).places;
        assert.equal(await learn.mergePlaces(owner, b.id, a.id), true);
        assert.equal((await LearnedPlace.findOne({ owner }).lean()).places.length, 3);
        assert.equal(await learn.removePlace(owner, c.id), true);
        const doc = await LearnedPlace.findOne({ owner }).lean();
        assert.equal(doc.places.length, 2);
        assert.equal(doc.places.find((p) => p.id === a.id).visits, a.visits + b.visits);
        assert.equal(await learn.mergePlaces(owner, a.id, a.id), false);
    });

    test("what the phone is told: attach the Wi-Fi list and watch the busiest places, but not on a low battery", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        learn.hintFor(owner);                                            // fills the cache
        await new Promise((r) => setTimeout(r, 100));
        const hint = learn.hintFor(owner, 80);
        assert.equal(hint.placeOn, true);
        assert.ok(hint.placeFences.length >= 3 && hint.placeFences.length <= 8);
        for (const f of hint.placeFences) { assert.ok(f.r >= 150); assert.ok(f.id && Number.isFinite(f.lat)); }
        const low = learn.hintFor(owner, 15);
        assert.equal(low.placeOn, false);
        assert.deepEqual(low.placeFences, []);
    });

    test("the learned places decide how long the phone may sleep and whether a network fix is enough", async () => {
        assert.equal(learn.planFor(new mongoose.Types.ObjectId(), phone._id, { lat: 28.6, lon: 77.2, speed: 0, act: "still" }), null);    // nothing learned: the usual rules
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const office = (await LearnedPlace.findOne({ owner }).lean()).places.find((p) => model.dist(p, PLACES.office) < 80);
        await LearnedPlace.updateOne({ owner }, { $set: { ["phones." + phone._id]: { cur: office.id, since: Date.now() } } });
        learn.forget(owner);
        learn.hintFor(owner);                                              // fills the cache in the background
        await new Promise((r) => setTimeout(r, 150));
        // (judged in the evening, near the usual leave time: earlier in the day a routine lets a resting phone sleep longer, which has its own test)
        const evening = Date.UTC(2026, 10, 10, 17, 50) - 330 * 60000;
        const resting = learn.planFor(owner, phone._id, { lat: office.lat, lon: office.lon, speed: 0, act: "still" }, 70, evening);
        assert.equal(resting.kind, "resting");
        assert.equal(resting.sec, 30 * 60);
        // the same phone driving 4 km from anything it knows: a long sleep and a cheap fix
        const far = learn.planFor(owner, phone._id, { lat: 28.75, lon: 77.40, speed: 11, act: "drive" }, 70);
        assert.equal(far.kind, "moving");
        assert.equal(far.method, "net");
        assert.ok(far.sec > 120 && far.sec <= 600, String(far.sec));
        // driving up to the office: close to its edge, so a precise fix and short sleeps
        const near = learn.planFor(owner, phone._id, { lat: office.lat + 0.0021, lon: office.lon, speed: 8, act: "drive" }, 70);   // about 230 m away
        assert.equal(near.method, "gps");
        assert.ok(near.sec < 60, String(near.sec));
        // resting needs the phone to be still: walking about inside the place is not resting
        assert.equal(learn.planFor(owner, phone._id, { lat: office.lat, lon: office.lon, speed: 1.4, act: "walk" }, 70).kind, "moving");
    });

    test("the nightly training learns each phone's routine at each place, and writes the morning report", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const doc = await LearnedPlace.findOne({ owner }).lean();
        const office = doc.places.find((p) => model.dist(p, PLACES.office) < 80);
        const mine = doc.routines[String(phone._id)];
        assert.ok(mine && mine[office.id], "a routine for this phone at the office");
        const r = mine[office.id];
        assert.ok(r.visits >= 3 && r.days >= 3);
        assert.ok(r.weekday && r.weekday.days >= 3, "a weekday routine");
        assert.ok(r.weekday.arrive.at >= 6 * 60 && r.weekday.arrive.at <= 12 * 60, String(r.weekday.arrive.at));      // arrives in the morning
        assert.ok(r.weekday.leave.at >= 15 * 60 && r.weekday.leave.at <= 21 * 60, String(r.weekday.leave.at));        // leaves in the evening
        // the morning report was written, and says what the first model found
        assert.equal(doc.insights.changed, true);
        assert.match(doc.insights.text, /First model ready/);
    });

    test("a resting phone sleeps up to an hour long before its person usually leaves, and the use is counted", async () => {
        const modelUse = require("../utils/modelUse");
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const office = (await LearnedPlace.findOne({ owner }).lean()).places.find((p) => model.dist(p, PLACES.office) < 80);
        await LearnedPlace.updateOne({ owner }, { $set: {
            ["phones." + phone._id]: { cur: office.id, since: Date.now() },
            ["routines." + phone._id]: { [office.id]: { visits: 12, days: 12, weekday: { days: 12, arrive: { at: 580, spread: 5 }, leave: { at: 1090, spread: 15 }, stayMin: 500 }, weekend: null } }
        } });
        learn.forget(owner); learn.hintFor(owner);
        await new Promise((r) => setTimeout(r, 150));
        modelUse._pending.clear();
        const tuesday11 = Date.UTC(2026, 10, 10, 11, 0) - 330 * 60000;              // Tue 10 Nov 2026, 11:00 India time
        const plan = learn.planFor(owner, phone._id, { lat: office.lat, lon: office.lon, speed: 0, act: "still" }, 70, tuesday11);
        assert.equal(plan.kind, "resting");
        assert.equal(plan.sec, 3600);                                                  // the normal rest is 30 minutes
        const counts = [...modelUse._pending.values()][0].counts;
        assert.equal(counts.plan_resting, 1);
        assert.equal(counts.plan_stretch, 1);
        assert.equal(counts.plan_added_sec, 1800);
        // close to the usual leave time the normal plan applies again
        const tuesday1730 = Date.UTC(2026, 10, 10, 17, 30) - 330 * 60000;
        assert.equal(learn.planFor(owner, phone._id, { lat: office.lat, lon: office.lon, speed: 0, act: "still" }, 70, tuesday1730).sec, 30 * 60);
    });

    test("does the model agree with an automation the owner set up by hand? yes when it has the phone there, no when it does not, nothing when it knows nothing", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const office = (await LearnedPlace.findOne({ owner }).lean()).places.find((p) => model.dist(p, PLACES.office) < 80);
        await LearnedPlace.updateOne({ owner }, { $set: { ["phones." + phone._id]: { cur: office.id, since: Date.now() } } });
        learn.forget(owner); learn.hintFor(owner);
        await new Promise((r) => setTimeout(r, 150));
        const spot = { lat: office.lat, lon: office.lon, radius: 100 };
        assert.equal(learn.agreement(owner, phone._id, spot, true), true);             // "reached office" while the model has it at the office
        assert.equal(learn.agreement(owner, phone._id, spot, false), false);           // "left office" while the model still has it there
        assert.equal(learn.agreement(owner, phone._id, { lat: 12.9, lon: 77.5, radius: 100 }, true), null);          // a place the model has not learned
        assert.equal(learn.agreement(owner, new mongoose.Types.ObjectId(), spot, true), null);                       // a phone it knows nothing about
        assert.equal(learn.agreement(new mongoose.Types.ObjectId(), phone._id, spot, true), null);                   // an account with no model
    });

    test("is this trip going home? from the office toward the market it is not; toward home it is; with nothing to go on it says so", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const places = (await LearnedPlace.findOne({ owner }).lean()).places;
        const id = (k) => places.find((p) => model.dist(p, PLACES[k]) < 80).id;
        const fill = async () => { learn.forget(owner); learn.hintFor(owner); await new Promise((r) => setTimeout(r, 150)); };
        const mid = (a, b, f) => ({ lat: PLACES[a].lat + (PLACES[b].lat - PLACES[a].lat) * f, lon: PLACES[a].lon + (PLACES[b].lon - PLACES[a].lon) * f });
        const leftOffice = { cur: null, last: id("office"), prev: id("home"), since: null };
        await LearnedPlace.updateOne({ owner }, { $set: { ["phones." + phone._id]: leftOffice } });
        await fill();
        assert.ok(learn.headingHomeProb(owner, phone._id, mid("office", "market", 0.95)) < 0.35);         // arriving at the market
        assert.ok(learn.headingHomeProb(owner, phone._id, mid("office", "home", 0.5)) >= 0.35);           // on the way home
        // the 23 Nov case: the trip began at home, so it cannot be a trip home however the last fix lands
        await LearnedPlace.updateOne({ owner }, { $set: { ["phones." + phone._id]: { cur: null, last: id("home"), prev: id("office") } } });
        await fill();
        assert.ok(learn.headingHomeProb(owner, phone._id, { lat: PLACES.home.lat + 0.02, lon: PLACES.home.lon + 0.01 }) < 0.1);
        // at a place now, or no trip known: it cannot say
        await LearnedPlace.updateOne({ owner }, { $set: { ["phones." + phone._id]: { cur: id("office"), last: id("home") } } });
        await fill();
        assert.equal(learn.headingHomeProb(owner, phone._id, mid("office", "home", 0.5)), null);
        assert.equal(learn.headingHomeProb(owner, new mongoose.Types.ObjectId(), mid("office", "home", 0.5)), null);
        assert.equal(learn.headingHomeProb(new mongoose.Types.ObjectId(), phone._id, mid("office", "home", 0.5)), null);
    });

    test("where GPS is usually poor the phone is told so and is not asked for GPS there", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const office = (await LearnedPlace.findOne({ owner }).lean()).places.find((p) => model.dist(p, PLACES.office) < 80);
        await LearnedPlace.updateOne({ owner, "places.id": office.id }, { $set: { "places.$.accMedian": 130 } });
        learn.forget(owner); learn.hintFor(owner); await new Promise((r) => setTimeout(r, 150));
        const fences = learn.hintFor(owner, 80).placeFences;
        assert.equal(fences.find((f) => f.id === office.id).lowGps, true);
        assert.ok(fences.some((f) => f.lowGps === false));
        // driving up to the office, close to its edge: GPS would normally be chosen, but not at a place where it does not work
        const loc = { lat: office.lat + 0.0021, lon: office.lon, speed: 8, act: "drive" };
        assert.equal(learn.planFor(owner, phone._id, loc, 70).method, "net");
    });

    test("deleting everything removes every sample and the model", async () => {
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        await learn.train(owner, { now: at(41, "03:00") });
        const r = await learn.wipe(owner);
        assert.ok(r.samples > 100 && r.model === 1);
        assert.equal(await PlaceSample.countDocuments({}), 0);
        assert.equal(await LearnedPlace.countDocuments({}), 0);
    });
});

describe("the Places card API", () => {
    const { samples } = month(7);
    const train = samples.filter((s) => s.at < at(41, "00:00"));

    test("it needs a sign-in, shows what was learned without the Wi-Fi fingerprint, and validates", async () => {
        assert.equal((await request(app).get("/home/learned-places")).status, 401);
        await PlaceSample.insertMany(rowsOf(train, phone._id));
        const trained = await request(app).post("/home/learned-places/train").set(auth());
        assert.equal(trained.status, 200);
        const o = (await request(app).get("/home/learned-places").set(auth())).body;
        assert.equal(o.places.length, 4);
        assert.equal(o.enabled, true);
        assert.ok(o.samples > 500);
        assert.ok(!JSON.stringify(o).includes("fingerprint"));
        assert.ok(o.places[0].visits >= o.places[3].visits);
        const id = o.places.find((p) => !p.name).id;
        assert.equal((await request(app).put(`/home/learned-places/${id}`).set(auth()).send({ name: "" })).status, 400);
        assert.equal((await request(app).put("/home/learned-places/nope").set(auth()).send({ name: "Gym" })).status, 400);
        const named = await request(app).put(`/home/learned-places/${id}`).set(auth()).send({ name: "Gym" });
        assert.equal(named.body.places.find((p) => p.id === id).name, "Gym");
        assert.equal((await request(app).put("/home/learned-places-settings").set(auth()).send({})).status, 400);
        assert.equal((await request(app).put("/home/learned-places-settings").set(auth()).send({ enabled: false })).body.enabled, false);
        assert.equal((await request(app).delete(`/home/learned-places/${id}`).set(auth())).body.places.length, 3);
        assert.equal((await request(app).delete("/home/learned-places").set(auth())).body.places.length, 0);
    });

    test("learning again with nothing collected says so", async () => {
        assert.equal((await request(app).post("/home/learned-places/train").set(auth())).status, 409);
    });
});

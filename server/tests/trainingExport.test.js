process.env.ALLOW_SIGNUP = "true";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

const lanSnap = require("../utils/lanSnap");
const exporter = require("../utils/trainingExport");
const { hashId } = require("../utils/roomModel");
const PlaceSample = require("../models/placeSample");
const LanSnapshot = require("../models/lanSnapshot");
const HomeTrainLog = require("../models/homeTrainLog");
const HomeEvent = require("../models/homeEvent");
const LearnedPlace = require("../models/learnedPlace");
const HomeSettings = require("../models/homeSettings");
const User = require("../models/schema");

let mongo, app;
const ADMIN = "tanushchawla16@gmail.com";
const HOME = { lat: 28.6139, lon: 77.2090 };
const tokens = {}, ids = {};
const auth = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
const NDJSON = (text) => text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
// supertest gives a streamed body as a Buffer only for known types: ask for text
const getText = (req) => req.buffer(true).parse((res, cb) => { let d = ""; res.setEncoding("utf8"); res.on("data", (c) => { d += c; }); res.on("end", () => cb(null, d)); });

async function signUp(who, email) {
    await request(app).post("/register").send({ name: who, email, password: "master-pass", cpassword: "master-pass" });
    tokens[who] = (await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" })).body.token;
    ids[who] = (await User.findOne({ email }))._id;
}

/** Some of everything for one account. `tag` makes the account's rows recognisable. */
async function seed(owner, tag) {
    const phone = new mongoose.Types.ObjectId(), hub = new mongoose.Types.ObjectId(), t0 = Date.now() - 3 * 24 * 3600 * 1000;
    await PlaceSample.insertMany([0, 1, 2].map((i) => ({ owner, phone, at: new Date(t0 + i * 600000), lat: HOME.lat + i * 0.0005, lon: HOME.lon, acc: 20 + i, speed: 0, act: "still", same: false, conn: hashId(owner, "02:00:00:00:00:01"), wifi: [{ b: hashId(owner, "ap-" + tag), r: -50 }], expireAt: new Date(Date.now() + 1e10) })));
    await LanSnapshot.insertMany([0, 1].map((i) => ({ owner, hub, at: new Date(t0 + i * 3600000), up: [hashId(owner, "dev-" + tag)], n: 4, expireAt: new Date(Date.now() + 1e10) })));
    await HomeTrainLog.insertMany([
        { owner, phone, at: new Date(t0), kind: "fix", data: { lat: HOME.lat + 0.001, lon: HOME.lon, acc: 30, speed: 1.2, distM: 111, wifi: true, bssid: "aa:bb:cc:dd:ee:ff", ip: "192.168.1.9", name: "Secret Name " + tag, state: "away", etaSec: 600 }, expireAt: new Date(Date.now() + 1e10) },
        { owner, phone, at: new Date(t0 + 1000), kind: "arrived", data: { d: 80, wifiHome: true, person: "Person " + tag }, expireAt: new Date(Date.now() + 1e10) }
    ]);
    await HomeEvent.create({ owner, kind: "learned_arrived", text: `📍 Person ${tag} reached Office`, person: "Person " + tag, deviceName: "Phone " + tag, at: new Date(t0) });
    await LearnedPlace.create({ owner, places: [{ id: "a1b2c3d4e5", name: "Office", lat: HOME.lat + 0.04, lon: HOME.lon + 0.02, radiusM: 80, visits: 9, days: 5, avgMin: 400, hours: new Array(168).fill(0), fingerprint: [{ b: hashId(owner, "ap-" + tag), f: 1, r: -50, sd: 4 }], accMedian: 30 }, { id: "f6e5d4c3b2", name: "Rohit's flat", lat: HOME.lat + 0.01, lon: HOME.lon, radiusM: 60, visits: 4, days: 3, avgMin: 90, hours: [], fingerprint: [] }], accuracy: { places: [{ id: "a1b2c3d4e5", precision: 0.95, recall: 0.9, medianErrMin: 2 }] }, trainedAt: new Date() });
    await HomeSettings.create({ owner, homeSpot: { lat: HOME.lat, lon: HOME.lon, radius: 200 } });
}

before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    app = require("../app");
    await signUp("ana", "ana@example.com"); await signUp("bob", "bob@example.com"); await signUp("admin", ADMIN);
});
after(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
    for (const M of [PlaceSample, LanSnapshot, HomeTrainLog, HomeEvent, LearnedPlace, HomeSettings]) await M.deleteMany({});
    lanSnap._reset();
    await seed(ids.ana, "ANA"); await seed(ids.bob, "BOB");
});

describe("the history of what was on the Wi-Fi", () => {
    test("a snapshot is stored when the set changed, at most every 2 minutes, and anyway every 30; the ids are hashed", async () => {
        await LanSnapshot.deleteMany({});
        const owner = ids.ana, hub = new mongoose.Types.ObjectId(), t = Date.now();
        const book = (up) => Object.fromEntries(up.map((k) => [k, { up: true, lastSeen: t }]).concat([["quiet", { up: false, lastSeen: t - 3600000 }]]));
        assert.equal(await lanSnap.keep(owner, hub, book(["aa:01", "aa:02"]), t), true);
        assert.equal(await lanSnap.keep(owner, hub, book(["aa:01"]), t + 60000), false);                    // changed, but under 2 minutes
        assert.equal(await lanSnap.keep(owner, hub, book(["aa:01"]), t + 3 * 60000), true);                 // changed and past 2 minutes
        assert.equal(await lanSnap.keep(owner, hub, book(["aa:01"]), t + 10 * 60000), false);               // the same set
        assert.equal(await lanSnap.keep(owner, hub, book(["aa:01"]), t + 40 * 60000), true);                // the same set, but 30 minutes passed
        assert.equal(await lanSnap.keep(owner, hub, {}, t + 90 * 60000), false);                            // nothing known
        const rows = await LanSnapshot.find({ owner, hub }).sort({ at: 1 }).lean();
        assert.equal(rows.length, 3);
        assert.deepEqual(rows[0].up, [hashId(owner, "aa:01"), hashId(owner, "aa:02")].sort());
        assert.equal(rows[0].n, 3);                                                                          // all the devices the tablet knows, up or not
        assert.ok(!JSON.stringify(rows).includes("aa:0"));
        assert.ok(new Date(rows[0].expireAt).getTime() > t + 119 * 24 * 3600 * 1000);
    });

    test("a device that stopped answering is not 'up' however old its flag", async () => {
        await LanSnapshot.deleteMany({});
        const hub = new mongoose.Types.ObjectId(), t = Date.now();
        await lanSnap.keep(ids.ana, hub, { old: { up: true, lastSeen: t - 3600000 }, fresh: { up: true, lastSeen: t } }, t);
        assert.deepEqual((await LanSnapshot.findOne({ hub }).lean()).up, [hashId(ids.ana, "fresh")]);
    });
});

describe("the owner's own export", () => {
    test("it needs a sign-in; it has the account's rows only, as they are, with a meta line first", async () => {
        assert.equal((await request(app).get("/home/training/export")).status, 401);
        const res = await getText(request(app).get("/home/training/export").set(auth("ana")));
        assert.equal(res.status, 200);
        assert.match(res.headers["content-type"], /application\/x-ndjson/);
        assert.match(res.headers["content-disposition"], /attachment; filename="stashr-my-data-\d{4}-\d\d-\d\d\.ndjson"/);
        const rows = NDJSON(res.body);
        assert.equal(rows[0].t, "meta");
        assert.equal(rows[0].anonymised, false);
        const by = (t) => rows.filter((r) => r.t === t);
        assert.equal(by("sample").length, 3);
        assert.equal(by("lan").length, 2);
        assert.equal(by("train").length, 2);
        assert.equal(by("event").length, 1);
        assert.equal(by("place").length, 2);
        assert.ok(!res.body.includes("BOB") && !res.body.includes("Person BOB"));                            // never another account
        assert.ok(by("sample").every((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon) && Array.isArray(r.wifi)));       // raw: it is their own data
        assert.equal(by("place").find((p) => p.name === "Office").lat > 28, true);
        assert.equal(by("train").find((r) => r.kind === "fix").name, "Secret Name ANA");
    });

    test("types and the time range narrow it", async () => {
        const lan = NDJSON((await getText(request(app).get("/home/training/export?types=lan").set(auth("ana")))).body);
        assert.deepEqual([...new Set(lan.slice(1).map((r) => r.t))], ["lan"]);
        const none = NDJSON((await getText(request(app).get("/home/training/export?types=samples&since=" + (Date.now() + 1000)).set(auth("ana")))).body);
        assert.equal(none.length, 1);                                                                       // only the meta line
        const iso = NDJSON((await getText(request(app).get("/home/training/export?types=samples&since=" + new Date(Date.now() - 365 * 86400000).toISOString()).set(auth("ana")))).body);
        assert.equal(iso.length, 4);
        const junk = NDJSON((await getText(request(app).get("/home/training/export?types=nonsense").set(auth("ana")))).body);
        assert.ok(junk.length > 5);                                                                         // unknown types are ignored: everything
    });

    test("stats say what is kept and over what time", async () => {
        const s = (await request(app).get("/home/training/stats").set(auth("ana"))).body;
        assert.equal(s.samples.rows, 3);
        assert.equal(s.lan.rows, 2);
        assert.equal(s.train.rows, 2);
        assert.equal(s.places.rows, 2);
        assert.ok(s.samples.from < s.samples.to);
        assert.equal(s.sharing, false);
        assert.deepEqual(s.keptDays, { samples: 120, lan: 120, train: 365, events: 60 });
    });
});

describe("labels from the owner", () => {
    test("a ground-truth label is validated and saved with the training rows", async () => {
        const post = (b) => request(app).post("/home/training/labels").set(auth("ana")).send(b);
        const at = Date.now() - 3600000;
        assert.equal((await post({ kind: "teleport", at })).status, 400);
        assert.equal((await post({ kind: "arrive" })).status, 400);
        assert.equal((await post({ kind: "arrive", at: Date.now() + 5 * 3600000 })).status, 400);
        assert.equal((await post({ kind: "arrive", at: Date.now() - 400 * 86400000 })).status, 400);
        assert.equal((await post({ kind: "visit", at, until: at - 1000 })).status, 400);
        assert.equal((await post({ kind: "visit", at, until: at + 30 * 86400000 })).status, 400);
        assert.equal((await request(app).post("/home/training/labels").send({ kind: "arrive", at })).status, 401);
        const ok = await post({ kind: "arrive", at, name: "Office", note: "reached the gate at 9:56\u0000", lat: 28.66, lon: 77.23, placeId: "a1b2c3d4e5" });
        assert.equal(ok.status, 201);
        const rows = NDJSON((await getText(request(app).get("/home/training/export?types=train").set(auth("ana")))).body);
        const label = rows.find((r) => r.kind === "label");
        assert.equal(label.label, "arrive");
        assert.equal(label.at === undefined, false);
        assert.equal(label.name, "Office");
        assert.equal(label.note, "reached the gate at 9:56");
        assert.equal(label.lat, 28.66);
        assert.ok(!NDJSON((await getText(request(app).get("/home/training/export?types=train").set(auth("bob")))).body).some((r) => r.kind === "label"));
    });
});

describe("the pooled export for improving the model", () => {
    test("only an administrator can read it, and with nobody sharing it holds nothing but its description", async () => {
        assert.equal((await request(app).get("/api/server-manager/training-export")).status, 401);
        assert.equal((await request(app).get("/api/server-manager/training-export").set(auth("ana"))).status, 403);
        assert.equal((await request(app).get("/api/server-manager/training-stats").set(auth("bob"))).status, 403);
        const rows = NDJSON((await getText(request(app).get("/api/server-manager/training-export").set(auth("admin")))).body);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].t, "meta");
        assert.equal(rows[0].accounts, 0);
        assert.equal(rows[0].anonymised, true);
        assert.deepEqual((await request(app).get("/api/server-manager/training-stats").set(auth("admin"))).body.accountsSharing, 0);
    });

    test("an account that switches sharing on is included, de-identified; one that does not is never included", async () => {
        const off = await request(app).put("/home/training/share").set(auth("ana")).send({});
        assert.equal(off.status, 400);
        const on = await request(app).put("/home/training/share").set(auth("ana")).send({ enabled: true });
        assert.equal(on.body.sharing, true);
        const body = (await getText(request(app).get("/api/server-manager/training-export").set(auth("admin")))).body;
        const rows = NDJSON(body);
        assert.equal(rows[0].accounts, 1);
        const data = rows.slice(1);
        assert.ok(data.length >= 10);
        // nothing about the other account, and nothing that names or locates the account
        assert.ok(!body.includes("BOB"));
        for (const secret of ["ANA", "Secret Name", "Person", "Rohit", "Office", "reached", "Phone ", "aa:bb:cc", "192.168", String(ids.ana), String(ids.bob), "lat\"", "lon\""]) assert.ok(!body.includes(secret), "leaked: " + secret);
        const samples = data.filter((r) => r.t === "sample");
        assert.equal(samples.length, 3);
        assert.ok(samples.every((r) => r.account === exporter.anonId(ids.ana) && Number.isFinite(r.x) && Number.isFinite(r.y) && !("lat" in r) && !("lon" in r)));
        assert.ok(Math.abs(samples[0].x) < 5 && Math.abs(samples[0].y) < 5);                                // measured from the account's own home: the first sample is at home
        assert.ok(samples[2].y > 40 && samples[2].y < 130);                                                 // 0.001 degrees north is about 111 m
        const fix = data.find((r) => r.t === "train" && r.kind === "fix");
        assert.equal(fix.state, "away");
        assert.equal(fix.etaSec, 600);
        assert.equal(fix.wifi, true);
        assert.ok(Number.isFinite(fix.x) && Number.isFinite(fix.y) && !("bssid" in fix) && !("ip" in fix) && !("name" in fix));
        assert.deepEqual(data.find((r) => r.t === "event"), { t: "event", account: exporter.anonId(ids.ana), at: data.find((r) => r.t === "event").at, kind: "learned_arrived" });   // the kind and the time, no text
        const places = data.filter((r) => r.t === "place");
        assert.deepEqual(places.map((p) => p.kind).sort(), ["named", "office"]);                            // a name outside the generic set is reduced to "named"
        assert.ok(places.every((p) => Number.isFinite(p.x) && !("name" in p) && !("lat" in p)));
        assert.equal(rows.filter((r) => r.t === "lan").length, 2);
        // switching it off removes the account again
        await request(app).put("/home/training/share").set(auth("ana")).send({ enabled: false });
        assert.equal(NDJSON((await getText(request(app).get("/api/server-manager/training-export").set(auth("admin")))).body).length, 1);
    });

    test("the stats count only the accounts that share, and the types filter works", async () => {
        await request(app).put("/home/training/share").set(auth("bob")).send({ enabled: true });
        const stats = (await request(app).get("/api/server-manager/training-stats").set(auth("admin"))).body;
        assert.equal(stats.accountsSharing, 1);
        assert.equal(stats.rows.samples, 3);
        assert.ok(stats.from > 0);
        const lan = NDJSON((await getText(request(app).get("/api/server-manager/training-export?types=lan").set(auth("admin")))).body);
        assert.deepEqual([...new Set(lan.slice(1).map((r) => r.t))], ["lan"]);
        assert.ok(lan.slice(1).every((r) => r.account === exporter.anonId(ids.bob)));
    });

    test("the same account always gets the same anonymous id, and two accounts never do", () => {
        assert.equal(exporter.anonId(ids.ana), exporter.anonId(ids.ana));
        assert.notEqual(exporter.anonId(ids.ana), exporter.anonId(ids.bob));
        assert.match(exporter.anonId(ids.ana), /^[0-9a-f]{12}$/);
    });
});

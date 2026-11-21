const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
delete process.env.YOUTUBE_API_KEY;
process.env.HOME_ROUTING = "off";      // no calls to the public routing server from tests

const app = require("../app");
const User = require("../models/schema");
const HomeDevice = require("../models/homeDevice");
const HomeEvent = require("../models/homeEvent");
const HomeSettings = require("../models/homeSettings");
const HomeClaim = require("../models/homeClaim");
const home = require("../utils/home");
const automation = require("../utils/homeAutomation");

let mongo;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { for (const M of [User, HomeDevice, HomeEvent, HomeSettings, HomeClaim]) await M.deleteMany({}); });

const signUp = async (email = "ana@example.com") => {
    await request(app).post("/register").send({ name: "Ana", email, password: "master-pass", cpassword: "master-pass" });
    const res = await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" });
    return { Authorization: `Bearer ${res.body.token}` };
};
const pair = async (auth, kind = "hub", name = "Hall tablet") => {
    const code = (await request(app).post("/home/pair-codes").set(auth).send({ kind, name })).body.code;
    return (await request(app).post("/home/agent/pair").send({ code })).body;
};
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

const HomePlaceFix = require("../models/homePlaceFix");
const HomeTrainLog = require("../models/homeTrainLog");
const HomeAppCost = require("../models/homeAppCost");
const routeMod = require("../utils/homeRoute");
const model = require("../utils/etaModel");

describe("optimizations: pure rules", () => {
    test("parts of the day and the factor that belongs to them", () => {
        expect(model.bucket(8 * 60)).toBe("am"); expect(model.bucket(13 * 60)).toBe("mid"); expect(model.bucket(18 * 60)).toBe("pm"); expect(model.bucket(23 * 60)).toBe("night"); expect(model.bucket(3 * 60)).toBe("night");
        expect(model.factorFor(null, null, "am")).toBe(1.2);
        expect(model.factorFor({ n: 5, ratio: 1.4 }, null, "am")).toBe(1.4);
        expect(model.factorFor({ n: 5, ratio: 1.4 }, { am: { n: 2, ratio: 1.7 } }, "am")).toBe(1.7);
        expect(model.factorFor({ n: 5, ratio: 1.4 }, { am: { n: 1, ratio: 1.7 } }, "am")).toBe(1.4);   // one trip of that part of the day is not enough
    });
    test("a GPS glitch is told from a real fast drive", () => {
        expect(model.glitch(8000, 30, 200)).toBe(true);        // 8 km in 30 s with a 200 m fix
        expect(model.glitch(8000, 30, 10)).toBe(false);        // a good fix is believed
        expect(model.glitch(1500, 60, 200)).toBe(false);       // 90 km/h is a drive
        expect(model.glitch(8000, 3600, 200)).toBe(false);     // a long gap is just a gap
    });
    test("the usual leaving time is noticed after three leaves near the same minute", () => {
        expect(model.habitNear([480, 485, 470], 490)).toBe(true);
        expect(model.habitNear([480, 485], 490)).toBe(false);
        expect(model.habitNear([480, 485, 470], 700)).toBe(false);
        expect(model.habitNear([1435, 5, 1430], 2)).toBe(true);   // across midnight
        expect(model.nextCheckSec({ state: "home", habit: true })).toBe(180);
    });
    test("promised vs real: rows at 20, 10 and 5 minutes, and their summary", () => {
        let cps = model.checkpoints({}, 1190, 0);
        expect(Object.keys(cps)).toEqual(["1200"]);
        cps = model.checkpoints(cps, 590, 600_000); cps = model.checkpoints(cps, 295, 900_000);
        const rows = model.tripRows(cps, 1_200_000);
        expect(rows.map((r) => r.cp).sort((a, b) => a - b)).toEqual([5, 10, 20]);
        const r20 = rows.find((r) => r.cp === 20);
        expect(r20.actualMin).toBe(20); expect(r20.errMin).toBe(-0.2);
        const sum = model.summarize(rows);
        expect(sum.n).toBe(3); expect(sum.within20pct).toBe(100);
        expect(model.summarize([])).toEqual({ n: 0 });
    });
});

describe("optimizations: through the server", () => {
    beforeEach(async () => { for (const M of [User, HomeDevice, HomeEvent, HomeSettings, HomeClaim, HomePlaceFix, HomeTrainLog, HomeAppCost]) await M.deleteMany({}); routeMod.clear(); });
    const setup = async (name = "Papa") => {
        const auth = await signUp();
        const code = (await request(app).get("/home/location-code").set(auth)).body.code;
        const t = (await request(app).post("/home/agent/link").send({ code, name })).body.token;
        await request(app).put("/home/settings").set(auth).send({ homeSpot: { lat: 28.6139, lon: 77.209, radius: 200 } });
        const loc = (body) => request(app).post("/home/agent/location").set(bearer(t)).send({ acc: 20, battery: { pct: 80, charging: false }, ...body });
        return { auth, t, loc };
    };

    test("the answer carries the home place, so the phone can ask its OS to watch it", async () => {
        const { loc } = await setup();
        const r = await loc({ lat: 28.70, lon: 77.209, at: Date.now() });
        expect(r.body.home).toEqual({ set: true, lat: 28.6139, lon: 77.209, radius: 200 });
    });

    test("fixes kept on the phone arrive together as a trail, oldest first, and bad ones are dropped", async () => {
        const { loc } = await setup();
        const now = Date.now();
        await loc({ lat: 28.70, lon: 77.209, at: now, trail: [
            { lat: 28.69, lon: 77.209, at: now - 120_000, acc: 30 }, { lat: 28.695, lon: 77.209, at: now - 60_000, acc: 30 },
            { lat: 99, lon: 77, at: now - 90_000 }, { lat: 28.7, lon: 77.2, at: now + 60_000 }, { lat: 28.7, lon: 77.2, at: now - 3 * 24 * 3600_000 }
        ] });
        await new Promise((r) => setTimeout(r, 100));
        const rows = await HomePlaceFix.find({}).sort({ at: 1 }).lean();
        expect(rows.map((x) => x.lat)).toEqual([28.69, 28.695, 28.70]);
    });

    test("a GPS glitch does not make anyone 'come home'", async () => {
        const { auth, loc } = await setup();
        const t0 = Date.now() - 600_000;
        await loc({ lat: 28.70, lon: 77.209, at: t0, speed: 0 });
        await loc({ lat: 28.7005, lon: 77.209, at: t0 + 60_000, speed: 0 });
        const g = await loc({ lat: 28.6139, lon: 77.209, at: t0 + 90_000, acc: 400 });       // 9.6 km in 30 s, poor fix
        expect(g.body.state).toBe("away");
        const w = (await request(app).get("/home/where").set(auth)).body.people[0];
        expect(w.state).not.toBe("home");
    });

    test("a rough fix just inside the circle waits for a second one; a good fix does not", async () => {
        const { loc } = await setup();
        const t0 = Date.now() - 400_000;
        await loc({ lat: 28.70, lon: 77.209, at: t0 });
        await loc({ lat: 28.65, lon: 77.209, at: t0 + 120_000, speed: 10 });
        await loc({ lat: 28.62, lon: 77.209, at: t0 + 200_000, speed: 10 });
        const rough = await loc({ lat: 28.6139 + 170 / 111195, lon: 77.209, at: t0 + 260_000, acc: 120, speed: 3 });   // 170 m, rough
        const events1 = await HomeEvent.find({ kind: "arrived" }).lean();
        expect(events1.length).toBe(0);
        const again = await loc({ lat: 28.6139 + 120 / 111195, lon: 77.209, at: t0 + 300_000, acc: 120, speed: 2 });
        expect((await HomeEvent.find({ kind: "arrived" }).lean()).length).toBe(1);
        expect(again.body.state).toBe("home");
        expect(rough.status).toBe(200);
    });

    test("the family shares one routing answer for two minutes", async () => {
        let calls = 0;
        const realFetch = global.fetch; process.env.HOME_ROUTING = "on"; delete process.env.MAPBOX_TOKEN;
        global.fetch = async () => { calls++; return { ok: true, json: async () => ({ code: "Ok", routes: [{ duration: 900, distance: 14000 }] }) }; };
        try {
            const a = await routeMod.drivingRoute({ lat: 28.7001, lon: 77.2001 }, { lat: 28.6, lon: 77.2 });
            const b = await routeMod.drivingRoute({ lat: 28.70012, lon: 77.20012 }, { lat: 28.6, lon: 77.2 });   // ~2 m further
            const c = await routeMod.drivingRoute({ lat: 28.75, lon: 77.2 }, { lat: 28.6, lon: 77.2 });          // a different place
            expect(calls).toBe(2);
            expect(a.meters).toBe(14000); expect(b.meters).toBe(14000); expect(c.meters).toBe(14000);
        } finally { global.fetch = realFetch; process.env.HOME_ROUTING = "off"; }
    });

    test("every fix and decision is kept for training a model later, and can be downloaded", async () => {
        const { auth, loc } = await setup();
        const t0 = Date.now() - 300_000;
        await loc({ lat: 28.70, lon: 77.209, at: t0, speed: 0, activity: "still" });
        await loc({ lat: 28.6139, lon: 77.209, at: t0 + 60_000, speed: 1 });
        await loc({ same: true, battery: { pct: 79, charging: false } });
        await new Promise((r) => setTimeout(r, 200));
        const r = await request(app).get("/home/training-data").set(auth);
        expect(r.status).toBe(200);
        const rows = r.text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
        const fixes = rows.filter((x) => x.kind === "fix");
        expect(fixes.length).toBe(2);
        expect(fixes[0]).toMatchObject({ lat: 28.7, acc: 20, act: "still", state: "away", atHome: false });
        expect(fixes[1]).toMatchObject({ state: "home", atHome: true });
        expect(typeof fixes[0].distM).toBe("number"); expect("truthHome" in fixes[0]).toBe(true); expect("nextCheckSec" in fixes[0]).toBe(true);
        expect(rows.some((x) => x.kind === "same" && x.battery === 79)).toBe(true);
        expect(rows.some((x) => x.kind === "arrived" && x.d < 200)).toBe(true);     // away, then inside the circle with a good fix: the arrival and its evidence are kept
        const only = await request(app).get("/home/training-data?kind=same").set(auth);
        expect(only.text.split("\n").filter(Boolean).every((l) => JSON.parse(l).kind === "same")).toBe(true);
        expect((await request(app).get("/home/training-data")).status).toBe(401);
    });

    test("what the app cost each phone is kept per day and shown", async () => {
        const { auth, loc } = await setup();
        const day = new Date().toISOString().slice(0, 10);
        await loc({ lat: 28.70, lon: 77.209, at: Date.now(), cost: { day, activeSec: 1200, gpsFixes: 9, uploads: 40, sames: 60, wakeups: 12, estMah: 31.5, drain: 1.2, ver: "1.15.0", evil: 99 } });
        await loc({ same: true, cost: { day, activeSec: 1500, gpsFixes: 11, uploads: 41, sames: 61, wakeups: 13, estMah: 35, ver: "1.15.0" } });
        await loc({ lat: 28.70, lon: 77.209, at: Date.now(), cost: { day: "not-a-day", estMah: 5 } });
        await new Promise((r) => setTimeout(r, 200));
        const r = (await request(app).get("/home/app-cost").set(auth)).body;
        expect(r.people[0].days.length).toBe(1);
        expect(r.people[0].days[0]).toMatchObject({ day, activeSec: 1500, gpsFixes: 11, estMah: 35, ver: "1.15.0" });
        expect("evil" in r.people[0].days[0]).toBe(false);
        expect(r.batteryMah).toBe(4000);
    });

    test("a finished trip leaves rows, and the accuracy page reads them", async () => {
        const { auth, loc } = await setup();
        routeMod.use(async (from) => ({ seconds: Math.max(60, Math.round(distanceKm(from) * 90)), meters: Math.round(distanceKm(from) * 1300) }));
        const distanceKm = (p) => Math.hypot((p.lat - 28.6139) * 111.195, (p.lon - 77.209) * 97.7);
        try {
            const t0 = Date.now() - 3600_000;
            // a 6 km drive at about 36 km/h: 10 m/s, one fix a minute
            for (let i = 0; i <= 12; i++) await loc({ lat: 28.6139 + (6000 - i * 500) / 111195, lon: 77.209, at: t0 + i * 50_000, speed: 10 });
            await loc({ lat: 28.6139, lon: 77.209, at: t0 + 13 * 50_000, speed: 1 });
            const acc = (await request(app).get("/home/eta-accuracy").set(auth)).body;
            expect(acc.ok).toBe(true);
            expect(acc.people[0].name).toBe("Papa");
            expect(acc.all.n >= 1).toBe(true);
            expect(acc.people[0].tripsLearned).toBe(1);
        } finally { routeMod.use(null); }
    });
});

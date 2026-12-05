const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.HOME_ROUTING = "off";

const app = require("../app");
const User = require("../models/schema");
const Vehicle = require("../models/vehicle");
const vh = require("../utils/vehicles");
const vwa = require("../utils/vehiclesWhatsapp");
const BillSettings = require("../models/billSettings");

const TODAY = "2026-06-10";
const NOON = Date.parse(`${TODAY}T06:30:00Z`);

let mongo;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { app.set("vehiclesNow", () => NOON); for (const M of [User, Vehicle, Vehicle.Settings, BillSettings]) await M.deleteMany({}); });

const signUp = async (email = "ana@example.com") => {
    await request(app).post("/register").send({ name: "Ana", email, password: "master-pass", cpassword: "master-pass" });
    const res = await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" });
    return { Authorization: `Bearer ${res.body.token}` };
};

describe("vehicle helpers", () => {
    test("a paper's state follows its expiry date", () => {
        expect(vh.docState({ expiresOn: "2026-06-09" }, TODAY).state).toBe("expired");
        expect(vh.docState({ expiresOn: TODAY }, TODAY).state).toBe("today");
        expect(vh.docState({ expiresOn: "2026-07-10" }, TODAY).state).toBe("soon");
        expect(vh.docState({ expiresOn: "2026-07-11" }, TODAY).state).toBe("ok");
        expect(vh.docState({ expiresOn: "" }, TODAY).state).toBe("none");
    });
    test("reminder steps: 30, 15, 7, 3, 1, 0 days before, then once when expired", () => {
        const at = (d) => vh.stepOf({ expiresOn: d }, TODAY);
        expect([at("2026-08-01"), at("2026-07-10"), at("2026-06-20"), at("2026-06-17"), at("2026-06-12"), at("2026-06-11"), at(TODAY), at("2026-06-01")])
            .toEqual(["", "30", "15", "7", "3", "1", "0", "over"]);
    });
    test("bad input is refused", () => {
        expect(() => vh.cleanVehicle({})).toThrow();
        expect(() => vh.cleanDoc({ type: "nope" })).toThrow();
        expect(() => vh.cleanDoc({ type: "puc", issuedOn: "2026-06-10", expiresOn: "2026-06-01" })).toThrow();
    });
});

describe("vehicles API", () => {
    test("needs a sign-in", async () => { expect((await request(app).get("/vehicles")).status).toBe(401); });

    test("add a car and its papers; numbers are sealed; expiring papers need attention", async () => {
        const auth = await signUp();
        const car = await request(app).post("/vehicles").set(auth).send({ name: "Creta", kind: "car", fuel: "petrol", year: 2021, regNo: "hr26 ab 1234", makeModel: "Hyundai Creta SX" });
        expect(car.status).toBe(201);
        expect(car.body.regNo).toBe("HR26 AB 1234");
        const id = car.body.id;
        expect((await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "puc", issuedOn: "2025-12-15", expiresOn: "2026-06-15", number: "PUC-778" })).status).toBe(201);
        expect((await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "insurance", expiresOn: "2027-03-01", provider: "ICICI Lombard", number: "POL-1" })).status).toBe(201);
        await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "rc", expiresOn: "2026-06-01" });

        const stored = await Vehicle.findById(id).lean();
        expect(JSON.stringify(stored)).not.toContain("HR26");
        expect(JSON.stringify(stored)).not.toContain("POL-1");

        const list = await request(app).get("/vehicles").set(auth);
        expect(list.status).toBe(200);
        const v = list.body.vehicles[0];
        expect(v.docs.map((d) => [d.type, d.state])).toEqual([["rc", "expired"], ["puc", "soon"], ["insurance", "ok"]]);
        expect(v.state).toBe("expired");
        expect(v.attention).toBe(2);
        expect(list.body.attention.map((a) => a.type)).toEqual(["rc", "puc"]);
        expect(v.docs.find((d) => d.type === "insurance")).toMatchObject({ provider: "ICICI Lombard", number: "POL-1" });
    });

    test("edit a paper (renewal restarts its reminders) and delete", async () => {
        const auth = await signUp();
        const id = (await request(app).post("/vehicles").set(auth).send({ name: "Activa", kind: "scooter" })).body.id;
        const docId = (await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "puc", expiresOn: "2026-06-12" })).body.docs[0].id;
        await Vehicle.updateOne({ _id: id }, { $set: { "docs.0.notified": ["3"] } });
        const renewed = await request(app).patch(`/vehicles/${id}/docs/${docId}`).set(auth).send({ expiresOn: "2026-12-12", number: "NEW" });
        expect(renewed.status).toBe(200);
        expect(renewed.body.docs[0]).toMatchObject({ expiresOn: "2026-12-12", number: "NEW", state: "ok" });
        expect((await Vehicle.findById(id).lean()).docs[0].notified).toEqual([]);
        expect((await request(app).delete(`/vehicles/${id}/docs/${docId}`).set(auth)).body.docs).toEqual([]);
        expect((await request(app).delete(`/vehicles/${id}`).set(auth)).status).toBe(200);
        expect(await Vehicle.countDocuments({})).toBe(0);
    });

    test("another account cannot see or change my vehicle", async () => {
        const mineAuth = await signUp("ana@example.com");
        const other = await signUp("bo@example.com");
        const id = (await request(app).post("/vehicles").set(mineAuth).send({ name: "Creta" })).body.id;
        expect((await request(app).get("/vehicles").set(other)).body.vehicles).toEqual([]);
        expect((await request(app).patch(`/vehicles/${id}`).set(other).send({ name: "x" })).status).toBe(404);
        expect((await request(app).delete(`/vehicles/${id}`).set(other)).status).toBe(404);
    });
});

describe("daily Telegram note", () => {
    test("goes once per reminder step, never with the numbers, and is retried when sending fails", async () => {
        const auth = await signUp();
        const id = (await request(app).post("/vehicles").set(auth).send({ name: "Creta", regNo: "HR26AB1234" })).body.id;
        await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "puc", expiresOn: "2026-06-13", number: "PUC-778" });
        await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "insurance", expiresOn: "2027-01-01" });
        const sent = [];
        expect(await vh.dailyNote({ now: NOON, send: async () => false })).toBe(0);
        expect(await vh.dailyNote({ now: NOON, send: async (o, t) => { sent.push(t); return true; } })).toBe(1);
        expect(sent[0]).toContain("PUC (pollution) expires in 3 days");
        expect(sent[0]).not.toContain("PUC-778");
        expect(sent[0]).not.toContain("HR26");
        expect(sent[0]).not.toContain("Insurance");
        expect(await vh.dailyNote({ now: NOON, send: async () => true })).toBe(0);
        expect(await vh.dailyNote({ now: Date.parse(`${TODAY}T02:00:00Z`), send: async () => true })).toBe(0);   // before 9 am IST
    });
});

describe("WhatsApp group reminders", () => {
    test("use the bill reminders' group until one is saved for vehicles", async () => {
        const auth = await signUp();
        expect((await request(app).get("/vehicles/settings").set(auth)).body).toMatchObject({ group: "", fromBills: false });
        await request(app).put("/bills/settings").set(auth).send({ group: "We three", days: [3, 1, 0] });
        expect((await request(app).get("/vehicles/settings").set(auth)).body).toMatchObject({ group: "We three", days: [15, 7, 3, 1, 0], fromBills: true });
        const saved = await request(app).put("/vehicles/settings").set(auth).send({ group: "Car group", days: [7, 0] });
        expect(saved.body).toMatchObject({ group: "Car group", days: [7, 0], fromBills: false });
    });

    test("each step goes once to the group, without numbers; offline tablet means retried later; renewal restarts", async () => {
        const auth = await signUp();
        await request(app).put("/vehicles/settings").set(auth).send({ group: "We three" });
        const id = (await request(app).post("/vehicles").set(auth).send({ name: "Creta", regNo: "HR26AB1234" })).body.id;
        const docId = (await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "puc", expiresOn: "2026-06-13", number: "PUC-778" })).body.docs[0].id;
        await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "insurance", expiresOn: "2027-01-01" });
        const sent = [];
        const ok = async (o, group, text) => { sent.push([group, text]); return true; };
        expect(await vwa.groupTick({ now: NOON, send: async () => false })).toBe(0);
        expect(await vwa.groupTick({ now: NOON, send: ok })).toBe(1);
        expect(sent[0][0]).toBe("We three");
        expect(sent[0][1]).toContain("Creta - PUC (pollution) expires in 3 days");
        expect(sent[0][1]).not.toContain("HR26");
        expect(sent[0][1]).not.toContain("PUC-778");
        expect(await vwa.groupTick({ now: NOON, send: ok })).toBe(0);
        await request(app).patch(`/vehicles/${id}/docs/${docId}`).set(auth).send({ expiresOn: "2026-06-11" });
        expect(await vwa.groupTick({ now: NOON, send: ok })).toBe(1);
        expect(sent[1][1]).toContain("expires tomorrow");
    });

    test("no group, no message", async () => {
        const auth = await signUp();
        const id = (await request(app).post("/vehicles").set(auth).send({ name: "Activa" })).body.id;
        await request(app).post(`/vehicles/${id}/docs`).set(auth).send({ type: "puc", expiresOn: TODAY });
        expect(await vwa.groupTick({ now: NOON, send: async () => true })).toBe(0);
    });
});

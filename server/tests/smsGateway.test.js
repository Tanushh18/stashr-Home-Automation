const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const http = require("node:http");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.SMS_KEY = "phone-key";
process.env.SMS_RELAY_KEYS = "ggnhome=ggn-key,shine=shine-key";

const app = require("../app");
const sms = require("../utils/smsGateway");
const SmsPhone = require("../models/smsPhone");
const SmsMessage = require("../models/smsMessage");

const PHONE = { Authorization: "Bearer phone-key", "X-Device-Id": "phone-1", "X-Device-Name": "Test phone" };
const GGN = { Authorization: "Bearer ggn-key" };
const SHINE = { Authorization: "Bearer shine-key" };
const hello = { deviceId: "phone-1", name: "Test phone" };

/** A stand-in for the We Three server: the phone endpoints Stashr talks to on the phone's behalf. */
const w3 = { status: { enabled: true, paused: false, window: null, pending: 0 }, job: null, calls: [], server: null };
function startWeThree() {
    return new Promise((resolve) => {
        w3.server = http.createServer((req, res) => {
            let body = "";
            req.on("data", (c) => { body += c; });
            req.on("end", () => {
                w3.calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, device: req.headers["x-device-id"], body: body ? JSON.parse(body) : null });
                const send = (code, json) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(json === undefined ? "" : JSON.stringify(json)); };
                if (req.url === "/api/sms-gateway/status") return send(200, w3.status);
                if (req.url === "/api/sms-gateway/next") { const j = w3.job; w3.job = null; return j ? send(200, j) : send(204); }
                if (/^\/api\/sms-gateway\/[^/]+\/(result|delivery)$/.test(req.url)) return send(200, { ok: true });
                send(404, {});
            });
        }).listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${w3.server.address().port}`));
    });
}

let mongo, w3Url;
beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    w3Url = await startWeThree();
});
afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
    w3.server.closeAllConnections();
    await new Promise((r) => w3.server.close(r));
});
beforeEach(async () => {
    await SmsPhone.deleteMany({});
    await SmsMessage.deleteMany({});
    sms.resetLeadGate();
    process.env.WETHREE_SMS_URL = "off";   // most tests: no We Three
    Object.assign(w3, { status: { enabled: true, paused: false, window: null, pending: 0 }, job: null, calls: [] });
});

const send = (body, who = GGN) => request(app).post("/api/sms-relay/send").set(who).send(body);

describe("the websites' door", () => {
    test("refuses a missing or wrong key, and the phones' key is not a relay key", async () => {
        const body = { phoneNumber: "9876543210", message: "hi" };
        expect((await request(app).post("/api/sms-relay/send").send(body)).status).toBe(401);
        expect((await send(body, { Authorization: "Bearer nope" })).status).toBe(401);
        expect((await send(body, PHONE)).status).toBe(401);
    });

    test("queues a message and answers 202 with an id", async () => {
        const r = await send({ phoneNumber: "98765 43210", message: "Your code is 1234", ref: "otp-1" });
        expect(r.status).toBe(202);
        expect(r.body.status).toBe("queued");
        const row = await SmsMessage.findById(r.body.id).lean();
        expect(row).toMatchObject({ service: "ggnhome", phone: "+919876543210", status: "pending", mode: "sms", clientRef: "otp-1" });
    });

    test("validates the input", async () => {
        const bad = (b) => send(b).then((r) => r.status);
        expect(await bad({ phoneNumber: "123", message: "x" })).toBe(400);
        expect(await bad({ phoneNumber: "9876543210", message: "" })).toBe(400);
        expect(await bad({ phoneNumber: "9876543210", message: "a".repeat(601) })).toBe(400);
        expect(await bad({ phoneNumber: "9876543210", message: "x", mode: "fax" })).toBe(400);
        expect(await bad({ phoneNumber: "9876543210", message: "x", ttlSec: 5 })).toBe(400);
        expect(await bad({ phoneNumber: "9876543210", message: "x", ttlSec: 9999 })).toBe(400);
        expect(await bad({ phoneNumber: "9876543210", message: "x", ttlSec: 60 })).toBe(202);
    });

    test("a website reads the status of its own messages only", async () => {
        const r = await send({ phoneNumber: "9876543210", message: "hi" });
        const mine = await request(app).get(`/api/sms-relay/${r.body.id}`).set(GGN);
        expect(mine.status).toBe(200);
        expect(mine.body.status).toBe("pending");
        expect((await request(app).get(`/api/sms-relay/${r.body.id}`).set(SHINE)).status).toBe(404);
        expect((await request(app).get("/api/sms-relay/not-an-id").set(GGN)).status).toBe(404);
    });

    test("health counts reachable phones for that website and its waiting messages", async () => {
        await SmsPhone.create({ deviceId: "a", lastSeen: new Date(), role: "both" });
        await SmsPhone.create({ deviceId: "b", lastSeen: new Date(), role: "shine" });
        await SmsPhone.create({ deviceId: "c", lastSeen: new Date(Date.now() - 3600_000), role: "both" }); // asleep for an hour
        await send({ phoneNumber: "9876543210", message: "hi" });
        expect((await request(app).get("/api/sms-relay/health").set(GGN)).body).toEqual({ phones: 1, pending: 1 });
        expect((await request(app).get("/api/sms-relay/health").set(SHINE)).body).toEqual({ phones: 2, pending: 0 });
    });
});

describe("the phones' door", () => {
    test("needs the shared key and a device id", async () => {
        expect((await request(app).get("/api/sms-gateway/next")).status).toBe(401);
        expect((await request(app).get("/api/sms-gateway/next").set({ Authorization: "Bearer nope", "X-Device-Id": "x" })).status).toBe(401);
        expect((await request(app).get("/api/sms-gateway/next").set({ Authorization: "Bearer phone-key" })).status).toBe(400);
        expect((await request(app).get("/api/sms-gateway/next").set({ Authorization: "Bearer ggn-key", "X-Device-Id": "x" })).status).toBe(401); // a relay key is not a phone key
    });

    test("registers the phone on its first call and answers 204 when nothing waits", async () => {
        const r = await request(app).get("/api/sms-gateway/next").set(PHONE);
        expect(r.status).toBe(204);
        expect(r.headers["x-queue-pending"]).toBe("0");
        expect((await SmsPhone.findOne({ deviceId: "phone-1" })).name).toBe("Test phone");
    });

    test("hands a website message to the phone at any hour, and only once", async () => {
        const { body } = await send({ phoneNumber: "9876543210", message: "Your code is 4321" });
        const r = await request(app).get("/api/sms-gateway/next").set(PHONE);
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ id: body.id, phoneNumber: "+919876543210", message: "Your code is 4321", mode: "sms" });
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).status).toBe(204);
    });

    test("serves the oldest first and passes display mode on", async () => {
        const a = await send({ phoneNumber: "9876543210", message: "first", mode: "display" });
        const b = await send({ phoneNumber: "9876543211", message: "second" });
        const r1 = await request(app).get("/api/sms-gateway/next").set(PHONE);
        expect(r1.body.id).toBe(a.body.id);
        expect(r1.body.mode).toBe("display");
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).body.id).toBe(b.body.id);
    });

    test("keeps each phone to its role", async () => {
        await send({ phoneNumber: "9876543210", message: "ggn" });
        await SmsPhone.create({ deviceId: "shine-phone", role: "shine" });
        expect(await sms.claimNext({ deviceId: "shine-phone" })).toBeNull();
        await SmsPhone.create({ deviceId: "ggn-phone", role: "ggnhome" });
        expect((await sms.claimNext({ deviceId: "ggn-phone" })).message).toBe("ggn");
    });

    test("does not use a disabled or not-ready phone", async () => {
        await send({ phoneNumber: "9876543210", message: "x" });
        await SmsPhone.create({ deviceId: "phone-1", enabled: false });
        expect(await sms.claimNext(hello)).toBeNull();
        await SmsPhone.updateOne({ deviceId: "phone-1" }, { enabled: true });
        expect(await sms.claimNext({ ...hello, ready: false })).toBeNull();
    });

    test("drops a message nobody sent in time", async () => {
        const { body } = await send({ phoneNumber: "9876543210", message: "late" });
        await SmsMessage.updateOne({ _id: body.id }, { expiresAt: new Date(Date.now() - 1000) });
        expect(await sms.claimNext(hello)).toBeNull();
        const row = await SmsMessage.findById(body.id).lean();
        expect(row.status).toBe("expired");
        expect(row.message).toBe("");
    });

    test("marks it sent, erases the text and does not count twice", async () => {
        const { body } = await send({ phoneNumber: "9876543210", message: "Your code is 999" });
        await sms.claimNext(hello);
        const post = () => request(app).post(`/api/sms-gateway/${body.id}/result`).set(PHONE).send({ status: "sent" });
        expect((await post()).status).toBe(200);
        expect((await post()).status).toBe(200);
        const row = await SmsMessage.findById(body.id).lean();
        expect(row).toMatchObject({ status: "sent", message: "" });
        expect((await SmsPhone.findOne({ deviceId: "phone-1" })).sentTotal).toBe(1);
        const d = await request(app).post(`/api/sms-gateway/${body.id}/delivery`).set(PHONE).send({ status: "delivered" });
        expect(d.status).toBe(200);
        expect((await request(app).get(`/api/sms-relay/${body.id}`).set(GGN)).body.delivery).toBe("delivered");
    });

    test("rejects a bad result or delivery status", async () => {
        const { body } = await send({ phoneNumber: "9876543210", message: "x" });
        expect((await request(app).post(`/api/sms-gateway/${body.id}/result`).set(PHONE).send({ status: "maybe" })).status).toBe(400);
        expect((await request(app).post(`/api/sms-gateway/${body.id}/delivery`).set(PHONE).send({ status: "maybe" })).status).toBe(400);
        expect((await request(app).post(`/api/sms-gateway/${new mongoose.Types.ObjectId()}/result`).set(PHONE).send({ status: "sent" })).status).toBe(404);
    });

    test("puts a failed message back for another try and gives up after 3", async () => {
        const { body } = await send({ phoneNumber: "9876543210", message: "retry me" });
        for (let i = 0; i < 3; i++) {
            const m = await sms.claimNext(hello);
            expect(m.id).toBe(body.id);
            await sms.reportResult(body.id, "phone-1", "failed", "no signal");
        }
        expect(await sms.claimNext(hello)).toBeNull();
        expect(await SmsMessage.findById(body.id).lean()).toMatchObject({ status: "failed", message: "", attempts: 3 });
    });

    test("re-offers a message whose phone went silent", async () => {
        const { body } = await send({ phoneNumber: "9876543210", message: "stuck" });
        await sms.claimNext(hello);
        expect(await sms.claimNext({ deviceId: "phone-2" })).toBeNull();   // still being sent
        await SmsMessage.updateOne({ _id: body.id }, { claimedAt: new Date(Date.now() - 60_000) });
        expect((await sms.claimNext({ deviceId: "phone-2" })).id).toBe(body.id);
    });

    test("a phone can wait for a message: the answer comes as soon as one arrives", async () => {
        setTimeout(() => { sms.queueRelay("ggnhome", { phoneNumber: "9876543210", message: "hello" }); }, 300);
        const t0 = Date.now();
        const r = await request(app).get("/api/sms-gateway/next?wait=10").set(PHONE);
        expect(r.status).toBe(200);
        expect(r.body.message).toBe("hello");
        expect(Date.now() - t0 < 8000).toBe(true);
    });

    test("answers 204 when the wait runs out", async () => {
        const r = await request(app).get("/api/sms-gateway/next?wait=1").set(PHONE);
        expect(r.status).toBe(204);
    });
});

describe("status: tells the phone whether to stay awake", () => {
    test("no work when nothing waits", async () => {
        const r = await request(app).get("/api/sms-gateway/status").set(PHONE);
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ work: false, relayPending: 0, wakeInSec: null });
    });

    test("work when a website message waits", async () => {
        await send({ phoneNumber: "9876543210", message: "x" });
        const r = await request(app).get("/api/sms-gateway/status").set(PHONE);
        expect(r.body).toMatchObject({ work: true, relayPending: 1 });
    });

    test("no work for a disabled phone", async () => {
        await send({ phoneNumber: "9876543210", message: "x" });
        await SmsPhone.create({ deviceId: "phone-1", enabled: false });
        expect((await request(app).get("/api/sms-gateway/status").set(PHONE)).body.work).toBe(false);
    });
});

describe("the We Three lead campaign, through Stashr", () => {
    beforeEach(() => { process.env.WETHREE_SMS_URL = w3Url + "/api"; });   // an address ending in /api is cut back to the server

    test("does nothing for We Three while no sending window is open", async () => {
        w3.status = { enabled: true, paused: false, window: null, pending: 40 };
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).status).toBe(204);
        expect(w3.calls.filter((c) => c.url.endsWith("/next")).length).toBe(0);
        expect((await request(app).get("/api/sms-gateway/status").set(PHONE)).body.work).toBe(false);
    });

    test("hands a lead to the phone inside a window, with the phone's own key and device id", async () => {
        w3.status = { enabled: true, paused: false, window: "lunch", pending: 40 };
        w3.job = { id: "abc123", phoneNumber: "+919810000001", message: "Hi Ravi" };
        const r = await request(app).get("/api/sms-gateway/next").set(PHONE);
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ id: "w3:abc123", phoneNumber: "+919810000001", message: "Hi Ravi", mode: "sms" });
        const call = w3.calls.find((c) => c.url === "/api/sms-gateway/next");
        expect(call.auth).toBe("Bearer phone-key");
        expect(call.device).toBe("phone-1");
        expect((await request(app).get("/api/sms-gateway/status").set(PHONE)).body).toMatchObject({ work: true, window: "lunch", pending: 40 });
    });

    test("website messages go before leads", async () => {
        w3.status = { enabled: true, paused: false, window: "night", pending: 5 };
        w3.job = { id: "L1", phoneNumber: "+919810000001", message: "lead" };
        const { body } = await send({ phoneNumber: "9876543210", message: "otp" });
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).body.id).toBe(body.id);
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).body.id).toBe("w3:L1");
    });

    test("does not ask We Three when it is paused or the phone is switched off there", async () => {
        w3.status = { enabled: true, paused: true, window: "lunch", pending: 5 };
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).status).toBe(204);
        sms.resetLeadGate();
        w3.status = { enabled: false, paused: false, window: "lunch", pending: 5 };
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).status).toBe(204);
    });

    test("passes the phone's result and delivery report back to We Three", async () => {
        const r = await request(app).post("/api/sms-gateway/w3:abc123/result").set(PHONE).send({ status: "failed", error: "no signal" });
        expect(r.status).toBe(200);
        const d = await request(app).post("/api/sms-gateway/w3:abc123/delivery").set(PHONE).send({ status: "delivered" });
        expect(d.status).toBe(200);
        const result = w3.calls.filter((c) => c.url === "/api/sms-gateway/abc123/result").pop();
        expect(result.body).toEqual({ status: "failed", error: "no signal" });
        expect(w3.calls.some((c) => c.url === "/api/sms-gateway/abc123/delivery" && c.body.status === "delivered")).toBe(true);
    });

    test("website messages still work when We Three cannot be reached", async () => {
        process.env.WETHREE_SMS_URL = "http://127.0.0.1:1";
        const { body } = await send({ phoneNumber: "9876543210", message: "otp" });
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).body.id).toBe(body.id);
        expect((await request(app).get("/api/sms-gateway/next").set(PHONE)).status).toBe(204);
    });
});

// Last on purpose: the per-minute counter lives in the server's memory, so flooding a website would affect later tests.
describe("flood protection", () => {
    test("slows a website that floods it", async () => {
        let last = 0;
        for (let i = 0; i < 125; i++) last = (await request(app).get("/api/sms-relay/health").set(SHINE)).status;
        expect(last).toBe(429);
    });
});

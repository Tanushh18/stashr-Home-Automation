const { describe, test, before: beforeAll, after: afterAll } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.HOME_ROUTING = "off";
delete process.env.GROQ_API_KEY;
delete process.env.OLLAMA_URL;           // no brain: talk still streams the rules' answers and says the model is away

const app = require("../app");

let mongo;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

const signUp = async (email = "jarvis@example.com") => {
    await request(app).post("/register").send({ name: "Tanush", email, password: "master-pass", cpassword: "master-pass" });
    const res = await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" });
    return { Authorization: `Bearer ${res.body.token}` };
};
const lines = (text) => String(text).trim().split("\n").map((l) => JSON.parse(l));

describe("jarvis talk: the streamed turn and the memory routes", () => {
    test("a talk turn comes back as JSON lines ending in 'done'; a model question says the brain is away", async () => {
        const auth = await signUp();
        const r = await request(app).post("/home/jarvis/talk").set(auth).send({ text: "status" }).buffer(true).parse((res, cb) => { let d = ""; res.on("data", (c) => { d += c; }); res.on("end", () => cb(null, d)); });
        expect(r.status).toBe(200);
        expect(r.headers["content-type"]).toContain("application/x-ndjson");
        const out = lines(r.body);
        expect(out[out.length - 1].t).toBe("done");
        expect(out[out.length - 1].reply).toBe("No devices added yet.");
        const q = await request(app).post("/home/jarvis/talk").set(auth).send({ text: "who won the 2011 cricket world cup?" }).buffer(true).parse((res, cb) => { let d = ""; res.on("data", (c) => { d += c; }); res.on("end", () => cb(null, d)); });
        const done = lines(q.body).pop();
        expect(done.modelDown).toBe(true);
    });

    test("remember / recall through the memory routes; a new conversation", async () => {
        const auth = await signUp("mem@example.com");
        const mem = require("../utils/jarvisMemory");
        const User = require("../models/schema");
        const me = await User.findOne({ email: "mem@example.com" });
        await mem.remember(me._id, "Office is in Gurgaon");
        expect((await mem.remember(me._id, "my bank PIN is 1234")).error).toContain("don't keep passwords");
        await mem.addTurns(me._id, [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }]);
        expect((await request(app).get("/home/jarvis/memory").set(auth)).body).toEqual({ facts: ["Office is in Gurgaon"], suggested: [], turns: 2 });
        await request(app).post("/home/jarvis/new").set(auth).send({});
        expect((await request(app).get("/home/jarvis/memory").set(auth)).body.turns).toBe(0);
        expect((await request(app).post("/home/jarvis/memory/forget").set(auth).send({ what: "office" })).body.forgotten).toBe(1);
        const old = Date.now() - mem.FRESH_MS - 1000;
        await mem.addTurns(me._id, [{ role: "user", content: "old" }], old);
        expect((await mem.load(me._id)).turns).toEqual([]);                    // a talk older than 30 min starts fresh
    });
});

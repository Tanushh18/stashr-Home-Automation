process.env.ALLOW_SIGNUP = "true";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "5000";
process.env.REGISTRY_ADMINS = "ana@example.com";
const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

const pool = require("../utils/groqPool");
const labeler = require("../utils/dealml/labeler");
const ai = require("../utils/aiAssistant");
const jarvisLLM = require("../utils/jarvisLLM");
const app = require("../app");

const ENV = { GROQ_API_KEY: "gsk_aaaa1111", GROQ_API_KEY_2: "gsk_bbbb2222", GROQ_API_KEY_3: "gsk_cccc3333", GROQ_API_KEY_4: "gsk_dddd4444" };
const ids = (list) => list.map(pool.keyId);
let mongo, token;
const saved = {};
beforeAll(async () =>
{
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await request(app).post("/register").send({ name: "Ana", email: "ana@example.com", password: "master-pass", cpassword: "master-pass" });
    token = (await request(app).post("/login").send({ email: "ana@example.com", password: "master-pass", client: "mobile" })).body.token;
    for (const k of Object.keys(process.env)) if (/^GROQ_API_KEY/i.test(k)) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterAll(async () => { Object.assign(process.env, saved); await mongoose.disconnect(); await mongo.stop(); });
beforeEach(() => { pool.reset(); for (const k of Object.keys(process.env)) if (/^GROQ_API_KEY/i.test(k)) delete process.env[k]; });

describe("keys from the environment", () =>
{
    test("every key is found, however many: GROQ_API_KEY, _2 … _<n> (numeric order), and the GROQ_API_KEYS list; duplicates once", () =>
    {
        const env = { GROQ_API_KEY: "k-1111", GROQ_API_KEY_2: "k-2222", GROQ_API_KEY_10: "k-1010", GROQ_API_KEY_7: "k-7777", GROQ_API_KEYS: "k-3333, k-1111 ,k-4444", UNRELATED: "x", GROQ_MODEL: "y" };
        expect(pool.envKeys(env)).toEqual(["k-1111", "k-2222", "k-7777", "k-1010", "k-3333", "k-4444"]);
        expect(pool.envKeys({})).toEqual([]);
        expect(pool.envKeys({ GROQ_API_KEY: "  " })).toEqual([]);
    });

    test("a key added to the environment is used at once, as a shared key", () =>
    {
        pool.setConfig({ assign: { "…2222": "dealradar" } });
        const before = pool.keysFor("jarvis", ENV);
        expect(ids(before)).toEqual(["…1111", "…3333", "…4444"]);
        const more = { ...ENV, GROQ_API_KEY_9: "gsk_zzzz9999" };
        expect(ids(pool.keysFor("jarvis", more))).toEqual(["…1111", "…3333", "…4444", "…9999"]);
        expect(pool.snapshot(more).envKeyCount).toBe(5);
        expect(pool.snapshot(more).keys.find((k) => k.id === "…9999").assign).toBe("shared");
    });
});

describe("who may use which key", () =>
{
    test("shared keys serve everyone; a key given to Deal Radar, to the Stashr tasks or to one service serves only them", () =>
    {
        pool.setConfig({ assign: { "…1111": "dealradar", "…2222": "stashr", "…3333": "linkedin" } });
        expect(ids(pool.keysFor("dealradar", ENV))).toEqual(["…1111", "…4444"]);
        expect(ids(pool.keysFor("linkedin", ENV))).toEqual(["…2222", "…3333", "…4444"]);
        expect(ids(pool.keysFor("jarvis", ENV))).toEqual(["…2222", "…4444"]);
        expect(ids(pool.keysFor("assistant", ENV))).toEqual(["…2222", "…4444"]);
        expect(ids(pool.keysFor("diagnosis", ENV))).toEqual(["…2222", "…4444"]);
    });

    test("with every key assigned, a service without keys gets none (it falls back to what it did before)", () =>
    {
        pool.setConfig({ assign: { "…1111": "dealradar", "…2222": "dealradar", "…3333": "stashr", "…4444": "stashr" } });
        expect(ids(pool.keysFor("dealradar", ENV))).toEqual(["…1111", "…2222"]);
        expect(ids(pool.keysFor("jarvis", ENV))).toEqual(["…3333", "…4444"]);
        pool.setConfig({ assign: Object.fromEntries(["…1111", "…2222", "…3333", "…4444"].map((k) => [k, "dealradar"])) });
        expect(pool.keysFor("jarvis", ENV)).toEqual([]);
        expect(pool.snapshot(ENV).services.find((s) => s.id === "jarvis").status).toBe("no keys");
    });
});

describe("limits per service", () =>
{
    test("a switched-off service, or one over its daily requests or tokens, gets no key", async () =>
    {
        await pool.update({ limits: { linkedin: { enabled: false } } }, ENV);
        expect(pool.keysFor("linkedin", ENV)).toEqual([]);
        expect(pool.blockedReason("linkedin")).toBe("off");
        expect(pool.keysFor("jarvis", ENV).length).toBe(4);              // the others are not affected

        await pool.update({ limits: { jarvis: { requestsPerDay: 3, tokensPerDay: 0 } } }, ENV);
        pool.record("jarvis", { requests: 1, tokens: 500 }); pool.record("jarvis", { requests: 2, tokens: 10 });
        expect(pool.blockedReason("jarvis")).toBe("requests limit reached");
        expect(pool.keysFor("jarvis", ENV)).toEqual([]);

        await pool.update({ limits: { assistant: { requestsPerDay: 0, tokensPerDay: 1000 } } }, ENV);
        pool.record("assistant", { requests: 1, tokens: 999 });
        expect(pool.blockedReason("assistant")).toBe("");
        pool.record("assistant", { requests: 1, tokens: 5 });
        expect(pool.blockedReason("assistant")).toBe("tokens limit reached");
    });

    test("0 means no cap, and a change is validated", async () =>
    {
        pool.record("diagnosis", { requests: 5000, tokens: 9_000_000 });
        expect(pool.blockedReason("diagnosis")).toBe("");
        let err = null;
        await pool.update({ assign: { "…0000": "dealradar" } }, ENV).catch((e) => { err = e; });
        expect(err.status).toBe(400);
        err = null;
        await pool.update({ assign: { "…1111": "nobody" } }, ENV).catch((e) => { err = e; });
        expect(err.status).toBe(400);
        err = null;
        await pool.update({ limits: { ghost: { enabled: false } } }, ENV).catch((e) => { err = e; });
        expect(err.status).toBe(400);
    });

    test("the allocation and limits survive a restart (read back from the database)", async () =>
    {
        await pool.update({ assign: { "…1111": "dealradar", "…2222": "stashr" }, limits: { jarvis: { requestsPerDay: 50, tokensPerDay: 20000 } } }, ENV);
        pool.record("jarvis", { requests: 4, tokens: 300 });
        await pool.flush();
        pool.reset();                                                   // a fresh process: nothing is known yet, every key is shared
        expect(ids(pool.keysFor("dealradar", ENV)).length).toBe(4);
        await pool.load();
        const snap = pool.snapshot(ENV);
        expect(snap.keys.find((k) => k.id === "…1111").assign).toBe("dealradar");
        expect(snap.keys.find((k) => k.id === "…2222").assign).toBe("stashr");
        expect(snap.services.find((s) => s.id === "jarvis").limits.requestsPerDay).toBe(50);
        expect(snap.services.find((s) => s.id === "jarvis").today.requests).toBe(4);
        expect(ids(pool.keysFor("dealradar", ENV))).toEqual(["…1111", "…3333", "…4444"]);
        expect(ids(pool.keysFor("jarvis", ENV))).toEqual(["…2222", "…3333", "…4444"]);
    });
});

describe("every Groq user takes its keys from the pool", () =>
{
    const set = (env) => { Object.assign(process.env, env); };

    test("Deal Radar's labeller uses only its keys, counts its calls, and stops at its limit", async () =>
    {
        set(ENV);
        pool.setConfig({ assign: { "…1111": "stashr", "…2222": "stashr", "…3333": "stashr" } });
        expect(ids(labeler.keys())).toEqual(["…4444"]);
        expect(labeler.allKeys().length).toBe(4);                       // the Groq page still lists all four
        const used = [];
        const fetchImpl = async (url, init) => { used.push(init.headers.Authorization.slice(-4)); return { status: 200, ok: true, headers: { get: () => undefined }, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items: [{ i: 0, is_deal: false }] }) } }], usage: { prompt_tokens: 700, completion_tokens: 100, total_tokens: 800 } }) }; };
        await labeler.labelBatch([{ id: "a", text: "Upto 70% off\nhttps://x.co/y" }], { fetchImpl, env: ENV });
        expect(used).toEqual(["4444"]);
        expect(pool.snapshot(ENV).services.find((s) => s.id === "dealradar").today.requests).toBe(1);
        expect(pool.snapshot(ENV).services.find((s) => s.id === "dealradar").today.tokens).toBe(800);
        await pool.update({ limits: { dealradar: { requestsPerDay: 1 } } }, ENV);
        const r = await labeler.labelBatch([{ id: "b", text: "Upto 70% off\nhttps://x.co/y" }], { fetchImpl, env: ENV });
        expect(r.errors).toContain("groq_blocked");
        expect(used.length).toBe(1);                                    // no second call
        expect(pool.snapshot(ENV).services.find((s) => s.id === "dealradar").today.blocked >= 1).toBe(true);
    });

    test("Jarvis and the Assistant use only their keys (including keys beyond the fifth)", () =>
    {
        set({ ...ENV, GROQ_API_KEY_8: "gsk_eeee8888" });
        pool.setConfig({ assign: { "…1111": "dealradar", "…8888": "jarvis" } });
        expect(ids(jarvisLLM.groqKeys())).toEqual(["…2222", "…3333", "…4444", "…8888"]);
        expect(ai.available("assistant").find((p) => p.id === "groq").keys).toBe(3);      // not Deal Radar's …1111, not Jarvis's …8888
        expect(ai.available("jarvis").find((p) => p.id === "groq").keys).toBe(4);
    });

    test("LinkedIn answers go out with a LinkedIn key and are counted for LinkedIn; the Assistant for the Assistant", async () =>
    {
        set(ENV);
        pool.setConfig({ assign: { "…1111": "linkedin", "…2222": "assistant" } });
        const calls = [];
        const fetchImpl = async (url, init) => { calls.push(init.headers.Authorization.slice(-4)); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "{\"answer\":\"x\"}" } }], usage: { total_tokens: 55 } }) }; };
        await ai.complete("sys", "prompt", { fetchImpl, only: "groq" });
        expect(["1111", "3333", "4444"].includes(calls[0])).toBe(true);
        await ai.ask("hello there", { fetchImpl, want: "groq" });
        expect(["2222", "3333", "4444"].includes(calls[1])).toBe(true);
        const snap = pool.snapshot(ENV);
        expect(snap.services.find((s) => s.id === "linkedin").today.requests).toBe(1);
        expect(snap.services.find((s) => s.id === "linkedin").today.tokens).toBe(55);
        expect(snap.services.find((s) => s.id === "assistant").today.requests).toBe(1);
    });
});

describe("the Groq pool API", () =>
{
    test("admin only; shows the keys counted from the environment and the services", async () =>
    {
        Object.assign(process.env, ENV);
        expect((await request(app).get("/groq-pool")).status).toBe(401);
        const res = await request(app).get("/groq-pool").set({ Authorization: `Bearer ${token}` });
        expect(res.status).toBe(200);
        expect(res.body.envKeyCount).toBe(4);
        expect(res.body.keys.map((k) => k.id)).toEqual(["…1111", "…2222", "…3333", "…4444"]);
        expect(res.body.services.map((s) => s.id)).toEqual(["dealradar", "linkedin", "jobs", "jarvis", "assistant", "chat", "diagnosis"]);
        expect(res.body.options.some((o) => o.value === "stashr")).toBe(true);
        expect(res.body.history.jarvis.length).toBe(7);
    });

    test("the admin saves who uses which key and the limits; another user cannot, and bad input is refused", async () =>
    {
        Object.assign(process.env, ENV);
        const h = { Authorization: `Bearer ${token}` };
        const ok = await request(app).put("/groq-pool").set(h).send({ assign: { "…1111": "dealradar", "…2222": "dealradar", "…3333": "stashr", "…4444": "stashr" }, limits: { linkedin: { requestsPerDay: 200 }, jarvis: { enabled: false } } });
        expect(ok.status).toBe(200);
        expect(ok.body.services.find((s) => s.id === "dealradar").keys).toEqual(["…1111", "…2222"]);
        expect(ok.body.services.find((s) => s.id === "linkedin").keys).toEqual(["…3333", "…4444"]);
        expect(ok.body.services.find((s) => s.id === "linkedin").limits.requestsPerDay).toBe(200);
        expect(ok.body.services.find((s) => s.id === "jarvis").status).toBe("off");
        expect((await request(app).put("/groq-pool").set(h).send({ assign: { "…1111": "everyone" } })).status).toBe(400);
        expect((await request(app).put("/groq-pool").set(h).send({ assign: { "…9999": "dealradar" } })).status).toBe(400);
        await request(app).post("/register").send({ name: "Bob", email: "bob@example.com", password: "master-pass", cpassword: "master-pass" });
        const bob = (await request(app).post("/login").send({ email: "bob@example.com", password: "master-pass", client: "mobile" })).body.token;
        expect((await request(app).put("/groq-pool").set({ Authorization: `Bearer ${bob}` }).send({ assign: { "…1111": "stashr" } })).status).toBe(403);
        expect((await request(app).get("/groq-pool").set({ Authorization: `Bearer ${bob}` })).status).toBe(403);
    });
});

test("the friend's share of the keys follows the percent set on the page (default 30)", async () => {
    const assert = require("node:assert/strict");
    const env = {}; for (let i = 1; i <= 10; i++) env[`GROQ_API_KEY_${i}`] = `gsk_test_key_number_${i}_abcd${i}`;
    assert.equal(pool.snapshot(env).friendPercent, 30);
    await pool.update({ friendPercent: 50 }, env);
    assert.equal(pool.snapshot(env).friendPercent, 50);
    const mine = pool.keysFor("linkedin", env).length;
    await assert.rejects(() => pool.update({ friendPercent: 99 }, env), /between 5 and 90/);
    await pool.update({ friendPercent: 30 }, env);
    assert.ok(pool.keysFor("linkedin", env).length > mine);
});

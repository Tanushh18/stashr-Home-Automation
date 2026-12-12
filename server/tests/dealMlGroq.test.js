process.env.REGISTRY_ADMINS = "ana@example.com";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "5000";
process.env.ALLOW_SIGNUP = "true";
const { describe, test, before: beforeAll, after: afterAll } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

const labeler = require("../utils/dealml/labeler");
const groqStore = require("../utils/dealml/groqStore");
const app = require("../app");

const headers = (o) => ({ get: (k) => o[k.toLowerCase()] });
const GOOD = { "x-ratelimit-limit-requests": "1000", "x-ratelimit-remaining-requests": "970", "x-ratelimit-limit-tokens": "8000", "x-ratelimit-remaining-tokens": "6500", "x-ratelimit-reset-requests": "2m59.5s", "x-ratelimit-reset-tokens": "11.2s" };
const reply = (items, h = GOOD) => ({ status: 200, ok: true, headers: headers(h), json: async () => ({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 700, completion_tokens: 90 } }) });

let mongo, token;
beforeAll(async () =>
{
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    groqStore.install();
    await request(app).post("/register").send({ name: "Ana", email: "ana@example.com", password: "master-pass", cpassword: "master-pass" });
    token = (await request(app).post("/login").send({ email: "ana@example.com", password: "master-pass", client: "mobile" })).body.token;
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
const flush = () => new Promise((r) => setTimeout(r, 150));
// The usage is saved in the background: wait until it is there (up to 3 s) instead of a fixed pause, which a busy machine can outrun.
const settle = async (ready) => { for (let i = 0; i < 60; i++) { if (await ready()) return; await new Promise((r) => setTimeout(r, 50)); } };

describe("what Groq reports", () =>
{
    test("durations: Groq writes them as 2m59.56s, 7.66s, 1h2m3s, 120ms", () =>
    {
        expect(labeler.parseDuration("2m59.56s")).toBe(179.56);
        expect(labeler.parseDuration("7.66s")).toBe(7.66);
        expect(labeler.parseDuration("1h2m3s")).toBe(3723);
        expect(labeler.parseDuration("120ms")).toBe(0.12);
        expect(labeler.parseDuration("")).toBeNull();
    });

    test("rate-limit headers become numbers; no headers give nothing (never a guess)", () =>
    {
        const h = labeler.parseHeaders(headers(GOOD));
        expect(h).toMatchObject({ limitRequests: 1000, remainingRequests: 970, limitTokens: 8000, remainingTokens: 6500, resetRequestsSec: 179.5, resetTokensSec: 11.2 });
        expect(labeler.parseHeaders(headers({}))).toBeNull();
    });

    test("a 429 text gives the exact limit, used and requested, which limit it was, and the organisation", () =>
    {
        const e = labeler.parseLimitError("Rate limit reached for model `openai/gpt-oss-120b` in organization `org_01abc` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 199800, Requested 1900. Please try again in 7m55.2s.");
        expect(e).toEqual({ kind: "TPD", limit: 200000, used: 199800, requested: 1900, retrySec: 475.2, org: "org_01abc" });
        expect(labeler.parseLimitError("something else")).toBeNull();
    });
});

describe("the Groq limits page", () =>
{
    const env = { GROQ_API_KEY: "key-aaaa1111", GROQ_API_KEY_2: "key-bbbb2222", DEAL_ML_GROQ_MODELS: "big,small" };
    const POST = "Triggr TWS Earbuds at ₹630\nhttps://amzn.to/q";

    test("every answer's headers and tokens are recorded per key and model", async () =>
    {
        process.env.GROQ_API_KEY = env.GROQ_API_KEY; process.env.GROQ_API_KEY_2 = env.GROQ_API_KEY_2; process.env.DEAL_ML_GROQ_MODELS = env.DEAL_ML_GROQ_MODELS;
        await labeler.labelBatch([{ id: "a", text: POST }], { fetchImpl: async () => reply([{ i: 0, is_deal: true, title: "Triggr TWS Earbuds", price: 630 }]), env });
        await settle(async () => (await groqStore.overview({ env })).keys.some((k) => k.models.some((m) => m.limits && m.today && m.today.requests >= 1)));
        const o = await groqStore.overview({ env });
        const k = o.keys.find((x) => x.models.find((m) => m.limits));
        expect(Boolean(k)).toBe(true);
        const m = k.models.find((x) => x.limits);
        expect(m.model).toBe("big");
        expect(m.limits.limitRequests).toBe(1000);
        expect(m.limits.remainingTokens).toBe(6500);
        expect(m.limits.requestsResetIn <= 180).toBe(true);
        expect(m.today.requests).toBe(1);
        expect(m.today.promptTokens).toBe(700);
        expect(m.today.completionTokens).toBe(90);
        expect(m.days.length).toBe(14);
        expect(o.totals.requests).toBe(1);
    });

    test("a rate-limit hit is kept with Groq's own numbers, and counted", async () =>
    {
        const msg = "Rate limit reached for model `small` in organization `org_zz9` service tier `on_demand` on requests per day (RPD): Limit 1000, Used 1000, Requested 1. Please try again in 3m0s.";
        const fetchImpl = async (url, init) => (JSON.parse(init.body).model === "big"
            ? { status: 429, ok: false, headers: headers({ "retry-after": "180", "x-ratelimit-remaining-requests": "0", "x-ratelimit-limit-requests": "1000" }), json: async () => ({ error: { message: msg.replace("`small`", "`big`") } }) }
            : reply([{ i: 0, is_deal: false }]));
        await labeler.labelBatch([{ id: "a", text: POST }, { id: "b", text: "Upto 70% off\nhttps://x.co/z" }], { fetchImpl, env: { ...env, GROQ_API_KEY_2: "" } });
        await settle(async () => (await groqStore.overview({ env })).keys.some((k) => k.models.some((m) => m.lastHit)));
        const o = await groqStore.overview({ env });
        const row = o.keys.flatMap((k) => k.models.map((m) => ({ ...m, key: k.id }))).find((m) => m.lastHit);
        expect(row.lastHit.kind).toBe("RPD");
        expect(row.lastHit.limit).toBe(1000);
        expect(row.lastHit.used).toBe(1000);
        expect(row.today.limited >= 1).toBe(true);
        expect(o.orgs.some((g) => g.org === "org_zz9")).toBe(true);          // keys of one organisation share its limits
    });

    test("probe asks every key and model one tiny question to read the limits now", async () =>
    {
        const calls = [];
        const fetchImpl = async (url, init) => { const b = JSON.parse(init.body); calls.push(`${init.headers.Authorization.slice(-4)}|${b.model}|${b.max_tokens}`); return reply([]); };
        const rows = await labeler.probe({ fetchImpl, env, pauseMs: 0 });
        expect(calls.length).toBe(4);                                          // 2 keys x 2 models
        expect(calls.every((c) => c.endsWith("|16"))).toBe(true);
        expect(rows.every((r) => r.status === 200)).toBe(true);
    });

    test("a key that answers a probe with 429 shows as cooling down", async () =>
    {
        const fetchImpl = async () => ({ status: 429, ok: false, headers: headers({ "retry-after": "90" }), json: async () => ({ error: { message: "Rate limit reached for model `big` in organization `org_q` service tier `on_demand` on tokens per minute (TPM): Limit 6000, Used 5900, Requested 400. Please try again in 1m30s." } }) });
        await labeler.probe({ fetchImpl, env: { GROQ_API_KEY: "key-cccc3333", DEAL_ML_GROQ_MODELS: "big" }, pauseMs: 0 });
        const k = labeler.keyStatus({ GROQ_API_KEY: "key-cccc3333" })[0];
        expect(k.cooling.length).toBe(1);
        expect(k.cooling[0].model).toBe("big");
        expect(k.cooling[0].seconds > 60 && k.cooling[0].seconds <= 90).toBe(true);
    });

    test("the API needs sign-in and returns keys, models, usage and the limits Groq reported", async () =>
    {
        expect((await request(app).get("/deal-ml/groq")).status).toBe(401);
        const res = await request(app).get("/deal-ml/groq").set({ Authorization: `Bearer ${token}` });
        expect(res.status).toBe(200);
        expect(res.body.keys.length).toBe(2);
        expect(res.body.models).toEqual(["big", "small"]);
        expect(Array.isArray(res.body.keys[0].models[0].days)).toBe(true);
        expect((await request(app).post("/deal-ml/groq/refresh")).status).toBe(401);
    });
});

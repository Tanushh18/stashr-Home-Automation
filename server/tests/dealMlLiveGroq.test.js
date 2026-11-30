process.env.ALLOW_SIGNUP = "true";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "5000";
process.env.REGISTRY_ADMINS = "ana@example.com";
process.env.GROQ_API_KEY = "gsk_live_aaaa1111";
process.env.GROQ_API_KEY_2 = "gsk_live_bbbb2222";
process.env.DEAL_ML_GROQ_MODELS = "m1";
process.env.DEAL_ML_LIVE_TIMEOUT_MS = "400";

const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

const app = require("../app");
const store = require("../utils/dealml/store");
const liveGroq = require("../utils/dealml/liveGroq");
const labeler = require("../utils/dealml/labeler");
const { DealMlLive } = require("../models/dealMl");

let mongo, token;
const realFetch = global.fetch;
let calls = [], delayMs = 0, mode = "ok";                 // what the fake Groq does
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a fake Groq: reads the numbered posts of the prompt, answers "Gadget<n> Pro Edition" at the ₹ price in the post
global.fetch = async (url, init) =>
{
    if (!/groq\.com/.test(String(url))) return realFetch(url, init);
    const body = JSON.parse(init.body);
    calls.push(body.messages[1].content);
    if (delayMs) await sleep(delayMs);
    if (mode === "limited") return { status: 429, ok: false, headers: { get: (k) => ({ "retry-after": "60" })[k.toLowerCase()] }, json: async () => ({ error: { message: "Rate limit reached for model `m1` in organization `org_x` on tokens per minute (TPM): Limit 8000, Used 7900, Requested 900. Please try again in 30s." } }) };
    const user = body.messages[1].content;
    const n = (user.match(/\[#\d+\]/g) || []).length;
    const items = Array.from({ length: n }, (_, i) =>
    {
        const block = new RegExp(`\\[#${i}\\]\\n([\\s\\S]*?)\\n\\[/#${i}\\]`).exec(user)[1];
        const price = (/₹(\d+)/.exec(block) || [])[1], title = (/Gadget\d+ Pro Edition/.exec(block) || [])[0];
        if (mode === "invented") return { i, is_deal: true, title: title || "x", price: 123456, mrp: null };
        return price && title ? { i, is_deal: true, title, price: Number(price), mrp: null } : { i, is_deal: false };
    });
    return { status: 200, ok: true, headers: { get: () => undefined }, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 900, completion_tokens: 200 } }) };
};

beforeAll(async () =>
{
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await request(app).post("/register").send({ name: "Ana", email: "ana@example.com", password: "master-pass", cpassword: "master-pass" });
    token = (await request(app).post("/login").send({ email: "ana@example.com", password: "master-pass", client: "mobile" })).body.token;
});
afterAll(async () => { global.fetch = realFetch; await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { calls = []; delayMs = 0; mode = "ok"; liveGroq.reset(); labeler.reset(); await store.patchState({ "paused.label": false }); });

const post = (n, link = "a") => `🔥 Loot : Gadget${n} Pro Edition @ ₹${100 + n}\n\nhttps://amzn.to/${link}${n}`;
const rules = (n) => ({ title: `Loot : Gadget${n} Pro Edition @ ₹${100 + n}`, price: 100 + n, mrp: null });
const send = (items) => request(app).post("/deal-ml/parse").send({ items: items.map((it) => ({ mode: "groq", ...it })) });

describe("Groq in the live path", () =>
{
    test("every post in mode groq is answered by Groq: the corrected title and price go back, and the answer is kept as a training label", async () =>
    {
        const res = await send([{ text: post(1), rules: rules(1), channel: "c", postId: 1 }]);
        expect(res.status).toBe(200);
        const r = res.body.results[0];
        expect(r.source).toBe("groq");
        expect(r.title).toBe("Gadget1 Pro Edition");               // the price phrase and "Loot :" are gone
        expect(r.price).toBe(101);
        expect(r.confidence.title).toBe(1);
        expect(calls.length).toBe(1);
        await sleep(100);
        const row = await DealMlLive.findOne({ postId: 1 }).lean();
        expect(row.verified).toBe(true);                             // nothing more to ask Groq about this post
        expect(row.groq.title).toBe("Gadget1 Pro Edition");
        expect(row.source).toBe("groq");
        expect(row.rules.title).toBe("Loot : Gadget1 Pro Edition @ ₹101");
    });

    test("other modes never call Groq (shadow only records)", async () =>
    {
        const res = await request(app).post("/deal-ml/parse").send({ text: post(2), mode: "shadow", rules: rules(2), postId: 2 });
        expect(res.body.results[0].source).toBe("model");
        expect(calls.length).toBe(0);
    });

    test("12 posts make two Groq requests at the same time (batches of 8), answered in order", async () =>
    {
        delayMs = 80;
        const t0 = Date.now();
        const res = await send(Array.from({ length: 12 }, (_, i) => ({ text: post(10 + i), rules: rules(10 + i) })));
        expect(calls.length).toBe(2);
        expect(Date.now() - t0 < 160).toBe(true);                    // in parallel, not one after the other
        expect(res.body.results.map((r) => r.title)).toEqual(Array.from({ length: 12 }, (_, i) => `Gadget${10 + i} Pro Edition`));
        expect(res.body.results.every((r) => r.source === "groq")).toBe(true);
    });

    test("the same post again (a repost with another link) comes from the cache: no second Groq call", async () =>
    {
        await send([{ text: post(30, "x"), rules: rules(30) }]);
        const again = await send([{ text: post(30, "y"), rules: rules(30) }]);
        expect(again.body.results[0].source).toBe("cache");
        expect(again.body.results[0].title).toBe("Gadget30 Pro Edition");
        expect(calls.length).toBe(1);
        const twice = await send([{ text: post(31, "p"), rules: rules(31) }, { text: post(31, "q"), rules: rules(31) }]);
        expect(twice.body.results.map((r) => r.title)).toEqual(["Gadget31 Pro Edition", "Gadget31 Pro Edition"]);
        expect(calls.length).toBe(2);                                // identical posts inside one call share one question
    });

    test("when Groq is rate-limited the in-house model answers: the deal is never held up", async () =>
    {
        mode = "limited";
        const t0 = Date.now();
        const res = await send([{ text: post(40), rules: rules(40), postId: 40 }]);
        expect(res.status).toBe(200);
        expect(res.body.results[0].source).toBe("model");
        expect(res.body.results[0].price != null || res.body.results[0].title.length > 0).toBe(true);
        expect(Date.now() - t0 < 1500).toBe(true);
        await sleep(100);
        expect((await DealMlLive.findOne({ postId: 40 }).lean()).verified).toBe(false);   // the background labeller checks it later
    });

    test("a slow Groq does not hold the deal up either: after the time limit the model answers, and the late answer is remembered", async () =>
    {
        delayMs = 900;                                                // limit is 400 ms
        const t0 = Date.now();
        const slow = await send([{ text: post(50, "s"), rules: rules(50) }]);
        expect(slow.body.results[0].source).toBe("model");
        expect(Date.now() - t0 < 800).toBe(true);
        await sleep(1000);                                            // Groq finally answers: remembered
        delayMs = 0;
        const next = await send([{ text: post(50, "t"), rules: rules(50) }]);
        expect(next.body.results[0].source).toBe("cache");
        expect(calls.length).toBe(1);
    });

    test("an answer with a number that is not in the post is dropped: the model answers instead", async () =>
    {
        mode = "invented";
        const res = await send([{ text: post(60), rules: rules(60) }]);
        expect(res.body.results[0].source).toBe("model");
    });

    test("the page's Groq switch turns the live path off as well", async () =>
    {
        await store.patchState({ "paused.label": true });
        const res = await send([{ text: post(70), rules: rules(70) }]);
        expect(res.body.results[0].source).toBe("model");
        expect(calls.length).toBe(0);
    });

    test("the page shows what Groq answered live and how many deals it corrected", async () =>
    {
        await send([{ text: post(80), rules: rules(80), postId: 80 }, { text: post(81), rules: { title: "Gadget81 Pro Edition", price: 181, mrp: null }, postId: 81 }]);
        await sleep(100);
        const o = (await request(app).get("/deal-ml/overview").set({ Authorization: `Bearer ${token}` })).body;
        expect(o.live.bySource.groq.n >= 2).toBe(true);
        expect(o.live.corrected.n >= 2).toBe(true);
        expect(o.live.corrected.title >= 1).toBe(true);              // the first post's title had "Loot : … @ ₹…" around it
        expect(o.live.corrected.any <= o.live.corrected.n).toBe(true);
        expect(o.live.groqPath.timeoutMs).toBe(400);
    });
});

process.env.ALLOW_SIGNUP = "true";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "5000";
process.env.GROQ_API_KEY = "gsk_aaaa1111";
process.env.GROQ_API_KEY_2 = "gsk_bbbb2222";
process.env.DEAL_ML_GROQ_MODELS = "m1";
process.env.DEAL_ML_MIN_NEW_LABELS = "10";
process.env.DEAL_ML_TRAIN_GAP_MS = "60000";
process.env.DEAL_ML_SINCE = new Date(Date.now() - 30 * 86400e3).toISOString().slice(0, 10);

const { describe, test, before: beforeAll, after: afterAll } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const T = require("../utils/dealml/text");

const runner = require("../utils/dealml/runner");
const store = require("../utils/dealml/store");
const { DealMlPost, DealMlEvent, DealMlRun } = require("../models/dealMl");

let mongo;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = () => Date.now() / 1000;
const mk = (i, ageDays) => ({
    channel: "deals", postId: 1000 + i, ts: NOW() - ageDays * 86400, state: "new", rnd: Math.random(),
    text: `🔥 Gadget${i} Pro Edition at ₹${100 + i}\nDeal Price : ₹${100 + i}\nhttps://amzn.to/g${i}`,
    tpl: `layout-${i % 12}`, test: false
});

let inflight = 0, maxInflight = 0;
const groq = async (url, init) =>
{
    inflight++; maxInflight = Math.max(maxInflight, inflight);
    await sleep(40);
    inflight--;
    const user = JSON.parse(init.body).messages[1].content;
    const n = (user.match(/\[#\d+\]/g) || []).length;
    const items = Array.from({ length: n }, (_, i) =>
    {
        const block = new RegExp(`\\[#${i}\\]\\n([\\s\\S]*?)\\n\\[/#${i}\\]`).exec(user)[1];
        const price = (/₹(\d+)/.exec(block) || [])[1], title = (/Gadget\d+ Pro Edition/.exec(block) || [])[0];
        return price && title ? { i, is_deal: true, title, price: Number(price), mrp: null } : { i, is_deal: false };
    });
    return { status: 200, ok: true, headers: { get: () => undefined }, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 900, completion_tokens: 200 } }) };
};

describe("live pipeline", () =>
{
    test("two keys label two batches at the same time, and today's new deals go first", async () =>
    {
        await DealMlPost.insertMany([...Array.from({ length: 20 }, (_, i) => mk(i, 0.01)), ...Array.from({ length: 20 }, (_, i) => mk(100 + i, 20))]);
        expect(require("../utils/dealml/labeler").keys().length).toBe(2);
        const r = await runner.labelOnce({ fetchImpl: groq });
        expect(r.requests).toBe(2);
        expect(maxInflight).toBe(2);                                          // one request per key, in parallel
        expect(r.labeled).toBe(16);                                           // 2 batches of 8
        const labeled = await DealMlPost.find({ state: "labeled" }).lean();
        expect(labeled.length).toBe(16);
        expect(labeled.every((p) => NOW() - p.ts < 86400)).toBe(true);        // all of them from the newest posts
    });

    test("the activity feed records what happened", async () =>
    {
        await sleep(100);
        const ev = await DealMlEvent.find().sort({ at: 1 }).lean();
        expect(ev.some((e) => e.type === "label" && /Groq checked 16 posts/.test(e.text))).toBe(true);
    });

    test("a newly posted deal is reported as new by the crawler", async () =>
    {
        const wrap = (id, text) => `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="deals/${id}"><div class="tgme_widget_message_text js-message_text" dir="auto">${text}</div><time datetime="${new Date().toISOString()}" class="time"></time></div></div>`;
        let top = 5000;
        const fetchImpl = async (url) => ({ status: 200, ok: true, headers: { get: () => undefined }, text: async () => (/before=/.test(url) ? "" : Array.from({ length: 20 }, (_, i) => wrap(top - 19 + i, `Fresh Gadget ${top - 19 + i} Pro Edition at ₹${300 + i}<br/>https://amzn.to/n${top - i}`)).join("")) });
        const first = await runner.crawlChannel("newdeals", { fetchImpl, pauseMs: 1, pages: 3 });
        expect(first.fresh).toBe(0);                                          // the first look has nothing to compare with
        top += 3;                                                             // three new posts arrive
        const second = await runner.crawlChannel("newdeals", { fetchImpl, pauseMs: 1, pages: 3 });
        expect(second.fresh).toBe(3);
        await sleep(100);
        expect((await DealMlEvent.find({ type: "crawl" }).lean()).some((e) => /3 new posts from @newdeals/.test(e.text))).toBe(true);
    });

    test("training follows the labels, but not more often than the gap", async () =>
    {
        await DealMlPost.insertMany(Array.from({ length: 80 }, (_, i) => mk(300 + i, 0.02)));       // more posts to learn from
        for (let i = 0; i < 3; i++) await runner.labelOnce({ fetchImpl: groq });
        const first = await runner.maybeTrain();
        expect(first && first.trigger).toBe("first");
        expect(await DealMlRun.countDocuments()).toBe(1);
        for (let i = 0; i < 2; i++) await runner.labelOnce({ fetchImpl: groq });       // 10+ new labels ...
        expect(await runner.maybeTrain()).toBeNull();                                    // ... but the last training was just now
        await store.patchState({ lastTrainAt: new Date(Date.now() - 120000) });
        const again = await runner.maybeTrain();
        expect(again && again.trigger).toBe("new labels");
        await sleep(100);
        expect((await DealMlEvent.find({ type: "train" }).lean()).length).toBe(2);
    });

    test("with the Groq labelling switch off, no post is sent to Groq (crawling goes on); turning it on labels again", async () =>
    {
        await store.patchState({ "paused.label": true });
        let groqCalls = 0, tgCalls = 0;
        const fetchImpl = async (url, init) =>
        {
            if (/groq\.com/.test(String(url))) { groqCalls++; return groq(url, init); }
            tgCalls++;
            return { status: 200, ok: true, headers: { get: () => undefined }, text: async () => "" };
        };
        const before = await DealMlPost.countDocuments({ state: "labeled" });
        const direct = await runner.labelOnce({ fetchImpl });
        expect(direct.errors).toContain("paused");
        const t = await runner.tick({ fetchImpl });
        expect(groqCalls).toBe(0);
        expect(tgCalls > 0).toBe(true);                                       // crawling is not affected
        expect(await DealMlPost.countDocuments({ state: "labeled" })).toBe(before);
        await store.patchState({ "paused.label": false });
        const on = await runner.labelOnce({ fetchImpl });
        expect(on.errors.includes("paused")).toBe(false);
        expect(groqCalls > 0).toBe(true);
        void t;
    });
});

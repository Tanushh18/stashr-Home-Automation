process.env.ALLOW_SIGNUP = "true";
process.env.REGISTRY_ADMINS = "ana@example.com";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "5000";
process.env.GROQ_API_KEY = "gsk_test";
process.env.DEAL_ML_PER_TEMPLATE = "3";
process.env.DEAL_ML_SINCE = new Date(Date.now() - 10 * 86400e3).toISOString().slice(0, 10);
process.env.DEAL_ML_GROQ_MODELS = "m1";

const { describe, test, before: beforeAll, after: afterAll } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

const app = require("../app");
const runner = require("../utils/dealml/runner");
const store = require("../utils/dealml/store");
const { DealMlPost, DealMlRun, DealMlLive, DealMlModel } = require("../models/dealMl");

let mongo, token;
beforeAll(async () =>
{
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await request(app).post("/register").send({ name: "Ana", email: "ana@example.com", password: "master-pass", cpassword: "master-pass" });
    token = (await request(app).post("/login").send({ email: "ana@example.com", password: "master-pass", client: "mobile" })).body.token;
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

const POST = "🔥 boAt Airdopes 141 TWS Earbuds at ₹899\n🎁 Deal Price : ₹899\n❌ MRP : ₹4,490\n🛒 https://amzn.to/3x";

// a fake t.me web preview: pages of 20 consecutive ids, `ts` seconds ago
const wrap = (id, ageSec, text) => `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="deals/${id}"><div class="tgme_widget_message_text js-message_text" dir="auto">${text}</div><time datetime="${new Date(Date.now() - ageSec * 1000).toISOString()}" class="time"></time></div></div>`;
const page = (hi, age) => Array.from({ length: 20 }, (_, i) => wrap(hi - 19 + i, age, `Gadget ${hi - 19 + i} Pro Max Edition at ₹${100 + i}<br/>https://amzn.to/x${hi - i}`)).join("");
const fakeTelegram = async (url) =>
{
    const before = Number((/before=(\d+)/.exec(url) || [])[1] || 0);
    const body = !before ? page(100, 3600) : before <= 81 && before > 61 ? page(80, 5 * 86400) : before <= 61 ? page(60, 20 * 86400) : "";
    return { status: 200, ok: true, headers: { get: () => undefined }, text: async () => body };
};

describe("deal model API", () =>
{
    test("parse is an open connection (no key) and returns title, price, MRP and confidence", async () =>
    {
        const res = await request(app).post("/deal-ml/parse").send({ text: POST, rules: { title: "boAt Airdopes 141 TWS Earbuds at ₹899", price: 899, mrp: 4490 }, channel: "deals", postId: 7, mode: "shadow" });
        expect(res.status).toBe(200);
        const r = res.body.results[0];
        expect(r.isDeal).toBe(true);
        expect(r.price).toBe(899);
        expect(r.mrp).toBe(4490);
        expect(r.title).toBe("boAt Airdopes 141 TWS Earbuds");
        expect(r.confidence.title > 0).toBe(true);
        expect(res.body.modelVersion >= 1).toBe(true);
    });

    test("the admin can save Deal Radar's admin token as a gate: then parse and ping need it, and it is never stored or shown", async () =>
    {
        const h = { Authorization: `Bearer ${token}` };
        const open = await request(app).get("/deal-ml/overview").set(h);
        expect(open.body.gate.on).toBe(false);
        expect((await request(app).post("/deal-ml/control").set(h).send({ action: "gate", token: "x" })).status).toBe(400);   // too short
        expect((await request(app).post("/deal-ml/control").set(h).send({ action: "gate", token: "deal-radar-admin-9f3" })).status).toBe(200);

        expect((await request(app).post("/deal-ml/parse").send({ text: POST })).status).toBe(401);
        expect((await request(app).post("/deal-ml/parse").set({ "X-Admin-Token": "wrong-token" }).send({ text: POST })).status).toBe(401);
        expect((await request(app).get("/deal-ml/ping")).status).toBe(401);
        const ok = await request(app).post("/deal-ml/parse").set({ "X-Admin-Token": "deal-radar-admin-9f3" }).send({ text: POST });
        expect(ok.status).toBe(200);
        expect(ok.body.results[0].price).toBe(899);
        expect((await request(app).get("/deal-ml/ping").set({ "X-Admin-Token": "deal-radar-admin-9f3" })).status).toBe(200);

        const after = await request(app).get("/deal-ml/overview").set(h);
        expect(after.body.gate.on).toBe(true);
        expect(JSON.stringify(after.body).includes("deal-radar-admin-9f3")).toBe(false);          // never shown
        const raw = JSON.stringify(await require("../models/dealMl").DealMlState.findById("main").lean());
        expect(raw.includes("deal-radar-admin-9f3")).toBe(false);                                  // never stored: only a hash
        expect(raw.includes("hash")).toBe(true);

        expect((await request(app).post("/deal-ml/control").set(h).send({ action: "gate-clear" })).status).toBe(200);
        expect((await request(app).post("/deal-ml/parse").send({ text: POST })).status).toBe(200);   // open again
    });

    test("only the admin can set or remove the gate", async () =>
    {
        await request(app).post("/register").send({ name: "Bob", email: "bob@example.com", password: "master-pass", cpassword: "master-pass" });
        const bob = (await request(app).post("/login").send({ email: "bob@example.com", password: "master-pass", client: "mobile" })).body.token;
        expect((await request(app).post("/deal-ml/control").set({ Authorization: `Bearer ${bob}` }).send({ action: "gate", token: "bobs-own-token" })).status).toBe(403);
        expect((await request(app).post("/deal-ml/parse").send({ text: POST })).status).toBe(200);   // still open
    });

    test("a batch answers in order; too many or none is refused; short text is not a deal", async () =>
    {
        const res = await request(app).post("/deal-ml/parse").send({ items: [{ text: POST }, { text: "hi" }] });
        expect(res.body.results.length).toBe(2);
        expect(res.body.results[1].isDeal).toBe(false);
        expect((await request(app).post("/deal-ml/parse").send({ items: Array.from({ length: 26 }, () => ({ text: POST })) })).status).toBe(400);
    });

    test("posts sent with Deal Radar's own answer are kept for the live comparison", async () =>
    {
        await new Promise((r) => setTimeout(r, 200));
        const row = await DealMlLive.findOne({ postId: 7 }).lean();
        expect(row.rules.price).toBe(899);
        expect(row.model.title).toBe("boAt Airdopes 141 TWS Earbuds");
        expect(row.mode).toBe("shadow");
        expect(row.verified).toBe(false);
    });
});

describe("crawl, label, train", () =>
{
    test("crawl reads the newest page, goes back to the start of the year and keeps variety, not volume", async () =>
    {
        const r = await runner.crawlChannel("deals", { fetchImpl: fakeTelegram, pauseMs: 1, pages: 10 });
        expect(r.status).toBe("ok");
        expect(r.crawled).toBe(40);                      // 20 fresh + 20 from 5 days ago; the 20-days-old page is before the start
        const st = await store.getState();
        const ch = st.channels.deals;
        expect(ch.backfillDone).toBe(true);
        expect(ch.newestId).toBe(100);
        expect(ch.oldestId <= 61).toBe(true);
        // all 20 recent posts are kept; of the older ones only 3 per layout
        expect(await DealMlPost.countDocuments({ channel: "deals" })).toBe(r.kept);
        expect(r.kept <= 24).toBe(true);
        expect(r.kept >= 20).toBe(true);
        // a second pass finds nothing new
        const again = await runner.crawlChannel("deals", { fetchImpl: fakeTelegram, pauseMs: 1, pages: 10 });
        expect(await DealMlPost.countDocuments({ channel: "deals" })).toBe(r.kept);
        expect(again.status).toBe("ok");
    });

    test("a channel without a web preview is reported, not retried", async () =>
    {
        const r = await runner.crawlChannel("private_ch", { fetchImpl: async () => ({ status: 302, ok: false, headers: { get: () => undefined }, text: async () => "" }), pauseMs: 1 });
        expect(r.status).toBe("no_preview");
        expect((await store.getState()).channels.private_ch.preview).toBe("no_preview");
    });

    const groqReply = (posts) => async (url, init) =>
    {
        const user = JSON.parse(init.body).messages[1].content;
        const n = (user.match(/\[#\d+\]/g) || []).length;
        const items = Array.from({ length: n }, (_, i) =>
        {
            const block = new RegExp(`\\[#${i}\\]\\n([\\s\\S]*?)\\n\\[/#${i}\\]`).exec(user)[1];
            const price = (/₹(\d+)/.exec(block) || [])[1];
            const title = (/^(?:🔥 )?(.*?) at ₹/m.exec(block) || [])[1] || (/^(.*?) at ₹/m.exec(block) || [])[1];
            return price && title ? { i, is_deal: true, title, price: Number(price), mrp: null } : { i, is_deal: false };
        });
        return { status: 200, ok: true, headers: { get: () => undefined }, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 500, completion_tokens: 100 } }) };
    };

    test("labeling takes the live post first, then crawled ones, and counts against the daily budget", async () =>
    {
        const r = await runner.labelOnce({ fetchImpl: groqReply() });
        expect(r.errors).toEqual([]);
        expect(r.live).toBe(1);                           // the one post Deal Radar sent with its own answer
        const live = await DealMlLive.findOne({ postId: 7 }).lean();
        expect(live.verified).toBe(true);
        expect(live.groq.price).toBe(899);
        expect(await DealMlPost.countDocuments({ state: "labeled" }) > 0).toBe(true);
        expect((await store.getState()).labelDay.count).toBe(8);
    });

    test("with no budget left nothing is asked", async () =>
    {
        await store.patchState({ settings: { labelPerDay: 8 } });
        const r = await runner.labelOnce({ fetchImpl: groqReply() });
        expect(r.errors).toContain("daily_budget_used");
        await store.patchState({ settings: { labelPerDay: 5000 } });
    });

    test("training continues the seed model on the labels, scores it on the hold-out and logs a run", async () =>
    {
        for (let i = 0; i < 4; i++) await runner.labelOnce({ fetchImpl: groqReply() });   // more labels
        const run = await runner.trainOnce({ trigger: "manual", epochs: 2 });
        expect(run).toBeTruthy();
        expect(run.labels.total >= 20).toBe(true);
        expect(run.metrics.model.n >= 0).toBe(true);
        expect(await DealMlRun.countDocuments()).toBe(1);
        expect(Boolean(await DealMlModel.findById("main").lean())).toBe(true);
        expect((await store.getModel()).meta.version >= 2).toBe(true);
    });

    test("a model that scores worse than the current one on the hold-out is not deployed", () =>
    {
        const good = { all: 0.9 };
        expect(runner.shouldKeep(good, { all: 0.93 }, 100)).toBe(true);
        expect(runner.shouldKeep(good, { all: 0.885 }, 100)).toBe(true);      // within noise
        expect(runner.shouldKeep(good, { all: 0.85 }, 100)).toBe(false);      // clearly worse
        expect(runner.shouldKeep(good, { all: 0.5 }, 20)).toBe(true);         // hold-out too small to judge
        expect(runner.shouldKeep(null, { all: 0.1 }, 100)).toBe(true);        // first model
    });

    test("the live model keeps answering unchanged while a new one trains (it trains on a copy)", async () =>
    {
        const before = await store.getModel();
        const p = before.predict(POST);
        const run = await runner.trainOnce({ trigger: "manual", epochs: 1 });
        expect(run.accepted === true || run.accepted === false).toBe(true);
        expect(before.predict(POST).title).toBe(p.title);                 // the object that served requests was never modified
    });
});

describe("the page", () =>
{
    test("overview and control need a signed-in owner", async () =>
    {
        expect((await request(app).get("/deal-ml/overview")).status).toBe(401);
        expect((await request(app).post("/deal-ml/control").send({ action: "pause", what: "crawl" })).status).toBe(401);
    });

    test("only the admin may read or change it: another signed-in user gets 403 on every route", async () =>
    {
        await request(app).post("/register").send({ name: "Bob", email: "bob@example.com", password: "master-pass", cpassword: "master-pass" });
        const bob = (await request(app).post("/login").send({ email: "bob@example.com", password: "master-pass", client: "mobile" })).body.token;
        const h = { Authorization: `Bearer ${bob}` };
        expect((await request(app).get("/deal-ml/overview").set(h)).status).toBe(403);
        expect((await request(app).post("/deal-ml/control").set(h).send({ action: "pause", what: "label" })).status).toBe(403);
        expect((await request(app).get("/deal-ml/groq").set(h)).status).toBe(403);
        expect((await request(app).post("/deal-ml/groq/refresh").set(h)).status).toBe(403);
    });

    test("overview shows crawl, labels, runs, live comparison and examples", async () =>
    {
        const res = await request(app).get("/deal-ml/overview").set({ Authorization: `Bearer ${token}` });
        expect(res.status).toBe(200);
        const o = res.body;
        expect(o.crawl.channels.find((c) => c.name === "deals").done).toBe(true);
        expect(o.labels.labeled > 0).toBe(true);
        expect(o.runs.length >= 1).toBe(true);
        expect(o.runs[0].metrics.baseline.n >= 0).toBe(true);
        expect(o.live.verified >= 1).toBe(true);
        expect(o.live.compare.n >= 1).toBe(true);
        expect(o.live.compare.titleModel).toBe(1);        // the model's title matched Groq's; the rule parser's ("... at ₹899") did not
        expect(o.live.compare.titleRules).toBe(0);
        expect(Array.isArray(o.examples.items)).toBe(true);
        expect(o.model.version >= 2).toBe(true);
    });

    test("pause / resume and settings are validated", async () =>
    {
        const h = { Authorization: `Bearer ${token}` };
        expect((await request(app).post("/deal-ml/control").set(h).send({ action: "pause", what: "label" })).status).toBe(200);
        expect((await store.getState()).paused.label).toBe(true);
        await request(app).post("/deal-ml/control").set(h).send({ action: "resume", what: "label" });
        expect((await store.getState()).paused.label).toBe(false);
        expect((await request(app).post("/deal-ml/control").set(h).send({ action: "pause", what: "vault" })).status).toBe(400);
        await request(app).post("/deal-ml/control").set(h).send({ action: "settings", labelPerDay: 99999, channels: ["@diyadeals", "bad name!", "https://t.me/s/tech24deals"] });
        const s = (await store.getState()).settings;
        expect(s.labelPerDay).toBe(20000);
        expect(s.channels).toEqual(["diyadeals", "tech24deals"]);
        expect((await request(app).post("/deal-ml/control").set(h).send({ action: "settings", since: "not a date" })).status).toBe(400);
    });
});

const { describe, test } = require("node:test");
const expect = require("./expect");
const labeler = require("../utils/dealml/labeler");

const POST = "🔥 boAt Airdopes 141 TWS Earbuds @ ₹899\n❌ MRP : ₹4,490\nhttps://amzn.to/x";
const reply = (items, status = 200) => ({ status, ok: status === 200, headers: { get: () => undefined }, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }) });
const env = { GROQ_API_KEY: "k1", GROQ_API_KEY_2: "k2", DEAL_ML_GROQ_MODELS: "big,small" };

describe("Groq labels", () =>
{
    test("an answer is trusted only when its name and numbers are really in the post", () =>
    {
        const ok = labeler.sanitize({ is_deal: true, title: "boAt Airdopes 141 TWS Earbuds", price: 899, mrp: 4490 }, POST);
        expect(ok).toEqual({ isDeal: true, title: "boAt Airdopes 141 TWS Earbuds", price: 899, mrp: 4490 });
        expect(labeler.sanitize({ is_deal: true, title: "boAt Airdopes 141 TWS Earbuds", price: 999 }, POST)).toBeNull();      // invented price
        expect(labeler.sanitize({ is_deal: true, title: "Sony WH-1000XM5 Headphones", price: 899 }, POST)).toBeNull();        // name not in the post
        expect(labeler.sanitize({ is_deal: true, title: "boAt Airdopes 141 TWS Earbuds", price: 899, mrp: 500 }, POST).mrp).toBeNull(); // MRP not in the post
        expect(labeler.sanitize({ is_deal: false }, POST)).toEqual({ isDeal: false, title: "", price: null, mrp: null });
    });

    test("labelBatch maps answers back to posts and counts tokens", async () =>
    {
        const fetchImpl = async () => reply([{ i: 0, is_deal: true, title: "boAt Airdopes 141 TWS Earbuds", price: 899, mrp: 4490 }, { i: 1, is_deal: false }]);
        const r = await labeler.labelBatch([{ id: "a", text: POST }, { id: "b", text: "Upto 70% off on shoes\nhttps://x.co/y" }], { fetchImpl, env });
        expect(r.labels.get("a").price).toBe(899);
        expect(r.labels.get("b").isDeal).toBe(false);
        expect(r.model).toBe("big");
        expect(r.usage.prompt).toBe(100);
    });

    test("a rate-limited model hands over to the next one; no key means no call", async () =>
    {
        const calls = [];
        const fetchImpl = async (url, init) => { const body = JSON.parse(init.body); calls.push(body.model); return body.model === "big" ? { status: 429, ok: false, headers: { get: () => "30" } } : reply([{ i: 0, is_deal: true, title: "boAt Airdopes 141 TWS Earbuds", price: 899 }]); };
        const r = await labeler.labelBatch([{ id: "a", text: POST }], { fetchImpl, env: { ...env, GROQ_API_KEY_2: "" } });
        expect(calls).toEqual(["big", "small"]);
        expect(r.model).toBe("small");
        expect(r.labels.get("a").isDeal).toBe(true);
        const none = await labeler.labelBatch([{ id: "a", text: POST }], { fetchImpl, env: {} });
        expect(none.errors).toContain("no_groq_key");
    });

    test("bad JSON from a model is an error, not a crash, and the next model is tried", async () =>
    {
        let n = 0;
        const fetchImpl = async () => (++n === 1 ? { status: 200, ok: true, headers: { get: () => undefined }, json: async () => ({ choices: [{ message: { content: "sorry, no" } }] }) } : reply([{ i: 0, is_deal: false }]));
        const r = await labeler.labelBatch([{ id: "a", text: POST }], { fetchImpl, env: { GROQ_API_KEY: "k3", DEAL_ML_GROQ_MODELS: "m1,m2" } });
        expect(r.model).toBe("m2");
        expect(r.errors).toContain("bad_json");
    });

    test("the default models are the chat models this account lists; classifiers are never used for labelling", () =>
    {
        expect(labeler.models({})).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"]);
        const mixed = labeler.models({ DEAL_ML_GROQ_MODELS: "openai/gpt-oss-120b,meta-llama/llama-prompt-guard-2-86m,openai/gpt-oss-safeguard-20b,allam-2-7b" });
        expect(mixed).toEqual(["openai/gpt-oss-120b", "allam-2-7b"]);
    });

    test("a DAILY limit keeps the key/model out for the time Groq names; a per-minute one only briefly", () =>
    {
        expect(labeler.coolSeconds({ kind: "TPD", retrySec: 7200 }, null)).toBe(7200);
        expect(labeler.coolSeconds({ kind: "RPD", retrySec: 50000 }, "1")).toBe(60);      // a daily limit is never retried sooner than a minute
        expect(labeler.coolSeconds({ kind: "TPM", retrySec: 9 }, null)).toBe(9);
        expect(labeler.coolSeconds({ kind: "TPM" }, "9999")).toBe(300);
        expect(labeler.coolSeconds(null, null)).toBe(60);
    });

    test("a model that is not there (404) or refuses the request (400) is left alone for an hour, not asked every batch", async () =>
    {
        const calls = [];
        const fetchImpl = async (url, init) => { const m = JSON.parse(init.body).model; calls.push(m); return m === "gone" ? { status: 404, ok: false, headers: { get: () => undefined } } : reply([{ i: 0, is_deal: false }]); };
        const e = { GROQ_API_KEY: "kk-404404", DEAL_ML_GROQ_MODELS: "gone,there" };
        await labeler.labelBatch([{ id: "a", text: POST }], { fetchImpl, env: e });
        await labeler.labelBatch([{ id: "b", text: POST }], { fetchImpl, env: e });
        expect(calls).toEqual(["gone", "there", "there"]);                    // "gone" was tried once, then skipped
    });

    test("the JSON may come wrapped in <think>…</think> or a code fence", () =>
    {
        expect(labeler.parseContent("<think>hm</think>```json\n{\"items\":[{\"i\":0}]}\n```")).toEqual({ items: [{ i: 0 }] });
        expect(labeler.parseContent('{"items":[]}')).toEqual({ items: [] });
        expect(() => labeler.parseContent("no json here")).toThrow();
    });

    test("when Groq said a key/model has too little left, the next batch goes to another model instead of earning a 429", async () =>
    {
        const calls = [];
        const low = { "x-ratelimit-remaining-tokens": "300", "x-ratelimit-limit-tokens": "8000", "x-ratelimit-reset-tokens": "30s", "x-ratelimit-remaining-requests": "500", "x-ratelimit-limit-requests": "1000" };
        const fetchImpl = async (url, init) => { const m = JSON.parse(init.body).model; calls.push(m); return { status: 200, ok: true, headers: { get: (k) => (m === "first" ? low[k.toLowerCase()] : undefined) }, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items: [{ i: 0, is_deal: false }] }) } }], usage: {} }) }; };
        const e = { GROQ_API_KEY: "kk-low1234", DEAL_ML_GROQ_MODELS: "first,second" };
        await labeler.labelBatch([{ id: "a", text: POST }], { fetchImpl, env: e });
        await labeler.labelBatch([{ id: "b", text: POST }], { fetchImpl, env: e });
        expect(calls).toEqual(["first", "second"]);                           // the 2nd batch skipped "first": only 300 tokens left for 30 s
    });
});

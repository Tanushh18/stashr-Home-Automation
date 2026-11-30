const { describe, test } = require("node:test");
const expect = require("./expect");
const T = require("../utils/dealml/text");
const { DealModel } = require("../utils/dealml/model");
const baseline = require("../utils/dealml/baseline");
const { evaluate } = require("../utils/dealml/evaluate");
const { train, isTest } = require("../utils/dealml/trainer");
const store = require("../utils/dealml/store");

describe("deal text helpers", () =>
{
    test("numbers: dot-thousands, k suffix, markers, context and the capitalised AT of a model name", () =>
    {
        const n = T.numberMentions("Deal Price: ₹47.990\nSony at 24.9k\nAT 200 Bread Toaster\nhttps://amzn.to/x1234");
        expect(n.map((x) => x.value)).toEqual([47990, 24900, 200]);
        expect(n[0].marker).toBe("₹");
        expect(n[0].before.slice(-2)).toEqual(["deal", "price:"]);
        expect(n[1].suffix).toBe("k");
        expect(n[2].markerCaps).toBe(true);
    });

    test("keep mask and joinKept turn a clean title into token labels and back", () =>
    {
        const line = "Loot : boAt Rockerz 450 Headphone @ ₹1,299";
        const tokens = T.tokenize(line);
        const { keep } = T.keepMask(tokens, "boAt Rockerz 450 Headphone");
        expect(T.joinKept(line, tokens, keep)).toBe("boAt Rockerz 450 Headphone");
    });

    test("templateOf groups posts with the same layout and separates different ones", () =>
    {
        const a = T.templateOf("🔥 Product One Name\nDeal Price : ₹100\nhttps://amzn.to/a");
        const b = T.templateOf("🔥 Another Thing Here\nDeal Price : ₹999\nhttps://amzn.to/b");
        const c = T.templateOf("Product at ₹99\nhttps://amzn.to/c");
        expect(a).toBe(b);
        expect(a === c).toBe(false);
    });

    test("title scoring ignores case and punctuation", () =>
    {
        expect(T.titleKey("Boat  Rockerz-450!")).toBe(T.titleKey("boat rockerz 450"));
        expect(T.titleF1("Boat Rockerz 450", "Boat Rockerz 450 Headphone") > 0.8).toBe(true);
    });
});

describe("deal model", () =>
{
    const make = (i) => ({
        key: `k${i}`,
        text: `🔥 Gadget${i % 9} Pro Max Edition at ₹${100 + i}\nDeal Price : ₹${100 + i}\nMRP : ₹${500 + i}\nhttps://amzn.to/x${i}`,
        label: { isDeal: true, title: `Gadget${i % 9} Pro Max Edition`, price: 100 + i, mrp: 500 + i }
    });
    const roundup = (i) => ({ key: `r${i}`, text: `Upto 70% Off On Brand${i}\nhttps://amzn.to/r${i}\nhttps://amzn.to/q${i}\nhttps://amzn.to/s${i}`, label: { isDeal: false, title: "", price: null, mrp: null } });
    const data = [...Array.from({ length: 500 }, (_, i) => make(i)), ...Array.from({ length: 150 }, (_, i) => roundup(i))];

    test("learns to separate the name from the price phrase, the price from the MRP, and deals from round-ups", () =>
    {
        const r = train(data, { epochs: 5 });
        expect(r.metrics.titleExact >= 0.95).toBe(true);
        expect(r.metrics.price >= 0.95).toBe(true);
        expect(r.metrics.mrp >= 0.95).toBe(true);
        expect(r.metrics.deal >= 0.95).toBe(true);
        expect(r.baseline.titleExact < 0.2).toBe(true);          // the naive reader keeps "at ₹…" in the title
        const p = r.model.predict("🔥 Gadget3 Pro Max Edition at ₹777\nDeal Price : ₹777\nMRP : ₹1,500\nhttps://amzn.to/zz");
        expect(p.title).toBe("Gadget3 Pro Max Edition");
        expect(p.price).toBe(777);
        expect(p.mrp).toBe(1500);
        expect(p.confidence.title > 0.5).toBe(true);
    });

    test("the hold-out is fixed by the post key, so numbers compare from run to run", () =>
    {
        expect(isTest("k1")).toBe(isTest("k1"));
        const share = data.filter((d) => isTest(d.key)).length / data.length;
        expect(share > 0.08 && share < 0.25).toBe(true);
    });

    test("saving and loading the model gives the same answers (with and without training state)", () =>
    {
        const { model } = train(data, { epochs: 3 });
        const text = data[7].text;
        for (const state of [false, true])
        {
            const copy = DealModel.fromJSON(JSON.parse(JSON.stringify(model.toJSON({ state }))));
            expect(copy.predict(text).title).toBe(model.predict(text).title);
            expect(copy.predict(text).price).toBe(model.predict(text).price);
        }
    });

    test("more labels carry on from the current model instead of starting over", () =>
    {
        const first = train(data.slice(0, 200), { epochs: 3 });
        const second = train(data, { model: first.model, epochs: 3 });
        expect(second.model.meta.version).toBe(2);
        expect(second.metrics.all >= first.metrics.all).toBe(true);
    });

    test("the naive baseline and the scorer behave", () =>
    {
        const b = baseline.predict("Triggr TWS Earbuds at ₹630\nhttps://amzn.to/q");
        expect(b.price).toBe(630);
        expect(b.title).toBe("Triggr TWS Earbuds at ₹630");
        const s = evaluate([{ text: "Triggr TWS Earbuds at ₹630\nhttps://amzn.to/q", label: { isDeal: true, title: "Triggr TWS Earbuds", price: 630, mrp: null } }], baseline.predict);
        expect(s.price).toBe(1);
        expect(s.titleExact).toBe(0);
    });

    test("the shipped seed model answers on a real-looking post from day one", async () =>
    {
        store.reset();
        const model = await (async () => { const fs = require("fs"), zlib = require("zlib"), path = require("path"); return DealModel.fromJSON(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, "..", "ml", "dealparse", "seed-model.json.gz"))).toString())); })();
        const p = model.predict("🔥 boAt Airdopes 141 Bluetooth TWS Earbuds @ ₹899\n\n🎁 Deal Price : ₹899\n❌ MRP : ₹4,490\n🛒 https://amzn.to/3x");
        expect(p.isDeal).toBe(true);
        expect(p.price).toBe(899);
        expect(p.mrp).toBe(4490);
        expect(p.title).toBe("boAt Airdopes 141 Bluetooth TWS Earbuds");
        const roundup = model.predict("Myntra | Upto 70% Off On Roadster\nhttps://myntr.it/a\n\nHRX Under 499\nhttps://myntr.it/b");
        expect(roundup.isDeal).toBe(false);
    });
});

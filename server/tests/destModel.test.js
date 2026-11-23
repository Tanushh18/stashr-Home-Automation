const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const d = require("../utils/destModel");
const { PLACES, month, TZ } = require("./helpers/placeSim");

const ids = Object.keys(PLACES).filter((k) => k !== "cafe");          // the learned places: home, office, market, class
const places = ids.map((k) => ({ id: k, lat: PLACES[k].lat, lon: PLACES[k].lon }));
const hourOf = (ms) => Number(new Date(ms).toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false })) % 24;

/** The places a simulated month went through in order, as { id, hour } (the hour the place was left), without the cafe and with repeats folded. */
function visitsOf(seed = 7) {
    const out = [];
    for (const e of month(seed).truth.filter((t) => t.kind === "leave" && t.place !== "cafe")) {
        if (out.length && out[out.length - 1].id === e.place) continue;
        out.push({ id: e.place, hour: hourOf(e.at) });
    }
    return out;
}
const between = (a, b, f) => ({ lat: PLACES[a].lat + (PLACES[b].lat - PLACES[a].lat) * f, lon: PLACES[a].lon + (PLACES[b].lon - PLACES[a].lon) * f });

describe("the prior: which place comes next", () => {
    const model = d.learn(visitsOf());

    test("after the market the next place is home; after the office in the evening it is home or the market, and the order before sharpens it", () => {
        const afterMarket = d.prior(model, { last: "market", hour: 19 }, ids);
        assert.ok(afterMarket.home > 0.85, JSON.stringify(afterMarket));
        const afterOffice = d.prior(model, { last: "office", hour: 18 }, ids);
        assert.ok(afterOffice.home > 0.3 && afterOffice.market > 0.15, JSON.stringify(afterOffice));
        assert.ok(Math.abs(Object.values(afterOffice).reduce((a, x) => a + x, 0) - 1) < 1e-9);
    });

    test("with no history it falls back to equal odds, and with little it backs off to the order before", () => {
        const nothing = d.prior({ o0: {}, o1: {}, o2: {} }, { last: "home", hour: 9 }, ids);
        for (const id of ids) assert.ok(Math.abs(nothing[id] - 0.25) < 1e-9);
        const little = d.learn([{ id: "a", hour: 9 }, { id: "b", hour: 10 }, { id: "a", hour: 11 }]);       // too few to trust: equal odds
        assert.ok(Math.abs(d.prior(little, { last: "a", hour: 9 }, ["a", "b"]).a - 0.5) < 1e-9);
    });

    test("two places before sharpen the next place (the Ashbrook and Starner example)", () => {
        const seq = [];
        for (let i = 0; i < 6; i++) { seq.push({ id: "home", hour: 8 }, { id: "cafe", hour: 9 }, { id: "work", hour: 17 }); }
        for (let i = 0; i < 6; i++) { seq.push({ id: "home", hour: 8 }, { id: "shop", hour: 9 }, { id: "gym", hour: 17 }); }
        const m = d.learn(seq);
        const idsX = ["home", "cafe", "work", "shop", "gym"];
        const first = d.prior(m, { last: "cafe", hour: 9 }, idsX);
        const second = d.prior(m, { prev: "home", last: "cafe", hour: 9 }, idsX);
        assert.ok(second.work >= first.work);
        assert.ok(second.work > 0.9, JSON.stringify(second));
    });

    test("the next-place score on a month of routine", () => {
        const a = d.accuracy(visitsOf(), ids);
        assert.ok(a.n > 25);
        assert.ok(a.top1 >= 0.7, JSON.stringify(a));
    });
});

describe("the trip so far: where is it going?", () => {
    const model = d.learn(visitsOf());
    const ctx = { last: "office", hour: 18 };

    test("driving from the office toward home is going home (the market lies almost on the way, so it stays a real second)", () => {
        const p = d.predict({ places, model, ctx, trip: { origin: PLACES.office, now: between("office", "home", 0.5) } });
        assert.equal(p.top.id, "home");
        assert.ok(p.top.p > 0.5, JSON.stringify(p.ranking));
        assert.ok(p.top.p > p.ranking[1].p * 1.5);
    });

    test("driving from the office and arriving at the market is going to the market, not home", () => {
        const p = d.predict({ places, model, ctx, trip: { origin: PLACES.office, now: between("office", "market", 0.95) } });
        assert.equal(p.top.id, "market", JSON.stringify(p.ranking));
        assert.ok(p.ranking.find((r) => r.id === "home").p < p.top.p);
    });

    test("driving a long way from the office in the other direction from every place is going somewhere new", () => {
        const p = d.predict({ places, model, ctx, trip: { origin: PLACES.office, now: { lat: PLACES.office.lat + 0.08, lon: PLACES.office.lon + 0.05 } } });
        assert.ok(p.other > 0.5, JSON.stringify(p));
        assert.ok(p.ranking.every((r) => r.p < 0.25));
    });

    test("23 Nov: leaving home and driving away, a fix that lands closer does not make it a trip home", () => {
        // the trip began at home and is 2.4 km away, a bit off the line: it cannot be 'going home'
        const away = { lat: PLACES.home.lat + 0.02, lon: PLACES.home.lon + 0.01 };
        const p = d.predict({ places, model: d.learn(visitsOf()), ctx: { last: "home", hour: 9 }, trip: { origin: PLACES.home, now: away } });
        const home = p.ranking.find((r) => r.id === "home");
        assert.ok(home.p < 0.05, JSON.stringify(p.ranking));
        assert.ok(home.eff < 0);
    });

    test("a trip that has hardly started says nothing about direction: the prior decides", () => {
        const p = d.predict({ places, model, ctx: { last: "market", hour: 19 }, trip: { origin: PLACES.market, now: { lat: PLACES.market.lat + 0.0005, lon: PLACES.market.lon } } });
        assert.equal(p.ranking[0].id, "home");
        assert.equal(p.ranking[0].eff, null);
    });

    test("with no places there is only somewhere new; the open-world share is never lost", () => {
        assert.deepEqual(d.predict({ places: [], model, trip: null, ctx }), { ranking: [], other: 1, top: null });
        const p = d.predict({ places, model, ctx, trip: { origin: PLACES.office, now: between("office", "home", 0.5) } });
        assert.ok(p.other >= 0.05 && p.other <= 0.25, String(p.other));
        assert.ok(Math.abs(p.ranking.reduce((a, r) => a + r.p, 0) + p.other - 1) < 0.01);
    });

    test("efficiency is progress divided by distance travelled", () => {
        const mid = between("office", "home", 0.5);
        assert.ok(Math.abs(d.efficiency(PLACES.office, mid, PLACES.home) - 1) < 0.02);
        assert.ok(d.efficiency(PLACES.office, mid, PLACES.office) < -0.9);
        assert.equal(d.efficiency(PLACES.office, { lat: PLACES.office.lat + 0.0003, lon: PLACES.office.lon }, PLACES.home), null);
        assert.equal(d.likelihood(null), 1);
        assert.ok(d.likelihood(1) > d.likelihood(0.5) && d.likelihood(0.5) > d.likelihood(-0.5));
    });
});

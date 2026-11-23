const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const m = require("../utils/placeModel");

const { TZ, at, PLACES, month } = require("./helpers/placeSim");

const nearest = (places, key) => places.map((p) => ({ p, d: m.dist(p, PLACES[key]) })).sort((a, b) => a.d - b.d)[0];

describe("learning the places from a month of samples", () => {
    const { samples } = month(7);
    const trainSet = samples.filter((s) => s.at < at(20 + 21, "00:00")), testSet = samples.filter((s) => s.at >= at(20 + 21, "00:00"));
    const model = m.train(trainSet, { tz: TZ });

    test("finds the places the person really visits, close to where they are, and not a one-off", () => {
        assert.equal(model.places.length, 4, JSON.stringify(model.places.map((p) => [p.visits, p.days])));
        for (const key of ["home", "office", "market", "class"]) assert.ok(nearest(model.places, key).d < 80, key + " " + nearest(model.places, key).d);
        assert.ok(!model.places.some((p) => m.dist(p, PLACES.cafe) < 300), "a one-off cafe visit is not a place");
    });

    test("each place has a Wi-Fi fingerprint of its own networks and a sensible radius", () => {
        const office = nearest(model.places, "office").p;
        const strong = office.fingerprint.filter((w) => w.f >= 0.8).map((w) => w.b);
        for (const b of ["o1", "o2", "o3"]) assert.ok(strong.includes(b), b);
        assert.ok(!office.fingerprint.some((w) => w.b.startsWith("h")), "no home network in the office");
        for (const p of model.places) assert.ok(p.radiusM >= 60 && p.radiusM <= 200, String(p.radiusM));
        assert.ok(nearest(model.places, "home").p.visits >= 20);
    });

    test("it recognises the place from GPS and Wi-Fi, from Wi-Fi alone and from GPS alone", () => {
        const office = nearest(model.places, "office").p, home = nearest(model.places, "home").p;
        const both = { lat: PLACES.office.lat + 0.0002, lon: PLACES.office.lon, acc: 40, wifi: [{ b: "o1", r: -46 }, { b: "o2", r: -50 }, { b: "o3", r: -55 }], conn: "o1" };
        assert.equal(m.recognise(model.places, both, 40).id, office.id);
        assert.equal(m.recognise(model.places, { wifi: both.wifi, conn: "o1" }, 40).id, office.id);                       // no GPS indoors
        assert.equal(m.recognise(model.places, { lat: both.lat, lon: both.lon, acc: 30, wifi: [] }, 40).id, office.id);   // no Wi-Fi in the open
        // the GPS says home, the Wi-Fi says office (the phone is in the car park at the office with a poor fix): Wi-Fi wins by being both
        assert.notEqual(m.recognise(model.places, { lat: PLACES.home.lat, lon: PLACES.home.lon, acc: 30, wifi: both.wifi, conn: "o1" }, 40).id, home.id);
        assert.equal(m.recognise(model.places, { lat: 28.70, lon: 77.30, acc: 20, wifi: [{ b: "x1", r: -60 }, { b: "x2", r: -70 }] }, 40).id, null);   // nowhere known
    });

    test("how often a network is heard matters more than how loud: the phone in a pocket (15 dB quieter) is still at the office", () => {
        const office = nearest(model.places, "office").p;
        const quiet = { lat: PLACES.office.lat, lon: PLACES.office.lon, acc: 40, wifi: [{ b: "o1", r: -61 }, { b: "o2", r: -65 }, { b: "o3", r: -70 }, { b: "o4", r: -74 }], conn: "o1" };
        const r = m.recognise(model.places, quiet, 40);
        assert.equal(r.id, office.id);
        assert.ok(r.conf >= 0.8, String(r.conf));
        // and the networks of ANOTHER place heard loudly do not make it that place
        const other = m.recognise(model.places, { lat: PLACES.office.lat, lon: PLACES.office.lon, acc: 40, wifi: [{ b: "h1", r: -45 }, { b: "h2", r: -50 }, { b: "h3", r: -55 }] }, 40);
        assert.notEqual(other.id, nearest(model.places, "home").p.id);
    });

    test("arrivals in the days it has not seen: right place, right time, nothing for a drive-past", () => {
        // the state carries on from the days before, as it does in real life (a phone is not "new" at midnight)
        const from = at(20 + 21, "00:00");
        const { events: all } = m.replay(model.places, samples.filter((s) => s.at >= at(20 + 19, "00:00")), { tz: TZ });
        const events = all.filter((e) => e.at >= from);
        const truth = month(7).truth.filter((t) => t.kind === "arrive" && t.at >= at(20 + 21, "00:00") && ["home", "office", "market", "class"].includes(t.place));
        const idOf = (key) => nearest(model.places, key).p.id;
        const arrivals = events.filter((e) => e.kind === "arrive");
        let hit = 0; const errs = [];
        for (const t of truth) {
            const e = arrivals.find((x) => x.placeId === idOf(t.place) && Math.abs(x.at - t.at) <= 15 * 60000);
            if (e) { hit++; errs.push(Math.abs(e.at - t.at) / 60000); }
        }
        const recall = hit / truth.length, precision = hit / arrivals.length;
        errs.sort((a, b) => a - b);
        assert.ok(recall >= 0.9, `recall ${recall} (${hit}/${truth.length})`);
        assert.ok(precision >= 0.9, `precision ${precision} (${hit}/${arrivals.length})`);
        assert.ok(errs[Math.floor(errs.length / 2)] <= 6, "median error " + errs[Math.floor(errs.length / 2)] + " min");
        // every Wednesday's drive home passes the market at about 45 m and never stops: no arrival there that was not real
        const marketId = idOf("market");
        const falseMarket = arrivals.filter((e) => e.placeId === marketId && !truth.some((t) => t.place === "market" && Math.abs(t.at - e.at) <= 15 * 60000));
        assert.equal(falseMarket.length, 0, "an arrival at the market that never happened");
    });

    test("the honest score: leave one day out, train on the rest, replay the day", () => {
        const cv = m.crossValidate(samples, { tz: TZ, full: m.train(samples, { tz: TZ }) });
        assert.ok(cv.overall.precision >= 0.9, JSON.stringify(cv.overall));
        assert.ok(cv.overall.recall >= 0.9, JSON.stringify(cv.overall));
        assert.ok(cv.overall.medianErrMin <= 6, JSON.stringify(cv.overall));
        assert.equal(cv.places.length, 4);
    });

    test("training again keeps each place's id and name", () => {
        const named = model.places.map((p, i) => ({ ...p, name: ["Home", "Office", "Market", "Tuition"][i] }));
        const again = m.train(samples, { tz: TZ, prior: named });
        for (const p of named) { const q = again.places.find((x) => x.id === p.id); assert.ok(q, p.name + " lost its id"); assert.equal(q.name, p.name); }
        assert.equal(again.places.length, 4);
    });

    test("a place is not formed from one bad day or from fast movement", () => {
        const one = m.train(samples.filter((s) => s.at < at(21, "00:00")), { tz: TZ });
        assert.equal(one.places.length, 0);                                                      // 2 days is not enough stays for most places and none for 2 days of 1 each
        const driving = Array.from({ length: 40 }, (_, i) => ({ at: at(20, "10:00") + i * 120000, lat: 28.6 + i * 0.001, lon: 77.2, acc: 10, speed: 9, act: "drive", wifi: [], conn: "" }));
        assert.equal(m.staysFrom(driving).length, 0);
    });
});

describe("stays", () => {
    const s = (min, lat, acc = 30) => ({ at: min * 60000, lat, lon: 77.2, acc, speed: 0, act: "still", wifi: [], conn: "" });
    test("one wild fix in the middle of a stay does not split it in two", () => {
        const list = [s(0, 28.6), s(10, 28.6001), s(20, 28.6), s(30, 28.6035, 110), s(40, 28.6001), s(50, 28.6), s(60, 28.6001)];       // 390 m off with a doubtful fix
        const stays = m.staysFrom(list);
        assert.equal(stays.length, 1);
        assert.equal(stays[0].to - stays[0].from, 60 * 60000);
    });
    test("a real move to somewhere else does end the stay", () => {
        const list = [s(0, 28.6), s(10, 28.6001), s(20, 28.6), s(30, 28.65, 20), s(40, 28.65), s(50, 28.6501), s(60, 28.65)];
        assert.equal(m.staysFrom(list).length, 2);
    });
});

describe("arriving and leaving: hysteresis", () => {
    const place = { id: "P", radiusM: 80, lat: 28.6, lon: 77.2 };
    const rec = (id, conf = 0.8, both = false) => ({ id, conf, both });
    const o = (t, extra = {}) => ({ at: t * 60000, speed: 0, act: "still", acc: 30, ...extra });

    test("one reading is not an arrival, two agreeing readings are, and the time is the first one", () => {
        let r = m.step(null, rec("P"), o(10), [place]);
        assert.deepEqual(r.events, []);
        r = m.step(r.state, rec("P"), o(14), [place]);
        assert.equal(r.events.length, 1);
        assert.equal(r.events[0].kind, "arrive");
        assert.equal(r.events[0].at, 10 * 60000);
    });

    test("a very sure reading with both GPS and Wi-Fi is enough, but not while driving", () => {
        assert.equal(m.step(null, rec("P", 0.95, true), o(1), [place]).events.length, 1);
        assert.equal(m.step(null, rec("P", 0.95, true), o(1, { speed: 9, act: "drive" }), [place]).events.length, 0);
        assert.equal(m.step(null, rec("P", 0.95, true), o(1, { act: "drive", speed: null }), [place]).events.length, 0);
    });

    test("a poor reading in between neither cancels an arrival nor starts a departure", () => {
        let r = m.step(null, rec("P"), o(10), [place]);
        r = m.step(r.state, rec(null), o(14, { acc: 110 }), [place]);               // a wild outlier
        r = m.step(r.state, rec("P"), o(20), [place]);
        assert.equal(r.events[0].kind, "arrive");
        assert.equal(r.events[0].at, 10 * 60000);
        const here = { cur: "P", since: 0, pend: null, away: null };
        r = m.step(here, rec(null), o(100, { acc: 110 }), [place]);
        r = m.step(r.state, rec(null), o(106, { acc: 110 }), [place]);
        assert.deepEqual(r.events, []);
    });

    test("a geofence wake with a good match arrives at once", () => {
        assert.equal(m.step(null, rec("P", 0.85), o(1, { geofence: true }), [place]).events.length, 1);
    });

    test("leaving needs two readings that no longer match, or a fix clearly outside, or driving off", () => {
        const here = { cur: "P", since: 0, pend: null, away: null };
        let r = m.step(here, rec(null), o(100), [place]);
        assert.deepEqual(r.events, []);
        r = m.step(r.state, rec(null), o(105), [place]);
        assert.equal(r.events[0].kind, "leave");
        assert.equal(r.events[0].at, 100 * 60000);
        assert.equal(r.events[0].stayMin, 100);
        assert.equal(m.step(here, { ...rec(null), curDist: 600 }, o(100), [place]).events[0].kind, "leave");
        assert.deepEqual(m.step(here, { ...rec(null), curDist: 600 }, o(100, { acc: 110 }), [place]).events, []);     // a wild outlier alone is not "left"
        assert.equal(m.step(here, rec(null), o(100, { speed: 9, act: "drive" }), [place]).events[0].kind, "leave");
        r = m.step(here, rec(null), o(100), [place]);
        r = m.step(r.state, rec("P"), o(103), [place]);                                           // a wobble: back again, nothing is said
        assert.deepEqual(r.events, []);
        assert.equal(r.state.cur, "P");
    });
});

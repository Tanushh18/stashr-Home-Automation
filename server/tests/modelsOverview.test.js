const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const ov = require("../utils/modelsOverview");

const NOW = Date.parse("2026-11-26T05:00:00Z");
const doc = {
    places: [
        { id: "off1", name: "Acme Ltd", address: "Sector 21, Noida", nameSource: "osm", lat: 28.5, lon: 77.3, radiusM: 90 },
        { id: "mkt1", name: "", address: "", lat: 28.6, lon: 77.2, radiusM: 70 }
    ],
    phones: { p1: { cur: "off1" } },
    routines: {
        p1: {
            off1: { visits: 22, days: 22, totalMin: 11000, avgMin: 500, lastAt: NOW - 3600_000, weekday: { days: 22, arrive: { at: 580, spread: 5 }, leave: { at: 1090, spread: 10 }, stayMin: 500 }, weekend: null },
            mkt1: { visits: 4, days: 4, totalMin: 180, avgMin: 45, lastAt: NOW - 3 * 86400000, weekday: null, weekend: null }
        },
        p2: {}
    }
};
const phones = [{ _id: "p1", person: "Tanush", name: "Tanush A38", lastSeen: new Date(NOW) }, { _id: "p2", name: "Mukta phone" }];

describe("places grouped by phone", () => {
    const groups = ov.groupByPhone(doc, phones);

    test("one group per phone, its places most visited first, with the routine in words", () => {
        assert.equal(groups.length, 2);
        assert.equal(groups[0].person, "Tanush");
        assert.deepEqual(groups[0].places.map((p) => p.id), ["off1", "mkt1"]);
        assert.equal(groups[0].places[0].usually, "weekdays 09:40 to 18:10");
        assert.equal(groups[0].places[0].here, true);
        assert.equal(groups[0].places[1].here, false);
        assert.deepEqual(groups[1].places, []);
        assert.equal(groups[1].person, "Mukta phone");
    });

    test("the Telegram text names each place, shows the address, and falls back to coordinates for an unnamed one", () => {
        const text = ov.placesText(groups, { now: NOW });
        assert.match(text, /Tanush<\/b> · 2 places/);
        assert.match(text, /Acme Ltd<\/b> <i>· Sector 21, Noida<\/i>/);
        assert.match(text, /22 visits on 22 days · usually 8 h · weekdays 09:40 to 18:10/);
        assert.match(text, /28\.6000, 77\.2000/);
        assert.match(text, /No place learned for this phone yet/);
        assert.match(ov.placesText(groups, { now: NOW, pending: true }), /after tonight's training/);
    });

    test("no phones paired", () => { assert.equal(ov.placesText([], {}), "No family phones are paired yet."); });
});

describe("what Stashr has learned, in words", () => {
    const status = {
        places: { places: 5, named: 3, samples: 14230, sinceDays: 21, trainedAt: NOW - 2 * 3600_000, recall: 0.92, precision: 0.88, nextPlace: 0.71 },
        routines: { count: 7, phones: 2, reliable: 4 },
        daily: { days: 9, needed: 4, ready: true, beatsNaive: 0.64 },
        habits: { people: 2 }, rooms: 0, trips: 31,
        use: { place_arrive: 6, place_leave: 5, auto_fired: 9, auto_agree: 7, auto_disagree: 1, plan_resting: 120, plan_stretch: 80, plan_added_sec: 144000 }
    };

    test("each model is a short block: ready or learning, how much data, how good", () => {
        const t = ov.statusText(status, NOW);
        assert.match(t, /Places<\/b> · ready/);
        assert.match(t, /5 places \(3 named\) from 14,230 saved points over 21 days/);
        assert.match(t, /arrivals found 92% · correct 88% · next place guessed 71%/);
        assert.match(t, /7 usual patterns across 2 phones; 4 firm enough to save battery/);
        assert.match(t, /9 finished days/);
        assert.match(t, /beats "same as yesterday" on 64%/);
        assert.match(t, /known for 2 people/);
        assert.match(t, /Rooms<\/b> · not trained/);
        assert.match(t, /every night at 03:00/);
        assert.match(t, /Is it really working\?<\/b> \(last 7 days\)/);
        assert.match(t, /agreed 7 of 8 \(88%\)/);
        assert.match(t, /8 am when something changed/);
    });

    test("a new account says it is still learning, and what it needs", () => {
        const t = ov.statusText({ places: { places: 0, named: 0, samples: 0, sinceDays: null, trainedAt: null }, routines: { count: 0, phones: 0, reliable: 0 }, daily: { days: 1, needed: 4, ready: false, beatsNaive: null }, habits: { people: 0 }, rooms: 0, trips: 0 }, NOW);
        assert.match(t, /Places<\/b> · still learning/);
        assert.match(t, /3 stays on 2 days/);
        assert.match(t, /Daily model<\/b> · learning/);
        assert.match(t, /needs 5 days that agree/);
        assert.match(t, /No decision has used a model yet/);
    });
});

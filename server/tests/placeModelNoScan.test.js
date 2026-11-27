const test = require("node:test");
const assert = require("node:assert/strict");
const model = require("../utils/placeModel");

// A place learned from scans, with a known network it connects to (1 hour of use at home).
const place = {
    id: "home", lat: 28.462857, lon: 76.99969, radiusM: 60, visits: 17, days: 3, hours: [],
    fingerprint: [{ b: "aaa", f: 0.95, r: -55, sd: 6 }, { b: "bbb", f: 0.9, r: -62, sd: 6 }, { b: "ccc", f: 0.7, r: -70, sd: 8 }],
    conn: [{ b: "homewifi", f: 0.8 }]
};
const here = { lat: 28.462857, lon: 76.99969, acc: 12, wifi: [], conn: "" };

test("a good GPS fix at the place with no Wi-Fi list still recognises the place", () => {
    const r = model.recognise([place], { ...here, conn: "" });
    assert.equal(r.id, "home");
});

test("connected to an UNKNOWN network with an empty scan list does not veto the GPS fix", () => {
    const r = model.recognise([place], { ...here, conn: "some-other-wifi" });
    assert.equal(r.id, "home", "an empty scan list says nothing about the place");
});

test("connected to the place's own network is recognised", () => {
    const r = model.recognise([place], { ...here, conn: "homewifi" });
    assert.equal(r.id, "home");
    assert.ok(r.conf >= 0.6);
});

test("a real scan that hears none of the place's networks still counts against it", () => {
    const far = { lat: 28.4635, lon: 76.99969, acc: 12, wifi: [{ b: "x1", r: -60 }, { b: "x2", r: -65 }, { b: "x3", r: -70 }], conn: "" };
    const near = model.scorePlace(place, { ...here, wifi: far.wifi });
    const clean = model.scorePlace(place, { ...here, wifi: [{ b: "aaa", r: -55 }, { b: "bbb", r: -62 }] });
    assert.ok(near.s < clean.s, "a scan of other networks scores lower than a scan of the place's networks");
});

test("a stay at the place with empty scans and a connection does not produce a false leave", () => {
    let state = null;
    const events = [];
    const t0 = Date.UTC(2026, 10, 26, 9, 30);
    for (let i = 0; i < 12; i++) {
        const obs = { ...here, at: t0 + i * 8 * 60000, speed: null, act: "still", conn: i % 3 === 0 ? "homewifi" : "some-other-wifi" };
        const rec = model.recognise([place], obs, 0);
        rec.curDist = 3;
        const r = model.step(state || { cur: "home", since: t0 - 3600000 }, rec, obs, [place]);
        state = r.state;
        events.push(...r.events);
    }
    assert.deepEqual(events, [], "no leave or arrive while the phone sits at the place");
});

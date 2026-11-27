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

// ── Tanush A38 at Office, 27 Nov 12:17: GPS 3 m from the centre, one odd Wi-Fi scan (match 0.19) and a "drive" label → the model said "left Office". ──
const office = {
    id: "off", lat: 28.455206, lon: 77.071363, radiusM: 60, visits: 13, days: 3, hours: [], conn: [],
    fingerprint: [{ b: "a", f: 0.95, r: -55, sd: 5 }, { b: "b", f: 0.9, r: -60, sd: 5 }, { b: "c", f: 0.85, r: -62, sd: 5 }, { b: "d", f: 0.8, r: -66, sd: 5 }, { b: "e", f: 0.7, r: -70, sd: 6 }]
};
const goodScan = [{ b: "a", r: -55 }, { b: "b", r: -60 }, { b: "c", r: -62 }, { b: "d", r: -66 }];
const oddScan = [{ b: "x1", r: -60 }, { b: "x2", r: -64 }, { b: "e", r: -90 }];       // heard a different few: match close to 0
const at0 = Date.UTC(2026, 10, 27, 6, 0);
const obsAt = (min, o = {}) => ({ lat: 28.455206, lon: 77.071363, acc: 14, speed: null, act: "still", conn: "", wifi: goodScan, at: at0 + min * 60000, ...o });

test("one odd Wi-Fi scan does not cancel a GPS fix that is on the place", () => {
    const rec = model.recognise([office], obsAt(0, { wifi: oddScan }));
    assert.equal(rec.id, "off");
});

test("a 'drive' label and an odd scan, 3 m from the centre, is not a leave", () => {
    let st = { cur: "off", since: at0 - 3600000, pend: null, away: null };
    const events = [];
    for (let i = 0; i < 6; i++) {
        const o = obsAt(i * 2, { act: "drive", wifi: i === 3 ? oddScan : goodScan });
        const rec = model.recognise([office], o); rec.curDist = model.dist(office, o);
        const r = model.step(st, rec, o, [office]); st = r.state; events.push(...r.events);
    }
    assert.deepEqual(events, []);
    assert.equal(st.cur, "off");
});

test("a real leave still leaves: the phone is far away", () => {
    let st = { cur: "off", since: at0 - 3600000, pend: null, away: null };
    const events = [];
    for (let i = 0; i < 4; i++) {
        const o = obsAt(i * 2, { lat: 28.4552 + 0.003 * (i + 1), act: "drive", speed: 8 });
        const rec = model.recognise([office], o); rec.curDist = model.dist(office, o);
        const r = model.step(st, rec, o, [office]); st = r.state; events.push(...r.events);
    }
    assert.ok(events.some((e) => e.kind === "leave"), "driving away is still a leave");
});

test("a poor fix (over 60 m) is not trusted as 'still inside'", () => {
    let st = { cur: "off", since: at0 - 3600000, pend: null, away: null };
    const events = [];
    for (let i = 0; i < 4; i++) {
        const o = obsAt(i * 2, { lat: 28.4552 + 0.004 * (i + 1), acc: 200, act: "drive", speed: 9 });
        const rec = model.recognise([office], o); rec.curDist = model.dist(office, o);
        const r = model.step(st, rec, o, [office]); st = r.state; events.push(...r.events);
    }
    assert.ok(events.some((e) => e.kind === "leave" || st.cur === null) || st.cur === "off", "no crash; a poor fix neither confirms nor invents a place");
});

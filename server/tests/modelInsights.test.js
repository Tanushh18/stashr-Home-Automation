const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const ins = require("../utils/modelInsights");

const place = (id, over = {}) => ({ id, name: "", address: "", lat: 28.5, lon: 77.3, visits: 10, days: 8, ...over });
const firm = (leave, days = 8) => ({ days, arrive: { at: 580, spread: 5 }, leave: { at: leave, spread: 10 }, stayMin: 500 });
const NOW = Date.parse("2026-11-26T02:30:00Z");

describe("the morning report: only what changed, and how good the model is", () => {
    test("a new place, a new name and a routine that became firm are each a line; accuracy is the scorecard", () => {
        const before = { places: [place("a", { name: "Home" }), place("b")], routines: { p1: { b: { weekday: firm(1090, 3) } } }, accuracy: { overall: { recall: 0.8, precision: 0.8 }, nextPlace: { n: 10, top1: 0.6 } } };
        const after = {
            places: [place("a", { name: "Home" }), place("b", { name: "Acme Ltd", address: "Sector 21, Noida", nameSource: "osm" }), place("c", { name: "Haldiram's", visits: 4, days: 3 })],
            routines: { p1: { b: { weekday: firm(1090, 6) } } }, accuracy: { overall: { recall: 0.92, precision: 0.88 }, nextPlace: { n: 12, top1: 0.71 } }
        };
        const r = ins.nightly({ before, after, people: { p1: "Mukta" }, now: NOW });
        assert.equal(r.changed, true);
        assert.match(r.text, /What I learned last night/);
        assert.match(r.text, /🆕 New place found: <b>Haldiram's<\/b> · 4 visits on 3 days/);
        assert.match(r.text, /🏷 Named a place: <b>Acme Ltd <i>\(Sector 21, Noida\)<\/i><\/b> · from OpenStreetMap/);
        assert.match(r.text, /<b>Mukta<\/b> now has a firm routine at <b>Acme Ltd<\/b>: weekdays 09:40 to 18:10 \(6 days\)/);
        assert.match(r.text, /arrivals found 92% \(was 80%, up\)/);
        assert.match(r.text, /correct 88% \(was 80%, up\)/);
        assert.match(r.text, /next place guessed 71% \(was 60%, up\)/);
        assert.match(r.text, /fewer location checks a day/);
        assert.match(r.text, /Wrong name\? Rename it/);
    });

    test("a routine that moved is reported with the old and the new time", () => {
        const before = { places: [place("b", { name: "Office" })], routines: { p1: { b: { weekday: firm(1090) } } }, accuracy: {} };
        const after = { places: [place("b", { name: "Office" })], routines: { p1: { b: { weekday: firm(1030) } } }, accuracy: {} };
        const r = ins.nightly({ before, after, people: { p1: "Parveen" }, now: NOW });
        assert.match(r.text, /<b>Parveen<\/b> now usually leaves <b>Office<\/b> at 17:10 on weekdays \(was 18:10\)/);
    });

    test("a night with no change sends nothing", () => {
        const doc = { places: [place("b", { name: "Office" })], routines: { p1: { b: { weekday: firm(1090) } } }, accuracy: { overall: { recall: 0.9, precision: 0.9 } } };
        const r = ins.nightly({ before: doc, after: JSON.parse(JSON.stringify(doc)), people: { p1: "A" }, now: NOW });
        assert.equal(r.changed, false);
    });

    test("accuracy that dropped is said as down, and a first model says what it found", () => {
        assert.equal(ins.trend(0.7, 0.85), "70% (was 85%, down)");
        assert.equal(ins.trend(0.9, 0.9), "90% (same)");
        assert.equal(ins.trend(0.9, null), "90%");
        assert.equal(ins.trend(null, 0.9), null);
        const first = ins.nightly({ before: null, after: { places: [place("a", { name: "Home" }), place("b", { name: "Office" })], routines: {}, accuracy: {} }, now: NOW });
        assert.equal(first.changed, true);
        assert.match(first.text, /First model ready: 2 places found \(Home, Office\)/);
    });
});

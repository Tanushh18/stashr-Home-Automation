const test = require("node:test");
const assert = require("node:assert/strict");
const lt = require("../utils/leaveTime");

const home = { lat: 28.4595, lon: 77.0266, radius: 200 };
const far = 0.01;                                   // about 1.1 km north
const T0 = Date.UTC(2026, 10, 26, 9, 0);            // 14:30 IST
const at = (min) => T0 + min * 60000;
const pt = (min, outside) => ({ lat: home.lat + (outside ? far : 0), lon: home.lon, at: at(min), acc: 5 });

test("a phone that kept its points offline gets the real time it came in", () => {
    // outside at 14:30, inside from 14:48 (the fixes were uploaded at 17:18)
    const pts = [pt(0, true), pt(10, true), pt(18, false), pt(30, false), pt(168, false)];
    const t = lt.arrivalTime(pts, home);
    assert.ok(t >= at(10) && t <= at(18), "the crossing is between the last outside and the first inside fix");
});

test("no arrival when the phone is outside at the end, or was never outside", () => {
    assert.equal(lt.arrivalTime([pt(0, false), pt(10, false)], home), null, "already home");
    assert.equal(lt.arrivalTime([pt(0, true), pt(10, true)], home), null, "still away");
});

test("the message says the real time, and when it was reported only if that is late", () => {
    const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
    const hint = { at: Date.UTC(2026, 10, 26, 9, 18) };
    const late = lt.arrivedMessage({ person: "Mukta", hint, now: Date.UTC(2026, 10, 26, 11, 48), hhmm });
    assert.equal(late, "🟢 Mukta reached home at 09:18 · reported 11:48");
    const now = lt.arrivedMessage({ person: "Mukta", hint: { at: Date.UTC(2026, 10, 26, 11, 47) }, now: Date.UTC(2026, 10, 26, 11, 48), hhmm });
    assert.equal(now, "🟢 Mukta reached home at 11:47");
    assert.equal(lt.arrivedMessage({ person: "Mukta", hint: null, now: 1, hhmm }), "🟢 Mukta reached home");
});

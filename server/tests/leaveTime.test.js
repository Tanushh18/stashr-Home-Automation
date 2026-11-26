const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const lt = require("../utils/leaveTime");

// Home is at 28.6139, 77.209 with a 200 m circle. north(m) is a point m metres north of it.
const spot = { lat: 28.6139, lon: 77.209, radius: 200 };
const north = (m) => 28.6139 + m / 111195;
const P = (m, at, acc = 20) => ({ lat: north(m), lon: 77.209, at, acc });
const T0 = 1_000_000;

describe("when the phone crossed the edge of home", () => {
    test("by where the edge lies between the last point inside and the first outside", () => {
        // inside at 100 m, outside at 700 m ten minutes later: the 200 m edge is a sixth of the way, so 100 seconds in
        const at = lt.departureTime([P(100, T0), P(700, T0 + 600_000)], spot);
        assert.ok(Math.abs(at - (T0 + 100_000)) < 2_000, `off by ${at - T0 - 100_000} ms`);
    });

    test("the points can come in any order", () => {
        const at = lt.departureTime([P(700, T0 + 600_000), P(100, T0)], spot);
        assert.ok(Math.abs(at - (T0 + 100_000)) < 2_000);
    });

    test("a phone that never left, or that is back home at the end, has no departure", () => {
        assert.equal(lt.departureTime([P(50, T0), P(80, T0 + 60_000)], spot), null);
        assert.equal(lt.departureTime([P(50, T0), P(900, T0 + 60_000), P(60, T0 + 120_000)], spot), null);
    });

    test("one point is not enough, and a spot that is not set gives nothing", () => {
        assert.equal(lt.departureTime([P(900, T0)], spot), null);
        assert.equal(lt.departureTime([P(50, T0), P(900, T0 + 1000)], {}), null);
    });

    test("left, came back, left again: the last departure counts", () => {
        const pts = [P(50, T0), P(900, T0 + 600_000), P(60, T0 + 1_200_000), P(100, T0 + 1_800_000), P(900, T0 + 2_400_000)];
        const at = lt.departureTime(pts, spot);
        assert.ok(at > T0 + 1_800_000 && at <= T0 + 2_400_000, String(at));
    });

    test("a fix that is just outside the circle but not sure (low accuracy) still counts as inside", () => {
        // 230 m away with 60 m of doubt could be inside; the next point at 900 m is the first one surely out
        const at = lt.departureTime([P(50, T0), P(230, T0 + 300_000, 60), P(900, T0 + 600_000)], spot);
        assert.ok(at >= T0 + 300_000, String(at));
    });
});

describe("how the 'left home' alert reads", () => {
    const hhmm = (ms) => "T" + Math.round(ms / 60_000);
    const NOW = 10_000_000;

    test("with the real time of leaving: 'left home at …', and when it was reported if that was later", () => {
        const text = lt.leftMessage({ person: "Papa", far: " (2 km away)", hint: { at: NOW - 40 * 60_000 }, seenAt: NOW - 90 * 60_000, now: NOW, hhmm });
        assert.equal(text, `⚪ Papa left home at ${hhmm(NOW - 40 * 60_000)} (2 km away) · reported ${hhmm(NOW)}`);
    });

    test("a leaving that is reported at once does not repeat the time", () => {
        const text = lt.leftMessage({ person: "Papa", far: "", hint: { at: NOW - 60_000 }, now: NOW, hhmm });
        assert.equal(text, `⚪ Papa left home at ${hhmm(NOW - 60_000)}`);
    });

    test("without it: the old wording, with last seen at home after a long silence", () => {
        assert.equal(lt.leftMessage({ person: "Papa", far: " (3 km away)", seenAt: NOW - 10 * 60_000, now: NOW, hhmm }), "⚪ Papa left home (3 km away)");
        assert.match(lt.leftMessage({ person: "Papa", seenAt: NOW - 60 * 60_000, now: NOW, hhmm }), /last seen at home T\d+, may have left earlier/);
    });

    test("a hint more than a day old is ignored", () => {
        assert.equal(lt.leftMessage({ person: "Papa", hint: { at: NOW - 25 * 3600_000 }, now: NOW, hhmm }), "⚪ Papa left home");
    });
});

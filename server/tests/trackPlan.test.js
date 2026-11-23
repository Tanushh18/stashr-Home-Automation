const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const t = require("../utils/trackPlan");

describe("the next look at the location", () => {
    test("speed is smoothed with an exponentially weighted average", () => {
        assert.equal(t.ewma(null, 8), 8);
        assert.equal(t.ewma(4, 8), 6);
        assert.equal(t.ewma(4, 8, 0.25), 5);
    });

    test("far from every place a driver sleeps about as long as the drive to the edge takes, with a cheap network fix", () => {
        const p = t.plan({ edge: 5000, speed: 12, act: "drive" });
        assert.equal(p.method, "net");
        assert.equal(p.kind, "moving");
        // (5000 - 150 m network error) / (12 m/s x 1.3 margin) = 311 s
        assert.ok(Math.abs(p.sec - 311) <= 2, String(p.sec));
    });

    test("a walker far away sleeps longer than the same distance would give a driver, never past ten minutes", () => {
        const walk = t.plan({ edge: 600, speed: 1.4, act: "walk" });
        const drive = t.plan({ edge: 600, speed: 12, act: "drive" });
        assert.ok(walk.sec > drive.sec);
        assert.equal(t.plan({ edge: 50000, speed: 1.4, act: "walk" }).sec, t.MAX_MOVING_SEC);
    });

    test("close to the edge only GPS is accurate enough, and the checks come often", () => {
        const near = t.plan({ edge: 120, speed: 10, act: "drive" });          // closer than a network fix can tell apart
        assert.equal(near.method, "gps");
        assert.equal(t.plan({ edge: 1200, speed: 10, act: "drive" }).method, "net");
        assert.ok(near.sec >= t.MIN_SEC && near.sec < 60, String(near.sec));
        // a network fix would be right 170 m out only for a couple of seconds; the minimum interval is longer than that, so GPS is the one to use
        assert.equal(t.plan({ edge: 320, speed: 10, act: "drive" }).method, "gps");
        assert.equal(t.plan({ edge: 0, speed: 10, act: "drive" }).sec, t.MIN_SEC);        // at the edge: as often as allowed
        assert.equal(t.plan({ edge: 10, speed: 10, act: "drive" }).method, "gps");
    });

    test("the method is the one with the least energy per second it buys", () => {
        // 800 m: network (slack 650 m, 0.35 J) beats GPS (slack 785 m, 3.4 J) by far
        const p = t.plan({ edge: 800, speed: 5, act: "bike" });
        assert.equal(p.method, "net");
        const gpsCost = t.ENERGY.gps / ((800 - t.ERR.gps) / p.v), netCost = t.ENERGY.net / ((800 - t.ERR.net) / p.v);
        assert.ok(netCost < gpsCost);
    });

    test("a slow sample cannot put a moving phone to sleep for too long: the activity sets a floor", () => {
        const slow = t.plan({ edge: 3000, speed: 0.1, act: "drive" });         // a red light
        const fast = t.plan({ edge: 3000, speed: 10, act: "drive" });
        assert.ok(slow.sec <= fast.sec * 1.4, `${slow.sec} vs ${fast.sec}`);
        assert.ok(slow.v >= 10);
    });

    test("the speed cannot exceed what the way of travel allows", () => {
        assert.ok(t.plan({ edge: 3000, speed: 90, act: "walk" }).v <= 2.5);       // a bad speed reading
        assert.equal(t.plan({ edge: 3000, speed: NaN, act: "walk" }).v, 1.4);
        assert.equal(t.plan({ edge: 3000, speed: undefined, act: "" }).kind, "moving");
    });

    test("resting at a known place needs no check until the phone moves; a low battery waits longer when moving", () => {
        const r = t.plan({ edge: 0, speed: 0, act: "still", resting: true });
        assert.equal(r.kind, "resting");
        assert.equal(r.sec, t.MAX_RESTING_SEC);
        const normal = t.plan({ edge: 2000, speed: 8, act: "drive", battery: 70 });
        const low = t.plan({ edge: 2000, speed: 8, act: "drive", battery: 15 });
        assert.ok(low.sec > normal.sec && low.sec <= normal.sec * 2);
        // the stretch is steady, not a step: 40 % waits a little longer than 70 %, 10 % the longest
        const at = (b) => t.plan({ edge: 2000, speed: 8, act: "drive", battery: b }).sec;
        assert.equal(at(80), at(50));
        assert.ok(at(40) > at(50) && at(25) > at(40) && at(10) >= at(25));
        assert.ok(at(10) <= at(80) * 2.01);
    });

    test("the distance to the edge of the nearest place", () => {
        const d = (a, b) => Math.abs(a.x - b.x);
        assert.equal(t.edgeDistance({ x: 1000 }, [{ x: 0, radiusM: 100 }, { x: 5000, radiusM: 100 }], d), 900);
        assert.equal(t.edgeDistance({ x: 50 }, [{ x: 0, radiusM: 100 }], d), 0);         // inside
        assert.equal(t.edgeDistance({ x: 50 }, [], d), Infinity);
    });
});

const { describe, test } = require("node:test");
const expect = require("./expect");
const m = require("../utils/etaModel");

describe("arrival time model", () => {
    test("23 km can never be 10 minutes: no car does a 23+ km road in that", () => {
        // The old rule said 10 min for 23 km whenever it used a stale, fast sample. The ceiling is 120 km/h on long roads.
        const e = m.estimate({ straightM: 23000, route: null, obs: { v: 60, sec: 600 }, factor: 1.2, gpsSpeed: 40 });
        expect(e.sec >= (23000 * 1.3) / 33).toBe(true);
        expect(Math.round(e.sec / 60) >= 17).toBe(true);        // a believed speed is also held under 85% of the ceiling
        const r = m.estimate({ straightM: 23000, route: { seconds: 300, meters: 25000 }, obs: null, factor: 1.2 });
        expect(r.sec >= 25000 / 33).toBe(true);
    });

    test("the routing time is multiplied by the congestion factor; live traffic only by 1.05", () => {
        expect(m.estimate({ straightM: 9000, route: { seconds: 1000, meters: 11000 }, obs: null, factor: 1.2 }).sec).toBe(1200);
        expect(m.estimate({ straightM: 9000, route: { seconds: 1000, meters: 11000, traffic: true }, obs: null, factor: 1.6 }).sec).toBe(1050);
    });

    test("without routing, the line is made longer by a detour and driven at a typical speed for that distance", () => {
        const short = m.estimate({ straightM: 2000, route: null, obs: null, factor: 1.2 });
        expect(short.meters).toBe(2700);
        expect(short.sec).toBe(386);                                   // 2.7 km at 25 km/h
        const far = m.estimate({ straightM: 30000, route: null, obs: null, factor: 1.2 });
        expect(Math.round(far.sec / 60)).toBe(41);                     // 39 km at 58 km/h
    });

    test("what the phone really did counts, more the longer it has been going, and is never believed beyond what a car can do", () => {
        const hist = [{ t: 0, d: 9000 }, { t: 300_000, d: 7500 }];       // 1.5 km straight in 5 minutes
        const obs = m.observed(hist, 300_000);
        expect(Math.round(obs.v * 10) / 10).toBe(6.8);                   // x1.35 detour: 24 km/h
        const slow = m.estimate({ straightM: 7500, route: { seconds: 800, meters: 10000 }, obs, factor: 1.2 });
        expect(slow.sec > 960).toBe(true);                               // slower than the routing x factor says: stuck in traffic
        expect(m.observed([{ t: 0, d: 9000 }, { t: 60_000, d: 8000 }], 60_000)).toBe(null);   // under 2 minutes of history
        expect(m.observed([{ t: 0, d: 9000 }, { t: 300_000, d: 8900 }], 300_000)).toBe(null); // not getting closer
        const wild = m.observed([{ t: 0, d: 9000 }, { t: 120_000, d: 3000 }], 120_000);          // 6 km in 2 minutes: a GPS jump
        expect(m.estimate({ straightM: 3000, route: null, obs: wild, factor: 1.2 }).sec >= (3000 * 1.35) / 17 - 1).toBe(true);
    });

    test("a trip stuck in traffic is noticed from the road itself, not guessed", () => {
        // 10 minutes of driving brought the routing's free-flow time of what is left from 2000 s to 1600 s: 400 s of road in 600 s, 1.5 times slower than the map
        const hist = [{ t: 0, d: 12000, rs: 2000 }, { t: 600_000, d: 9500, rs: 1600 }];
        const c = m.congestion(hist, 600_000);
        expect(c.c).toBe(1.5);
        expect(m.congestion([{ t: 0, d: 12000, rs: 2000 }, { t: 600_000, d: 7000, rs: 1200 }], 600_000).c).toBe(0.9);   // faster than the map: held at 0.9
        const jam = m.congestion([{ t: 0, d: 12000, rs: 2000 }, { t: 600_000, d: 11000, rs: 1800 }], 600_000);
        expect(Math.round(jam.c * 10) / 10).toBe(3);                    // moved 200 s of road in 600 s: capped at 3
        const eta = m.estimate({ straightM: 7000, route: { seconds: 1600, meters: 11000 }, obs: null, cong: c, factor: 1.2 });
        expect(eta.sec).toBe(Math.round(1600 * (0.15 * 1.2 + 0.85 * 1.5)));   // the trip itself is trusted at 85% after 10 minutes
        expect(m.congestion([{ t: 0, d: 12000, rs: 2000 }, { t: 60_000, d: 11800, rs: 1950 }], 60_000)).toBe(null);   // too little to tell
    });

    test("the shown minutes count down between fixes, never below 1, and are marked old after 15 minutes", () => {
        expect(m.remaining(1200, 0, 0)).toEqual({ minutes: 20, old: false });
        expect(m.remaining(1200, 0, 5 * 60_000)).toEqual({ minutes: 15, old: false });
        expect(m.remaining(1200, 0, 30 * 60_000)).toEqual({ minutes: 1, old: true });
        expect(m.remaining(NaN, 0, 0).minutes).toBe(null);
    });

    test("trips teach the congestion factor, gently, inside a sane range", () => {
        let c = m.learn(null, 1000, 1500);
        expect(c.n).toBe(1);
        expect(c.ratio).toBe(1.35);                                      // (1.2 + 1.5) / 2
        c = m.learn(c, 1000, 1500);
        expect(c.ratio).toBe(1.388);
        expect(m.learn(c, 1000, 9000).ratio <= 1.7).toBe(true);          // one awful trip does not wreck it
        expect(m.learn(c, 100, 5000)).toEqual(c);                         // tiny predictions and tiny trips are ignored
    });

    test("when to look again: close in every minute, far away rarely, and never a fixed clock", () => {
        expect(m.nextCheckSec({ state: "coming", distanceM: 2000, etaSec: 300 })).toBe(60);
        expect(m.nextCheckSec({ state: "coming", distanceM: 15000, etaSec: 2400 })).toBe(480);
        expect(m.nextCheckSec({ state: "coming", distanceM: 30000, etaSec: 4800 })).toBe(600);
        expect(m.nextCheckSec({ state: "away", distanceM: 4000 })).toBe(300);                   // near: look every 5 min
        expect(m.nextCheckSec({ state: "away", distanceM: 9600 })).toBe(600);
        expect(m.nextCheckSec({ state: "away", distanceM: 41000 })).toBe(729);
        expect(m.nextCheckSec({ state: "away", distanceM: 200000 })).toBe(1500);
        expect(m.nextCheckSec({ state: "away", distanceM: 9600, still: 5 })).toBe(1200);        // parked at the office: half as often
        expect(m.nextCheckSec({ state: "home" })).toBe(600);
        expect(m.nextCheckSec({ state: "home", still: 4 })).toBe(1200);
        expect(m.nextCheckSec({ state: "unset" })).toBe(900);
    });

    test("a fix is asked for right at the next 'arriving in N minutes' notice", () => {
        expect(m.nextCheckSec({ state: "coming", distanceM: 10000, etaSec: 960 })).toBe(90);          // 16 min left: the 15-minute notice is a minute away
        expect(m.nextCheckSec({ state: "coming", distanceM: 15000, etaSec: 2400 })).toBe(480);        // far from any notice: the normal fifth
    });
    test("asleep at home nobody moving: the safety net is every half hour; awake it is not", () => {
        expect(m.nextCheckSec({ state: "home", still: 5, night: true })).toBe(1800);
        expect(m.nextCheckSec({ state: "home", still: 5, night: false })).toBe(1200);
        expect(m.nextCheckSec({ state: "home", still: 0, night: true })).toBe(600);
    });
    test("drive, walk and bike are summed up apart", () => {
        const rows = [{ errMin: 1, rel: 0.1, mode: "drive" }, { errMin: -3, rel: -0.5, mode: "walk" }, { errMin: 2, rel: 0.1 }];
        const by = m.summarizeByMode(rows);
        expect(by.drive.n).toBe(2); expect(by.walk.n).toBe(1); expect(by.bike).toBe(undefined);
    });
});

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const r = require("../utils/placeRoutine");

const TZ = "Asia/Kolkata";
// A moment on a date at hh:mm India time.
const at = (date, hh, mm) => { const [y, m, d] = date.split("-").map(Number); return Date.UTC(y, m - 1, d, hh, mm) - 330 * 60000; };
const stay = (date, from, to, phone = "p1", place = "office") => ({ phone, place, from: at(date, ...from), to: at(date, ...to) });

describe("routines: when each phone usually arrives and leaves each place", () => {
    // Mon 2 Nov 2026 … Fri 6 Nov, Mon 9 Nov: six weekdays at the office; two weekend days at the market
    const weekdays = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"];
    const stays = [
        ...weekdays.map((d, i) => stay(d, [9, 40 + (i % 2) * 5], [18, 10 + (i % 3) * 5])),
        stay("2026-11-07", [11, 0], [12, 0], "p1", "market"), stay("2026-11-08", [11, 30], [12, 10], "p1", "market")
    ];
    const routines = r.routinesFor(stays, TZ);

    test("weekday arrive and leave times are the usual ones, with the spread", () => {
        const w = routines.p1.office.weekday;
        assert.equal(w.days, 6);
        assert.ok(Math.abs(w.arrive.at - (9 * 60 + 42)) <= 4, String(w.arrive.at));
        assert.ok(Math.abs(w.leave.at - (18 * 60 + 15)) <= 5, String(w.leave.at));
        assert.ok(w.arrive.spread <= 5 && w.leave.spread <= 7);
        assert.ok(w.stayMin > 8 * 60);
        assert.equal(routines.p1.office.weekend, null);               // never visited on a weekend
        assert.equal(routines.p1.office.visits, 6);
    });

    test("two weekend visits are not yet a routine, but they are counted", () => {
        assert.equal(routines.p1.market.weekend, null);
        assert.equal(routines.p1.market.visits, 2);
        assert.equal(routines.p1.market.days, 2);
    });

    test("each phone has its own routine", () => {
        const two = r.routinesFor([...stays, ...weekdays.map((d) => stay(d, [8, 0], [16, 0], "p2", "office"))], TZ);
        assert.ok(two.p2.office.weekday.leave.at < two.p1.office.weekday.leave.at);
    });

    test("the first arrival and the last leave of a day count, not a trip out in between", () => {
        const withLunch = weekdays.flatMap((d) => [stay(d, [9, 40], [13, 0]), stay(d, [14, 0], [18, 10])]);
        const w = r.routinesFor(withLunch, TZ).p1.office.weekday;
        assert.ok(Math.abs(w.arrive.at - (9 * 60 + 40)) <= 1);
        assert.ok(Math.abs(w.leave.at - (18 * 60 + 10)) <= 1);
        assert.equal(w.days, 6);
    });

    test("it reads as words", () => {
        assert.equal(r.routineText(routines.p1.office), "weekdays 09:43 to 18:15");
    });
});

describe("how long a resting phone may sleep", () => {
    const routine = { weekday: { days: 8, arrive: { at: 580, spread: 5 }, leave: { at: 1090, spread: 15 }, stayMin: 500 }, weekend: null };
    const TUE = (hh, mm) => at("2026-11-10", hh, mm);          // a Tuesday

    test("mid-day, long before the usual leave time: up to an hour", () => {
        const s = r.restSleepSec(routine, TUE(11, 0), TZ);
        assert.equal(s.sec, 3600);
    });

    test("as the leave window nears it is shorter, then the normal plan applies inside it", () => {
        assert.equal(r.restSleepSec(routine, TUE(17, 0), TZ).sec, 1800);      // 17:40 is when the window opens: 30 minutes to go, minus the margin
        assert.equal(r.restSleepSec(routine, TUE(17, 20), TZ), null);          // too close: the normal checks
        assert.equal(r.restSleepSec(routine, TUE(18, 5), TZ), null);           // inside the window
    });

    test("no routine, too few days, or a weekend without one: nothing", () => {
        assert.equal(r.restSleepSec(null, TUE(11, 0), TZ), null);
        assert.equal(r.restSleepSec({ ...routine, weekday: { ...routine.weekday, days: 4 } }, TUE(11, 0), TZ), null);
        assert.equal(r.restSleepSec(routine, at("2026-11-14", 11, 0), TZ), null);   // a Saturday
    });
});

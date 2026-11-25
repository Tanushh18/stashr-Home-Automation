const { describe, test } = require("node:test");
const expect = require("./expect");
const dm = require("../utils/dailyModel");

const homeSpot = { lat: 28.6139, lon: 77.209, radius: 200 };
const north = (m) => 28.6139 + m / 111195;
const day = (d) => Date.parse(`${d}T00:00:00+05:30`);
const at = (d, h, m = 0) => day(d) + (h * 60 + m) * 60_000;
const s = (ms, meters, extra = {}) => ({ at: ms, lat: north(meters), lon: 77.209, acc: 20, act: "still", ...extra });

describe("one phone, one day", () => {
    test("time away, driving, distance and the longest quiet", () => {
        const D = "2026-11-24", from = day(D), until = day(D) + 86400000;
        const list = [s(at(D, 6, 0), 20), s(at(D, 6, 20), 20), s(at(D, 7, 40), 3000, { act: "drive" }), s(at(D, 7, 50), 6000, { act: "drive" }), s(at(D, 8, 0), 6010), s(at(D, 18, 0), 6010)];
        const r = dm.phoneDay(list, { from, until, homeSpot });
        expect(r.reports).toBe(6);
        expect(r.km).toBe(3);                                       // only the 07:40 -> 07:50 leg: the 80-minute leg before it is too long to know the way, the rest is noise
        expect(r.driveMin).toBe(20);                                // two drive reports of 10 minutes each
        expect(r.awayMin > 0).toBe(true);
        expect(r.silentMaxMin).toBe(10 * 60);                       // 08:00 -> 18:00 with nothing is the longest quiet of the day
    });

    test("a day with no report is one long quiet", () => {
        const D = "2026-11-24";
        const r = dm.phoneDay([], { from: day(D), until: day(D) + 86400000, homeSpot });
        expect(r.reports).toBe(0);
        expect(r.silentMaxMin).toBe(16 * 60);                       // the waking hours (06:00 to 22:00), not the night
    });

    test("movement smaller than the fix's own doubt is noise, and 'still here' rows add no distance", () => {
        const D = "2026-11-24";
        const list = [s(at(D, 9, 0), 0, { acc: 100 }), s(at(D, 9, 5), 90, { acc: 100 }), s(at(D, 9, 10), 1000, { same: true })];
        expect(dm.phoneDay(list, { from: day(D), until: day(D) + 86400000, homeSpot }).km).toBe(0);
    });
});

describe("the row of a day", () => {
    test("one key per phone number; a phone with no reports and a missing source are left out, not zero", () => {
        const D = "2026-11-24";
        const row = dm.dayRow({ phones: { Mukta: [s(at(D, 9, 0), 20)], "Tanush A38": [] }, events: { arrivals: 2, leaves: 2, events: 9, camera: 0, newDevices: 1 }, tvMinutes: 95, speeds: [40, 50], telegram: { total: 12, failed: 1 } }, { from: day(D), until: day(D) + 86400000, homeSpot });
        expect(row["phone|Mukta|reports"]).toBe(1);
        expect(Object.keys(row).some((k) => k.includes("Tanush"))).toBe(false);
        expect(row["home|arrivals"]).toBe(2);
        expect(row["tv|minutes"]).toBe(95);
        expect(row["net|downMbps"]).toBe(45);
        expect(row["money|tx"]).toBe(undefined);
    });
});

// Eight past days (Mon 2026-11-09 ... ) of a person who travels about 10 km and is quiet for about 45 minutes at most.
const dates = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19"];
const rows = dates.map((date, i) => ({ date, metrics: { "phone|Mukta|km": 9 + (i % 3), "phone|Mukta|silentMaxMin": 40 + (i % 4) * 5, "tv|minutes": 100 + (i % 2) * 10, "net|downMbps": 48 + (i % 3) } }));

describe("baselines, unusual days and accuracy", () => {
    test("a baseline needs enough days; weekday and weekend are apart", () => {
        const b = dm.baselines(rows);
        expect(b["phone|Mukta|km"].weekday.n).toBe(9);
        expect(b["phone|Mukta|km"].weekend).toBe(null);             // no weekend day yet: it falls back to all days
        expect(dm.baselines(rows.slice(0, 3))["tv|minutes"]).toBe(undefined);
    });

    test("an unusually long quiet is flagged, in words, biggest first", () => {
        const b = dm.baselines(rows);
        const found = dm.compare({ "phone|Mukta|silentMaxMin": 175, "phone|Mukta|km": 10, "tv|minutes": 105 }, b, "2026-11-25");
        expect(found).toHaveLength(1);
        expect(found[0].metric).toBe("phone|Mukta|silentMaxMin");
        expect(found[0].direction).toBe("high");
        expect(found[0].text).toMatch(/^Mukta: longest quiet in the daytime: 175 min, usually about [\d.]+ min$/);
    });

    test("an ordinary day flags nothing, and a constant metric does not call a small change unusual", () => {
        const b = dm.baselines(rows);
        expect(dm.compare({ "phone|Mukta|km": 10, "tv|minutes": 105, "net|downMbps": 49 }, b, "2026-11-25")).toHaveLength(0);
        const flat = dm.baselines(dates.map((date) => ({ date, metrics: { "home|arrivals": 3 } })));
        expect(dm.compare({ "home|arrivals": 4 }, flat, "2026-11-25")).toHaveLength(0);
    });

    test("during the day 'less than usual' is not news for totals, but slow internet is", () => {
        const b = dm.baselines(rows);
        expect(dm.compare({ "phone|Mukta|km": 0 }, b, "2026-11-25", { partial: true })).toHaveLength(0);
        expect(dm.compare({ "phone|Mukta|km": 0 }, b, "2026-11-25", { partial: false })).toHaveLength(0);   // km: only "more than usual" is a flag
        const slow = dm.compare({ "net|downMbps": 4 }, b, "2026-11-25", { partial: true });
        expect(slow).toHaveLength(1);
        expect(slow[0].direction).toBe("low");
    });

    test("the accuracy check predicts each day from the days before it and compares with 'same as yesterday'", () => {
        const noisy = dates.map((date, i) => ({ date, metrics: { "tv|minutes": 100 + (i % 2 === 0 ? 40 : -40) } }));   // yesterday is a bad guess for a zig-zag
        const r = dm.backtest(noisy);
        expect(r.days).toBe(9);
        expect(r.metrics).toHaveLength(1);
        expect(r.metrics[0].mae < r.metrics[0].naiveMae).toBe(true);
        expect(r.metrics[0].skill > 0).toBe(true);
        expect(r.beatsNaive).toBe(1);
        expect(dm.backtest(rows.slice(0, 4)).metrics).toHaveLength(0);                                                  // too few days: nothing is claimed
    });

    test("the best predictor is chosen per metric: a trend follows the recent days, a plain level uses the usual", () => {
        const ds = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17"];
        const rising = ds.map((date, i) => ({ date, v: 100 + i * 10 }));                    // climbs 10 a day: yesterday and the last week beat the all-time median
        const level = ds.map((date, i) => ({ date, v: 100 + (i % 3) - 1 }));                // sits around 100
        const t = dm.choosePredictor(rising);
        expect(t.pick === "recent" || t.pick === "last").toBe(true);
        expect(dm.choosePredictor(level).pick).toBe("class");
        expect(dm.choosePredictor(rising.slice(0, 6))).toBe(null);                          // too few days: no choice is made
    });

    test("a steady climb is not 'unusual', a jump after it is", () => {
        const ds = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17"];
        const rows2 = ds.map((date, i) => ({ date, metrics: { "tv|minutes": 100 + i * 10 } }));       // 100 ... 210
        const b = dm.baselines(rows2);
        expect(dm.compare({ "tv|minutes": 225 }, b, "2026-11-18")).toHaveLength(0);                    // the next step of the climb
        const jump = dm.compare({ "tv|minutes": 600 }, b, "2026-11-18");
        expect(jump).toHaveLength(1);
        expect(jump[0].direction).toBe("high");
    });

    test("the Telegram text: phones first, then what is unusual, or that it is still learning", () => {
        const phones = [{ sentence: "Mukta is at Home, standing still, battery 67%." }];
        expect(dm.todayText({ date: "2026-11-25", phones, unusual: [], days: 2, ready: false })).toBe("📊 Today (2026-11-25)\n\n• Mukta is at Home, standing still, battery 67%.\n\nStill learning your usual days (2 of 4 needed).");
        expect(dm.todayText({ date: "2026-11-25", phones, unusual: [{ text: "Mukta: longest quiet in the daytime: 175 min, usually about 45 min" }], days: 9, ready: true })).toMatch(/Unusual so far:\n• Mukta: longest quiet in the daytime: 175 min/);
        expect(dm.todayText({ date: "2026-11-25", phones: [], unusual: [], days: 9, ready: true })).toMatch(/Nothing unusual so far\./);
    });
});

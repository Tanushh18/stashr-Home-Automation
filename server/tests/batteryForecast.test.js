const test = require("node:test");
const assert = require("node:assert/strict");
const bf = require("../utils/batteryForecast");

const H = 3600 * 1000;
const now = Date.UTC(2026, 10, 26, 12);

test("a steady 4% an hour drain is found and the time to 10% is worked out", () => {
    const pts = [];
    for (let i = 0; i <= 10; i++) pts.push({ at: now - (10 - i) * H, battery: 80 - 4 * i, charging: false });
    const f = bf.forecast(pts, now);
    assert.equal(f.rate, 4);
    assert.equal(f.hoursToLow, Math.round(((40 - 10) / 4) * 10) / 10);
    assert.match(bf.text(f), /drains about 4 % an hour; about 7.5 h to 10 %/);
});

test("charging time and long gaps do not count", () => {
    const pts = [
        { at: now - 5 * H, battery: 50, charging: true }, { at: now - 4 * H, battery: 90, charging: true },
        { at: now - 2 * H, battery: 80, charging: false }, { at: now - 1 * H, battery: 76, charging: false }
    ];
    const f = bf.forecast(pts, now);
    assert.equal(f.rate, null);
    assert.equal(f.why, "needs more time off the charger");
});

test("a phone on the charger gets no time-to-low", () => {
    const pts = [];
    for (let i = 0; i <= 10; i++) pts.push({ at: now - (10 - i) * H, battery: 80 - 4 * i, charging: i === 10 });
    const f = bf.forecast(pts, now);
    assert.equal(f.hoursToLow, null);
    assert.equal(f.why, "charging now");
});

test("text for an empty history is empty", () => {
    assert.equal(bf.text(bf.forecast([], now)), "battery: needs more time off the charger");
});

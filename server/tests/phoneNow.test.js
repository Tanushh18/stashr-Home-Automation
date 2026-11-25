const { describe, test } = require("node:test");
const expect = require("./expect");
const { phoneNow } = require("../utils/phoneNow");

const homeSpot = { lat: 28.6139, lon: 77.209, radius: 200 };
const north = (m) => 28.6139 + m / 111195;
const now = Date.parse("2026-11-25T11:00:00+05:30");
const phone = (over = {}, loc = {}) => ({ person: "Mukta", name: "Mukta", lastSeen: new Date(now - 60_000), status: { battery: { pct: 67, charging: false }, wifi: false, location: { lat: north(5000), lon: 77.209, acc: 30, at: now - 60_000, act: "drive", speed: 12, ...loc } }, ...over });
const office = { name: "Office", lat: north(3700), lon: 77.209, radiusM: 80 };

describe("where each phone is and what it is doing", () => {
    test("at home: named Home, with what it is doing and its battery", () => {
        const r = phoneNow({ phone: phone({}, { lat: north(20), act: "still", speed: 0 }), homeSpot, places: [], now });
        expect(r.state).toBe("home");
        expect(r.place).toBe("Home");
        expect(r.doing).toBe("still");
        expect(r.fresh).toBe(true);
        expect(r.sentence).toBe("Mukta is at Home, standing still, battery 67%.");
    });

    test("at a learned place (Office): the place's name, not just a distance", () => {
        const r = phoneNow({ phone: phone({}, { lat: north(3710), act: "still", speed: 0 }), homeSpot, places: [office], now });
        expect(r.state).toBe("place");
        expect(r.place).toBe("Office");
        expect(r.distanceKm).toBe(3.7);
        expect(r.sentence).toMatch(/^Mukta is at Office, standing still/);
    });

    test("away on the road: distance from home and driving", () => {
        const r = phoneNow({ phone: phone({}, { lat: north(7200), act: "drive" }), homeSpot, places: [office], now });
        expect(r.state).toBe("away");
        expect(r.place).toBe(null);
        expect(r.sentence).toBe("Mukta is 7.2 km from home, driving, battery 67%.");
    });

    test("an old position is said as the past, and a quiet phone says how long it has been quiet", () => {
        const old = phone({ lastSeen: new Date(now - 3 * 3600_000) }, { lat: north(20), act: "still", at: now - 3 * 3600_000 });
        const r = phoneNow({ phone: old, homeSpot, places: [], now });
        expect(r.fresh).toBe(false);
        expect(r.silentMin).toBe(180);
        expect(r.sentence).toMatch(/^Mukta was at Home, standing still 3 h ago; the phone has been quiet for 3 h \(last report 08:00\), battery 67%\.$/);
    });

    test("a rough fix is flagged; no fix and a paused phone are said plainly", () => {
        expect(phoneNow({ phone: phone({}, { acc: 900 }), homeSpot, places: [], now }).sentence).toMatch(/rough location/);
        expect(phoneNow({ phone: { person: "Papa", status: {} }, homeSpot, places: [], now }).sentence).toBe("Papa: no location yet.");
        expect(phoneNow({ phone: { person: "Tanush", syncPaused: true, status: {} }, homeSpot, places: [], now }).sentence).toBe("Tanush: location sharing is switched off.");
    });

    test("speed alone says moving when the phone gives no activity; a charging phone says so", () => {
        const r = phoneNow({ phone: phone({ status: { battery: { pct: 20, charging: true }, location: { lat: north(900), lon: 77.209, acc: 20, at: now - 1000, speed: 8 } } }), homeSpot, places: [], now });
        expect(r.doing).toBe("moving");
        expect(r.sentence).toBe("Mukta is 0.9 km from home, moving (29 km/h), battery 20% (charging).");
    });
});

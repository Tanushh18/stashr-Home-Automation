/* A simulated month of one phone, shared by the place model tests: weekday office, evenings at home, a market stop twice a week, tuition on Sundays,
 * a drive past the market every Wednesday, one cafe visit, noisy GPS with outliers, patchy Wi-Fi and neighbours' networks. */
const TZ = "Asia/Kolkata";
// day 1 = 1 October 2026; the month simply runs on past the 31st
const at = (day, hhmm) => { const [h, mi] = hhmm.split(":").map(Number); return new Date("2026-10-01T00:00:00+05:30").getTime() + (day - 1) * 86400000 + (h * 60 + mi) * 60000; };

// A small deterministic random source, so the same "month" is produced every run.
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const gauss = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

const PLACES = {
    home: { lat: 28.6139, lon: 77.2090, aps: ["h1", "h2", "h3", "h4", "h5", "h6", "h7", "h8"] },
    office: { lat: 28.6600, lon: 77.2300, aps: ["o1", "o2", "o3", "o4", "o5", "o6", "o7", "o8"] },
    market: { lat: 28.6200, lon: 77.1900, aps: ["m1", "m2", "m3", "m4", "m5"] },
    class: { lat: 28.6350, lon: 77.2500, aps: ["c1", "c2", "c3", "c4", "c5", "c6"] },
    cafe: { lat: 28.6450, lon: 77.1700, aps: ["f1", "f2", "f3"] }
};
const M_PER_DEG = 111195;

/** One month of one phone: weekday office, evenings at home, a market stop twice a week, tuition on Sundays, one drive-past of the market a week. */
function month(seed = 7, { days = 30, startDay = 20, wifiOnlyAt = null } = {}) {
    const r = rng(seed);
    const samples = [], truth = [];       // truth: { place, at, kind }
    const wifiAt = (place, indoors = true) => PLACES[place].aps.map((b, i) => ({ b, r: -45 - i * 4 + gauss(r) * 4 })).filter((w, i) => r() < (indoors ? 0.93 - i * 0.02 : 0.5)).map((w) => ({ b: w.b, r: Math.round(w.r) }));
    const noise = () => Array.from({ length: 2 + Math.floor(r() * 3) }, () => ({ b: "n" + Math.floor(r() * 300), r: -80 - Math.floor(r() * 10) }));
    const fixAt = (place, extra = {}) => {
        const p = PLACES[place], out = r() < 0.05, acc = out ? 110 : 25 + Math.floor(r() * 35), s = out ? 120 : 20;
        return { lat: p.lat + (gauss(r) * s) / M_PER_DEG, lon: p.lon + (gauss(r) * s) / M_PER_DEG, acc, speed: 0, act: "still", ...extra };
    };
    const stayAt = (place, d, from, to, every = [10, 18], real = true) => {
        let t = at(d, from);
        const end = at(d, to);
        if (real) truth.push({ place, at: t, kind: "arrive" });       // the morning stay at home is the same stay as last night: no arrival
        while (t < end) {
            const s = { at: t, ...fixAt(place), conn: PLACES[place].aps[0], wifi: wifiAt(place), same: false };
            if (wifiOnlyAt && wifiOnlyAt.place === place && wifiOnlyAt.day === d) { s.lat = NaN; s.lon = NaN; s.acc = 0; }
            samples.push(s);
            t += (every[0] + r() * (every[1] - every[0])) * 60000;
        }
        truth.push({ place, at: end, kind: "leave" });
    };
    const drive = (a, b, d, from, minutes, pass = null) => {
        const A = PLACES[a], B = PLACES[b], steps = Math.max(2, Math.round(minutes / 3));
        for (let k = 1; k <= steps; k++) {
            const f = k / (steps + 1);
            let lat = A.lat + (B.lat - A.lat) * f, lon = A.lon + (B.lon - A.lon) * f;
            if (pass && Math.abs(f - 0.5) < 0.5 / steps) { lat = PLACES[pass].lat + 0.0004; lon = PLACES[pass].lon; }   // drives past within ~45 m
            samples.push({ at: at(d, from) + (k * minutes * 60000) / (steps + 1), lat: lat + (gauss(r) * 10) / M_PER_DEG, lon: lon + (gauss(r) * 10) / M_PER_DEG, acc: 12, speed: 6 + r() * 4, act: "drive", wifi: noise(), conn: "", same: false });
        }
    };
    for (let i = 0; i < days; i++) {
        const d = startDay + i, wd = new Date(at(d, "12:00")).getDay();        // 0 = Sunday
        const hh = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
        if (wd >= 1 && wd <= 5) {
            stayAt("home", d, "07:00", "09:05", [10, 18], false);
            drive("home", "office", d, "09:05", 25);
            stayAt("office", d, "09:32", "18:00", [10, 15]);
            const market = wd === 2 || wd === 4;
            const passOnly = wd === 3;
            if (market) {
                drive("office", "market", d, "18:00", 30);
                stayAt("market", d, "18:34", "19:10", [8, 12]);
                drive("market", "home", d, "19:10", 15);
                stayAt("home", d, "19:28", "23:00", [15, 20]);
            } else {
                drive("office", "home", d, "18:00", 40, passOnly ? "market" : null);
                stayAt("home", d, "18:44", "23:00", [15, 20]);
            }
        } else if (wd === 0) {
            stayAt("home", d, "07:00", "16:00", [15, 25], false);
            drive("home", "class", d, "16:00", 20);
            stayAt("class", d, "16:24", "17:30", [8, 12]);
            drive("class", "home", d, "17:30", 20);
            stayAt("home", d, "17:52", "23:00", [15, 20]);
        } else {
            stayAt("home", d, "07:00", "23:00", [15, 25], false);
        }
        if (i === 12) { drive("home", "cafe", d, hh(11 * 60), 20); stayAt("cafe", d, "11:24", "12:10", [10, 15]); drive("cafe", "home", d, "12:10", 20); }
    }
    return { samples: samples.sort((a, b) => a.at - b.at), truth };
}


module.exports = { TZ, at, rng, gauss, PLACES, month, M_PER_DEG };

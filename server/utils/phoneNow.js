/*
 * Where is each phone and what is it doing, in words. Pure: no I/O.
 *
 *   phoneNow({ phone, homeSpot, places, now }) -> {
 *     person, state: "home" | "place" | "away" | "unknown" | "paused",
 *     place: the name of the place it is at ("Home", "Office"…) or null,
 *     distanceKm, doing: "still" | "walking" | "cycling" | "driving" | "moving" | "unknown", doingText,
 *     battery: { pct, charging } | null, wifi, fixAgeMin, silentMin, accuracyM, fresh, sentence
 *   }
 *
 * "fresh" means the position is recent enough to say where somebody IS; otherwise the sentence says where the phone WAS and for how long it has been quiet,
 * so nobody reads an old position as the present one.
 */
const FIX_FRESH_MS = 12 * 60 * 1000;
const FAST = 2.5;                                    // m/s: faster than walking pace

const rad = (x) => (x * Math.PI) / 180;
function distM(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const ACTIVITY = { still: ["still", "standing still"], walk: ["walking", "walking"], bike: ["cycling", "on a bike"], drive: ["driving", "driving"], run: ["walking", "running"] };

/** What the phone says it is doing: its own activity first, then its speed. */
function doingOf(loc) {
    const act = String((loc && loc.act) || "").toLowerCase();
    if (ACTIVITY[act]) return { doing: ACTIVITY[act][0], doingText: ACTIVITY[act][1] };
    const speed = Number(loc && loc.speed);
    if (Number.isFinite(speed) && speed >= FAST) return { doing: "moving", doingText: `moving (${Math.round(speed * 3.6)} km/h)` };
    if (Number.isFinite(speed) && speed >= 0 && speed < 0.5) return { doing: "still", doingText: "standing still" };
    return { doing: "unknown", doingText: "" };
}

const age = (min) => (min < 1 ? "just now" : min < 60 ? `${min} min ago` : min < 48 * 60 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`);
const span = (min) => (min < 60 ? `${min} min` : min < 48 * 60 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} days`);
const clock = (ms, tz) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date(ms));

function phoneNow({ phone, homeSpot, places = [], now = Date.now(), tz = "Asia/Kolkata" }) {
    const person = String((phone && (phone.person || phone.name)) || "Phone");
    if (phone && phone.syncPaused) return { person, state: "paused", place: null, doing: "unknown", doingText: "", battery: null, wifi: false, fresh: false, sentence: `${person}: location sharing is switched off.` };
    const st = (phone && phone.status) || {};
    const loc = st.location && Number.isFinite(Number(st.location.lat)) && Number.isFinite(Number(st.location.lon)) && st.location.at ? st.location : null;
    const seenAt = phone && phone.lastSeen ? new Date(phone.lastSeen).getTime() : 0;
    const reportAt = Math.max(seenAt || 0, loc ? Number(loc.at) : 0);
    const silentMin = reportAt ? Math.max(0, Math.round((now - reportAt) / 60000)) : null;
    const battery = st.battery && Number.isFinite(Number(st.battery.pct)) ? { pct: Math.round(Number(st.battery.pct)), charging: Boolean(st.battery.charging) } : Number.isFinite(Number(st.battery)) ? { pct: Math.round(Number(st.battery)), charging: Boolean(st.charging) } : null;
    const out = { person, state: "unknown", place: null, distanceKm: undefined, doing: "unknown", doingText: "", battery, wifi: Boolean(st.wifi), fixAgeMin: undefined, silentMin, accuracyM: undefined, fresh: false, sentence: "" };
    const batt = battery ? `, battery ${battery.pct}%${battery.charging ? " (charging)" : ""}` : "";
    if (!loc) { out.sentence = `${person}: no location yet${batt}.`; return out; }

    const at = { lat: Number(loc.lat), lon: Number(loc.lon) };
    const acc = Math.max(0, Number(loc.acc) || 0);
    out.accuracyM = Math.round(acc);
    out.fixAgeMin = Math.max(0, Math.round((now - Number(loc.at)) / 60000));
    out.fresh = now - Number(loc.at) <= FIX_FRESH_MS;
    Object.assign(out, doingOf(loc));

    // The nearest named place the position fits inside (its own radius plus a little for the fix's doubt); home comes first.
    let hit = null, best = Infinity;
    const candidates = [];
    if (homeSpot && Number.isFinite(Number(homeSpot.lat)) && Number.isFinite(Number(homeSpot.lon))) candidates.push({ name: "Home", lat: Number(homeSpot.lat), lon: Number(homeSpot.lon), radiusM: Number(homeSpot.radius) || 200, home: true });
    for (const p of places || []) if (p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)) && p.name && String(p.name).toLowerCase() !== "home") candidates.push({ name: String(p.name), lat: Number(p.lat), lon: Number(p.lon), radiusM: Number(p.radiusM) || 100 });
    for (const c of candidates) {
        const d = distM(at, c);
        if (d <= c.radiusM + Math.min(acc, 150) && d < best) { hit = c; best = d; }
    }
    const spot = homeSpot && Number.isFinite(Number(homeSpot.lat)) ? distM(at, { lat: Number(homeSpot.lat), lon: Number(homeSpot.lon) }) : null;
    if (spot !== null) out.distanceKm = Math.round(spot / 100) / 10;
    if (hit) { out.state = hit.home ? "home" : "place"; out.place = hit.name; }
    else out.state = "away";

    const where = hit ? `at ${hit.name}` : out.distanceKm !== undefined ? `${out.distanceKm} km from home` : "away";
    const doing = out.doingText ? `, ${out.doingText}` : "";
    const rough = acc > 300 ? " (rough location)" : "";
    if (out.fresh) out.sentence = `${person} is ${where}${doing}${rough}${batt}.`;
    else out.sentence = `${person} was ${where}${doing}${rough} ${age(out.fixAgeMin)}${silentMin !== null && silentMin >= 45 ? `; the phone has been quiet for ${span(silentMin)} (last report ${clock(reportAt, tz)})` : ""}${batt}.`;
    return out;
}

module.exports = { phoneNow, doingOf, distM, FIX_FRESH_MS };

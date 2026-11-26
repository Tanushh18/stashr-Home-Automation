/*
 * Names a learned place from its coordinates, so the list says "Haldiram's, Sector 21" and not "28.5355, 77.3910".
 *
 * FREE, no key and no account (the default): OpenStreetMap.
 *   1. Overpass finds the nearest NAMED shop, office, school, clinic or landmark within 60 m (a business name, e.g. "Haldiram's").
 *   2. Nominatim (utils/geocode.js) gives the short address ("Sector 21, Gurugram") and, when the point is on a named place, its name.
 *   The name is the business when there is one, else the address. Both services are free for light use: one request at a time, a second apart,
 *   a few places a night (placeNames.fillNames), and each place is asked about once.
 * OPTIONAL: Google, only when GOOGLE_MAPS_API_KEY is set on the server (Google needs a billing account, so it is off unless you add one). Its
 *   Places "Nearby Search" and Geocoding answers come first, and OpenStreetMap is the fallback.
 *
 * A name a person gave is never replaced. A place is asked about once; the answer is kept with the place (`name`, `address`, `nameSource`).
 * Only the coordinates of a place the family keeps going to are sent, never a phone or a person. Never throws.
 */
const GENERIC = new Set(["route", "locality", "political", "street_address", "premise", "subpremise", "sublocality", "sublocality_level_1", "sublocality_level_2",
    "neighborhood", "postal_code", "country", "administrative_area_level_1", "administrative_area_level_2", "administrative_area_level_3", "plus_code", "street_number", "natural_feature"]);

const rad = (x) => (x * Math.PI) / 180;
function distM(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The nearest result that is a real place (a shop, an office, a school), not just a road or an area. */
function pickPoi(results, at) {
    const real = (results || []).filter((r) => r && r.name && r.geometry && r.geometry.location && (r.types || []).some((t) => !GENERIC.has(t) && t !== "point_of_interest" && t !== "establishment"));
    real.sort((a, b) => distM(at, { lat: a.geometry.location.lat, lon: a.geometry.location.lng }) - distM(at, { lat: b.geometry.location.lat, lon: b.geometry.location.lng }));
    return real[0] || null;
}

/** "Sector 21, Gurugram" from a Google formatted address: the first two or three parts, no postal code or country. */
function shortAddress(formatted) {
    const parts = String(formatted || "").split(",").map((s) => s.trim()).filter(Boolean)
        .filter((s) => !/^\d{5,6}$/.test(s) && !/^(india|united states|usa)$/i.test(s)).map((s) => s.replace(/\s+\d{5,6}$/, ""));
    return parts.slice(0, 3).join(", ").slice(0, 140);
}

async function google(lat, lon, key, fetchImpl) {
    const get = async (url) => { const res = await fetchImpl(url, { signal: AbortSignal.timeout(6000) }); if (!res.ok) return null; const j = await res.json(); return j && (j.status === "OK" || j.status === "ZERO_RESULTS") ? j : null; };
    const at = { lat, lon };
    const near = await get(`https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${lat},${lon}&radius=60&key=${encodeURIComponent(key)}`);
    const poi = near ? pickPoi(near.results, at) : null;
    const geo = await get(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lon}&key=${encodeURIComponent(key)}`);
    const address = geo && geo.results && geo.results[0] ? shortAddress(geo.results[0].formatted_address) : (poi && poi.vicinity ? String(poi.vicinity).slice(0, 140) : "");
    if (poi) return { name: String(poi.name).slice(0, 60), address, source: "google" };
    if (address) return { name: address.split(",").slice(0, 2).join(",").trim().slice(0, 60), address, source: "google" };
    return null;
}

/* ---------- OpenStreetMap (free) ---------- */

let lastOverpass = 0;
const OVERPASS_SPACING_MS = 1100;
const KINDS = ["amenity", "shop", "office", "leisure", "tourism", "healthcare", "craft"];

/** The nearest named place among Overpass elements ({ tags, lat, lon } or { center }), or null. */
function pickOsm(elements, at) {
    const withPos = (elements || []).map((e) => ({ e, pos: e.center || (Number.isFinite(e.lat) ? { lat: e.lat, lon: e.lon } : null) }))
        .filter((x) => x.pos && x.e.tags && x.e.tags.name && KINDS.some((k) => x.e.tags[k]));
    withPos.sort((a, b) => distM(at, a.pos) - distM(at, b.pos));
    return withPos[0] ? String(withPos[0].e.tags.name).slice(0, 60) : null;
}

/** The business or landmark at a point, from Overpass (OpenStreetMap), or null. Waits so requests are a second apart. */
async function overpass(lat, lon, fetchImpl, now = () => Date.now(), wait = (ms) => new Promise((r) => setTimeout(r, ms))) {
    const gap = lastOverpass + OVERPASS_SPACING_MS - now();
    if (gap > 0) await wait(gap);
    lastOverpass = now();
    const q = `[out:json][timeout:8];(${KINDS.map((k) => `nwr(around:60,${lat},${lon})["name"]["${k}"];`).join("")});out center 20;`;
    const res = await fetchImpl("https://overpass-api.de/api/interpreter", {
        method: "POST", headers: { "User-Agent": "StashrHome/1.0 (personal family locator)", "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(q), signal: AbortSignal.timeout(9000)
    });
    if (!res.ok) return null;
    const j = await res.json();
    return pickOsm(j && j.elements, { lat, lon });
}

/**
 * -> { name, address, source: "google" | "osm" } or null.
 * opts: { key, fetch, osm, poi } are for tests (osm = (lat, lon) => { address, poi? } | null; poi = (lat, lon) => name | null).
 */
async function nameFor(lat, lon, opts = {}) {
    lat = Number(lat); lon = Number(lon);
    if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) return null;
    const key = opts.key !== undefined ? opts.key : process.env.GOOGLE_MAPS_API_KEY;
    const fetchImpl = opts.fetch || ((...a) => fetch(...a));
    if (key) { try { const g = await google(lat, lon, key, fetchImpl); if (g) return g; } catch { /* fall back to OpenStreetMap */ } }
    // Free: a named business nearby (Overpass) and the address (Nominatim).
    let poi = null, addr = null;
    try { poi = await (opts.poi || ((a, b) => overpass(a, b, fetchImpl)))(lat, lon); } catch { /* the address alone is still a name */ }
    try { addr = await (opts.osm || ((a, b) => require("./geocode").reverse(a, b)))(lat, lon); } catch { /* no address this time */ }
    const name = poi || (addr && addr.poi) || (addr && addr.address ? addr.address.split(",").slice(0, 2).join(",").trim().slice(0, 60) : "");
    if (!name) return null;
    return { name, address: addr && addr.address ? addr.address : "", source: "osm" };
}

/**
 * Fills in the places that have no name (and the address of those that have none), most visited first, at most `max` lookups.
 * Mutates the places. Returns how many were named.
 */
async function fillNames(places, { max = 12, ...opts } = {}) {
    if (process.env.PLACE_NAMES === "off") return 0;                  // switched off (tests, or a server that must not call out)
    let asked = 0, named = 0;
    for (const p of [...(places || [])].sort((a, b) => (b.visits || 0) - (a.visits || 0))) {
        if (asked >= max) break;
        if (p.name && p.address) continue;
        if (p.nameTried && Date.now() - p.nameTried < 7 * 24 * 3600 * 1000 && !p.name) continue;       // nothing found last week: not every night
        asked++;
        const r = await nameFor(p.lat, p.lon, opts);
        if (!r) { p.nameTried = Date.now(); continue; }
        if (!p.address) p.address = r.address;
        if (!p.name) { p.name = r.name; p.source = "auto"; p.nameSource = r.source; named++; }
    }
    return named;
}

module.exports = { nameFor, fillNames, pickPoi, pickOsm, shortAddress, google, overpass };

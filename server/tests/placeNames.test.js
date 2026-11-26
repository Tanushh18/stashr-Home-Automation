const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
delete process.env.PLACE_NAMES;                 // these tests are about naming: the "off" switch must not be set for them
const names = require("../utils/placeNames");

const jsonRes = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });

describe("naming a place, free (OpenStreetMap)", () => {
    test("the nearest NAMED shop or office wins, a road or an unnamed building does not", () => {
        const at = { lat: 28.5355, lon: 77.391 };
        const els = [
            { type: "way", center: { lat: 28.53551, lon: 77.391 }, tags: { highway: "residential", name: "MG Road" } },
            { type: "node", lat: 28.5357, lon: 77.391, tags: { shop: "sweets", name: "Haldiram's" } },
            { type: "node", lat: 28.5356, lon: 77.391, tags: { amenity: "bank", name: "State Bank" } },
            { type: "node", lat: 28.5355, lon: 77.391, tags: { amenity: "bench" } }
        ];
        assert.equal(names.pickOsm(els, at), "State Bank");               // nearer than the sweet shop
        assert.equal(names.pickOsm([], at), null);
    });

    test("a business name with the address under it; else the address becomes the name", async () => {
        const osm = async () => ({ address: "Sector 21, Noida" });
        const a = await names.nameFor(28.5, 77.3, { key: "", poi: async () => "Haldiram's", osm });
        assert.deepEqual(a, { name: "Haldiram's", address: "Sector 21, Noida", source: "osm" });
        const b = await names.nameFor(28.5, 77.3, { key: "", poi: async () => null, osm });
        assert.deepEqual(b, { name: "Sector 21, Noida", address: "Sector 21, Noida", source: "osm" });
        const c = await names.nameFor(28.5, 77.3, { key: "", poi: async () => null, osm: async () => ({ address: "Plot 4, Sector 21, Noida", poi: "Apollo Clinic" }) });
        assert.equal(c.name, "Apollo Clinic");
    });

    test("nothing found, a failing service, or a bad coordinate: null, never a throw", async () => {
        assert.equal(await names.nameFor(28.5, 77.3, { key: "", poi: async () => null, osm: async () => null }), null);
        assert.equal(await names.nameFor(28.5, 77.3, { key: "", poi: async () => { throw new Error("down"); }, osm: async () => { throw new Error("down"); } }), null);
        assert.equal(await names.nameFor(200, 77.3, { key: "" }), null);
    });

    test("Overpass is asked politely (a second apart) and its answer is read", async () => {
        const seen = []; let t = 1_000_000;
        const waits = [];
        const fetchImpl = async (url, opts) => { seen.push({ url, body: opts.body }); return jsonRes({ elements: [{ type: "node", lat: 28.5, lon: 77.3, tags: { office: "company", name: "Acme Ltd" } }] }); };
        const one = await names.overpass(28.5, 77.3, fetchImpl, () => t, async (ms) => { waits.push(ms); t += ms; });
        const two = await names.overpass(28.5, 77.3, fetchImpl, () => t, async (ms) => { waits.push(ms); t += ms; });
        assert.equal(one, "Acme Ltd"); assert.equal(two, "Acme Ltd");
        assert.ok(seen[0].url.includes("overpass"));
        assert.ok(decodeURIComponent(seen[0].body).includes("around:60,28.5,77.3"));
        assert.ok(waits.length >= 1 && waits[waits.length - 1] >= 1000, JSON.stringify(waits));
    });
});

describe("naming a place with Google, only when a key is set", () => {
    test("a business from Nearby Search, the address from Geocoding", async () => {
        const fetchImpl = async (url) => url.includes("nearbysearch")
            ? jsonRes({ status: "OK", results: [{ name: "Haldiram's", types: ["restaurant", "food", "establishment"], geometry: { location: { lat: 28.5355, lng: 77.391 } } }, { name: "Sector 21", types: ["route"], geometry: { location: { lat: 28.5355, lng: 77.391 } } }] })
            : jsonRes({ status: "OK", results: [{ formatted_address: "Plot 4, Sector 21, Noida, Uttar Pradesh 201301, India" }] });
        const r = await names.nameFor(28.5355, 77.391, { key: "k", fetch: fetchImpl });
        assert.equal(r.name, "Haldiram's"); assert.equal(r.source, "google");
        assert.equal(r.address, "Plot 4, Sector 21, Noida");                  // three parts: no state, postal code or country
    });

    test("a Google failure falls back to the free service", async () => {
        const r = await names.nameFor(28.5, 77.3, { key: "k", fetch: async () => jsonRes({}, false), poi: async () => null, osm: async () => ({ address: "Sector 21, Noida" }) });
        assert.equal(r.source, "osm");
    });
});

describe("naming the places of a family", () => {
    test("most visited first, a name a person gave is kept, a limit on lookups, and a quiet week after a miss", async () => {
        const places = [
            { id: "a", lat: 28.5, lon: 77.3, visits: 3 },
            { id: "b", lat: 28.6, lon: 77.2, visits: 20 },
            { id: "c", lat: 28.7, lon: 77.1, visits: 9, name: "Home", source: "user", address: "x" },
            { id: "d", lat: 28.8, lon: 77.0, visits: 1, nameTried: Date.now() - 60_000 }
        ];
        const asked = [];
        const n = await names.fillNames(places, { max: 1, key: "", poi: async (lat) => { asked.push(lat); return "Named " + lat; }, osm: async () => ({ address: "Somewhere" }) });
        assert.equal(n, 1);
        assert.deepEqual(asked, [28.6]);                                   // the most visited only (limit 1)
        assert.equal(places.find((p) => p.id === "b").name, "Named 28.6");
        assert.equal(places.find((p) => p.id === "b").nameSource, "osm");
        assert.equal(places.find((p) => p.id === "c").name, "Home");       // untouched
        assert.equal(places.find((p) => p.id === "d").name, undefined);    // tried a minute ago: left alone
        // a place with a name but no address gets the address and keeps its name
        const named = [{ id: "e", lat: 28.9, lon: 77.0, visits: 5, name: "Mukta's school", source: "user" }];
        await names.fillNames(named, { key: "", poi: async () => "Other", osm: async () => ({ address: "Sector 9" }) });
        assert.equal(named[0].name, "Mukta's school"); assert.equal(named[0].address, "Sector 9");
    });
});

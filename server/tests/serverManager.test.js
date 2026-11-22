const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { classify, create } = require("../utils/requestStats");
const catalog = require("../utils/appServerCatalog");

const req = (headers = {}, p = "/vault") => ({ headers, path: p });

test("classify tells the apps apart", () => {
    assert.equal(classify(req({ "x-client": "mobile", "user-agent": "okhttp/4" })), "stashr");
    assert.equal(classify(req({ "x-client-id": "abc", origin: "https://stashr.tanush.qd.je" })), "web");
    assert.equal(classify(req({ origin: "chrome-extension://abc" })), "extension");
    assert.equal(classify(req({ "user-agent": "okhttp/4.12" })), "native");
    assert.equal(classify(req({}, "/health")), "monitor");
    assert.equal(classify(req({ "user-agent": "UptimeRobot/2.0" })), "monitor");
    assert.equal(classify(req({ "user-agent": "curl/8" })), "other");
});

test("counters keep totals, errors, the last hour and versions", () => {
    let t = Date.UTC(2026, 10, 22, 12, 0, 0);
    const s = create(() => t);
    s.record("stashr", 200, "2.3.1"); s.record("stashr", 500, "2.3.1"); s.record("web", 200, "");
    t += 2 * 3600 * 1000;
    s.record("stashr", 200, "2.3.2");
    const snap = s.snapshot();
    assert.equal(snap.total, 4);
    assert.equal(snap.apps.stashr.total, 3);
    assert.equal(snap.apps.stashr.errors, 1);
    assert.equal(snap.apps.stashr.lastHour, 1);
    assert.equal(snap.apps.stashr.last24h, 3);
    assert.deepEqual(snap.stashrVersions, { "2.3.1": 2, "2.3.2": 1 });
});

test("peer signature accepts the shared secret only", () => {
    process.env.SECRET_KEY = "unit-test-secret";
    const r = require("../router/serverManager");
    const ts = String(Date.now());
    assert.equal(r._peerOk(`${ts}.${r._sign(ts)}`), true);
    assert.equal(r._peerOk(`${ts}.deadbeef`), false);
    assert.equal(r._peerOk(`${Date.now() - 3600 * 1000}.${r._sign(String(Date.now() - 3600 * 1000))}`), false);
    assert.equal(r._peerOk(""), false);
});

test("the Oracle address is in the catalog and in the real app files when present", () => {
    for (const key of ["stashr", "web", "hub", "tv", "cast"]) assert.ok(catalog.APPS.find((a) => a.key === key).urls.includes(catalog.ORACLE), key);
    const root = path.join(__dirname, "..", "..");
    for (const f of ["mobile/app.json", "mobile/src/lib/api.js", "hub-app/app/build.gradle.kts", "tv-app/app/build.gradle.kts", "cast-app/app/build.gradle.kts", "client/src/api/client.js"]) {
        const file = path.join(root, f);
        if (fs.existsSync(file)) assert.ok(fs.readFileSync(file, "utf8").includes(catalog.ORACLE), f);
    }
});

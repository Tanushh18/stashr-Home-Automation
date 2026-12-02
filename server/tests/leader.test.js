process.env.ALLOW_SIGNUP = "true";
process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

const leader = require("../utils/leader");
const catalog = require("../utils/appServerCatalog");

const LEAD = "https://leader.example.com";
const req = (path, host = "standby.example.com", extra = {}) => ({ path, method: "GET", headers: { host, ...extra } });
const run = (r) => { const out = { status: null, headers: {}, body: null, passed: false }; const res = { set: (k, v) => { Object.assign(out.headers, typeof k === "string" ? { [k]: v } : k); return res; }, status: (c) => { out.status = c; return res; }, json: (b) => { out.body = b; return res; } }; leader.middleware(r, res, () => { out.passed = true; }); return out; };
const reset = (doc = {}) => { leader.apply({ url: "", ...doc }); leader._state.misses = 0; leader._state.down = false; };

describe("the leader gate", () => {
    beforeEach(() => reset());

    test("with no leader chosen nothing changes", () => {
        assert.equal(run(req("/vault")).passed, true);
        assert.equal(leader.roleFor(req("/vault")), "none");
    });

    test("a standby answers the apps with 503 and names the leader; the leader serves", () => {
        reset({ url: LEAD });
        const standby = run(req("/vault"));
        assert.equal(standby.passed, false);
        assert.equal(standby.status, 503);
        assert.equal(standby.headers["X-Stashr-Standby"], "1");
        assert.equal(standby.headers["X-Stashr-Leader"], LEAD);
        assert.equal(standby.body.leader, LEAD);
        assert.equal(run(req("/vault", "leader.example.com")).passed, true);                                  // the leader's own address
        assert.equal(run(req("/vault", "10.0.0.5", { "x-forwarded-host": "leader.example.com" })).passed, true);   // behind a proxy
    });

    test("a server that knows from its environment that it is the leader serves under any address", () => {
        reset({ url: LEAD });
        assert.equal(leader.roleFor(req("/vault", "other-name"), { SELF_URL: LEAD }), "leader");
        assert.equal(leader.roleFor(req("/vault", "other-name"), { RENDER_EXTERNAL_URL: LEAD + "/" }), "leader");
        assert.equal(leader.roleFor(req("/vault", "other-name"), { SELF_URL: "https://elsewhere.example.com" }), "standby");
    });

    test("health, the Server Manager, the registry, the Telegram webhook and the tick stay open on a standby", () => {
        reset({ url: LEAD });
        for (const p of ["/", "/health", "/healthz", "/livez", "/ping", "/api/health", "/leader", "/registry/stashr", "/registry", "/api/server-manager/overview", "/api/server-manager/peer-stats", "/telegram/webhook/abc", "/render/ops/tick"]) assert.equal(run(req(p)).passed, true, p);
        for (const p of ["/vault", "/home/agent/location", "/login", "/api/server-managerx", "/telegram/notifications", "/render/ops/status", "/registryx"]) assert.equal(run(req(p)).passed, false, p);
        assert.equal(run({ ...req("/vault"), method: "OPTIONS" }).passed, true);                           // CORS preflight
    });

    test("when the leader is down the standbys serve again, unless fail-open is off", () => {
        reset({ url: LEAD });
        leader._state.down = true;
        const open = run(req("/vault"));
        assert.equal(open.passed, true);
        assert.equal(open.headers["X-Stashr-Leader-Down"], "1");
        reset({ url: LEAD, failOpen: false }); leader._state.down = true;
        assert.equal(run(req("/vault")).status, 503);
    });

    test("three missed health checks in a row mark the leader down; one answer brings it back", async () => {
        reset({ url: LEAD });
        const bad = async () => { throw new Error("no route"); };
        const good = async () => ({ ok: true, json: async () => ({ status: "ok", database: { connected: true } }) });
        await leader.probeLeader(bad); await leader.probeLeader(bad);
        assert.equal(leader.publicState().leaderDown, false);
        await leader.probeLeader(bad);
        assert.equal(leader.publicState().leaderDown, true);
        await leader.probeLeader(good);
        assert.equal(leader.publicState().leaderDown, false);
        const noDb = async () => ({ ok: true, json: async () => ({ status: "ok", database: { connected: false } }) });   // up, but cannot serve
        await leader.probeLeader(noDb); await leader.probeLeader(noDb); await leader.probeLeader(noDb);
        assert.equal(leader.publicState().leaderDown, true);
    });
});

describe("choosing the leader on the Server Manager page", () => {
    let mongo, app;
    const ADMIN = "tanushchawla16@gmail.com";
    const auth = (t) => ({ Authorization: `Bearer ${t}` });
    const signIn = async (email) => {
        await request(app).post("/register").send({ name: "Ana", email, password: "master-pass", cpassword: "master-pass" });
        return (await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" })).body.token;
    };
    const realFetch = global.fetch;
    const health = (ok = true) => async (url, opts) => (String(url).endsWith("/health") && String(url).startsWith("https://") && !String(url).includes("127.0.0.1")
        ? { ok, status: ok ? 200 : 503, headers: { get: () => "" }, json: async () => ({ status: "ok", database: { connected: true } }) }
        : realFetch(url, opts));

    before(async () => {
        mongo = await MongoMemoryServer.create();
        await mongoose.connect(mongo.getUri());
        app = require("../app");
    });
    after(async () => { global.fetch = realFetch; await mongoose.disconnect(); await mongo.stop(); });
    beforeEach(async () => { reset(); await require("../models/schema").deleteMany({}); await require("../models/serverLeader").deleteMany({}); await require("../models/registry").deleteMany({}); });

    test("only an administrator can read or change it", async () => {
        const other = await signIn("ana@example.com");
        assert.equal((await request(app).get("/api/server-manager/leader").set(auth(other))).status, 403);
        assert.equal((await request(app).put("/api/server-manager/leader").set(auth(other)).send({ url: catalog.ORACLE })).status, 403);
        assert.equal((await request(app).put("/api/server-manager/leader").send({ url: catalog.ORACLE })).status, 401);
        assert.equal((await request(app).get("/leader")).body.leader, null);          // the public read never needs a login
    });

    test("a known, healthy server becomes the leader; every other address then gets 503 while the page stays reachable", async () => {
        const token = await signIn(ADMIN);
        global.fetch = health(true);
        const set = await request(app).put("/api/server-manager/leader").set(auth(token)).send({ url: catalog.ORACLE + "/" });
        assert.equal(set.status, 200);
        assert.equal(set.body.leader, catalog.ORACLE);
        assert.equal(set.body.history[0].to, catalog.ORACLE);
        assert.equal((await request(app).get("/leader")).body.leader, catalog.ORACLE);
        // supertest calls come to 127.0.0.1, which is not the leader's address: the apps' routes answer 503 ...
        const standby = await request(app).get("/home/where");
        assert.equal(standby.status, 503);
        assert.equal(standby.headers["x-stashr-leader"], catalog.ORACLE);
        // ... but health, the registry and the Server Manager still answer
        assert.equal((await request(app).get("/health")).status, 200);
        assert.equal((await request(app).get("/registry/stashr")).status, 200);
        assert.equal((await request(app).get("/api/server-manager/leader").set(auth(token))).status, 200);
        // and the same call addressed to the leader is served
        assert.notEqual((await request(app).get("/home/where").set("X-Forwarded-Host", leader.hostOf(catalog.ORACLE))).status, 503);
        // the choice is in the shared database
        assert.equal((await require("../models/serverLeader").findById("leader").lean()).url, catalog.ORACLE);
    });

    test("an unknown address, a bad address and an unhealthy server are refused and nothing changes", async () => {
        const token = await signIn(ADMIN);
        const put = (b) => request(app).put("/api/server-manager/leader").set(auth(token)).send(b);
        global.fetch = health(true);
        assert.equal((await put({ url: "https://not-a-stashr-server.example.com" })).status, 400);
        assert.equal((await put({ url: "nonsense" })).status, 400);
        assert.equal((await put({})).status, 400);
        global.fetch = health(false);
        const down = await put({ url: catalog.ORACLE });
        assert.equal(down.status, 409);
        assert.match(down.body.error, /not healthy/);
        assert.equal((await request(app).get("/leader")).body.leader, null);
    });

    test("leader mode can be switched off, and fail-open can be changed", async () => {
        const token = await signIn(ADMIN);
        const put = (b) => request(app).put("/api/server-manager/leader").set(auth(token)).send(b);
        global.fetch = health(true);
        await put({ url: catalog.ORACLE });
        assert.equal((await put({ failOpen: false })).body.failOpen, false);
        assert.equal((await request(app).get("/home/where")).status, 503);
        const off = await put({ url: null });
        assert.equal(off.body.leader, null);
        assert.notEqual((await request(app).get("/home/where")).status, 503);        // nothing is gated any more
        assert.ok(off.body.history.length >= 3);
    });
});

test("LOCAL_LEADER=true makes a local test server serve its own requests", () => {
    const leader = require("../utils/leader");
    const saved = leader._state.url;
    leader._state.url = "https://api.example.test";
    try {
        const req = { headers: { host: "localhost:8000" } };
        assert.equal(leader.roleFor(req, {}), "standby");
        assert.equal(leader.roleFor(req, { LOCAL_LEADER: "true" }), "leader");
    } finally { leader._state.url = saved; }
});

// The paged list endpoints (LinkedIn jobs, WhatsApp sends, SMS log), through the real routers with a stubbed login and in-memory
// models, so no database is needed. The paging maths itself is in paging.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const express = require("express");
const request = require("supertest");

const authPath = require.resolve("../middlewares/authenticate");
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: (req, res, next) => { req.rootUser = { _id: "owner1" }; next(); } };

const match = (doc, q) => Object.entries(q).every(([k, v]) => {
    if (v && typeof v === "object" && "$ne" in v) return doc[k] !== v.$ne;
    if (v && typeof v === "object" && "$in" in v) return v.$in.includes(doc[k]);
    return doc[k] === v;
});
const stub = (rows) => ({
    countDocuments: async (q) => rows.filter((d) => match(d, q)).length,
    find: (q) => { let out = rows.filter((d) => match(d, q)); const c = { sort: () => { out = out.slice().sort((a, b) => b.t - a.t); return c; }, skip: (n) => { out = out.slice(n); return c; }, limit: (n) => { out = out.slice(0, n); return c; }, lean: async () => out }; return c; }
});

test("GET /linkedin/jobs pages, filters by status and platform, and never shows another owner's jobs", async () => {
    const jobs = [];
    for (let i = 0; i < 60; i++) jobs.push({ owner: "owner1", _id: "j" + i, t: i, platform: i < 40 ? "linkedin" : "naukri", status: i < 40 ? (i % 4 === 0 ? "failed" : "applied") : "found", title: "T" + i, company: "C" + i, events: [], answers: [] });
    jobs.push({ owner: "someone-else", _id: "x", t: 99, platform: "linkedin", status: "applied", title: "other", company: "other", events: [], answers: [] });
    Object.assign(require("../models/liJob"), stub(jobs));
    const app = express(); app.use(require("../router/linkedin"));
    const get = (u) => request(app).get(u);

    let r = await get("/linkedin/jobs");
    assert.equal(r.status, 200); assert.equal(r.body.total, 60); assert.equal(r.body.jobs.length, 25); assert.equal(r.body.pages, 3);
    assert.equal(r.body.jobs[0].id, "j59");                                                // newest first
    r = await get("/linkedin/jobs?page=3&pageSize=25"); assert.equal(r.body.jobs.length, 10); assert.equal(r.body.page, 3);
    r = await get("/linkedin/jobs?page=99&pageSize=25"); assert.equal(r.body.page, 3); assert.equal(r.body.jobs.length, 10);   // past the end: the last page
    r = await get("/linkedin/jobs?platform=linkedin&status=failed&pageSize=100");
    assert.equal(r.body.total, 10); assert.ok(r.body.jobs.every((j) => j.status === "failed" && j.platform !== "naukri"));
    assert.equal((await get("/linkedin/jobs?platform=naukri&status=found")).body.total, 20);
    assert.equal((await get("/linkedin/jobs?status=found")).body.total, 20);               // "in line" = found + queued
    assert.equal((await get("/linkedin/jobs?status=bogus")).status, 400);
    r = await get("/linkedin/jobs?pageSize=100000");
    assert.equal(r.body.pageSize, 100); assert.equal(r.body.jobs.length, 60); assert.ok(!r.body.jobs.some((j) => j.id === "x"));
});

test("GET /wa/sends pages newest first and filters by status and kind", async () => {
    const sends = [];
    for (let i = 0; i < 70; i++) sends.push({ owner: "owner1", _id: "s" + i, createdAt: new Date(2026, 0, 1, 0, i), t: i, status: i % 5 === 0 ? "failed" : "sent", kind: i % 10 === 0 ? "test" : "scheduled", phone: "9100000000" + i, name: "N" + i });
    Object.assign(require("../models/waSend"), stub(sends));
    const app = express(); app.use(require("../router/wa"));
    const get = (u) => request(app).get(u);

    let r = await get("/wa/sends");
    assert.equal(r.status, 200); assert.equal(r.body.total, 70); assert.equal(r.body.sends.length, 25); assert.equal(r.body.pages, 3); assert.equal(r.body.sends[0].id, "s69");
    r = await get("/wa/sends?status=failed&pageSize=10"); assert.equal(r.body.total, 14); assert.equal(r.body.sends.length, 10); assert.equal(r.body.pages, 2);
    assert.equal((await get("/wa/sends?kind=test")).body.total, 7);
    assert.equal((await get("/wa/sends?status=bogus")).status, 400);
    assert.equal((await get("/wa/sends?kind=%3B%24ne")).status, 400);                     // a kind is plain letters only
    assert.equal((await get("/wa/sends?page=3&pageSize=25")).body.sends.length, 20);
});

test("GET /sms/log cuts a page from We Three's 'newest N rows', and the old ?limit= call is unchanged", async () => {
    require("../models/waLink").exists = async () => true;
    const waLeads = require("../utils/waLeads");
    let total = 60; const asked = [];
    waLeads.call = async (owner, method, p) => { asked.push(p); const lim = Number(/limit=(\d+)/.exec(p)[1]); return { status: 200, json: { rows: Array.from({ length: Math.min(lim, total) }, (_, i) => ({ id: "m" + (total - i) })), other: "kept" } }; };
    const app = express(); app.use(require("../router/sms"));

    let r = await request(app).get("/sms/log?page=2&pageSize=25");
    assert.equal(r.status, 200); assert.equal(asked.pop(), "/sms-console/log?limit=50");   // asks for exactly what the page needs
    assert.deepEqual(r.body.rows.map((x) => x.id), Array.from({ length: 25 }, (_, i) => "m" + (35 - i)));
    assert.equal(r.body.total, null); assert.equal(r.body.hasMore, true); assert.equal(r.body.other, "kept");
    r = await request(app).get("/sms/log?page=3&pageSize=25"); assert.equal(r.body.rows.length, 10); assert.equal(r.body.total, 60); assert.equal(r.body.hasMore, false);
    r = await request(app).get("/sms/log?page=40&pageSize=25"); assert.equal(r.body.page, 3); assert.equal(r.body.rows.length, 10);
    total = 500; r = await request(app).get("/sms/log?page=99&pageSize=25");                // 200 rows deep: page 8 at most
    assert.equal(asked.pop(), "/sms-console/log?limit=200"); assert.equal(r.body.page, 8); assert.equal(r.body.hasMore, false);
    r = await request(app).get("/sms/log?limit=40");
    assert.equal(asked.pop(), "/sms-console/log?limit=40"); assert.equal(r.body.rows.length, 40); assert.equal(r.body.page, undefined);
});

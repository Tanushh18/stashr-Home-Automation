const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");
const jwt = require("jsonwebtoken");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.HOME_ROUTING = "off";

const app = require("../app");
const User = require("../models/schema");
const JobDone = require("../models/jobDone");

describe("applied companies", () => {
    let mongo;
    before(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
    after(async () => { await mongoose.disconnect(); await mongo.stop(); });

    test("one row per company with both ways counted, searched and totalled", async () => {
        const user = await User.create({ name: "T", email: "t@example.com", phone: "9999999999", password: "x".repeat(12), cpassword: "x".repeat(12) });
        const token = jwt.sign({ _id: user._id }, process.env.SECRET_KEY);
        user.tokens = [{ token }]; await user.save();
        const row = (company, via, title, confirmed = true) => ({ owner: user._id, key: `${company}|${title}`, company, title, via, confirmed, at: new Date() });
        await JobDone.create([row("Acme", "linkedin", "A"), row("acme ", "company", "B"), row("Acme", "company", "C", false), row("Zed (I) Ltd", "naukri", "D"), row("Nope", "refused", "E"), row("Acme Pvt. Ltd.", "company", "G")]);
        const get = (q) => request(app).get("/linkedin/companies").query(q).set("Authorization", `Bearer ${token}`);
        const all = await get({});
        assert.equal(all.status, 200);
        assert.deepEqual(all.body.totals, { companies: 2, easy: 2, company: 2, unconfirmed: 1, total: 4 });
        assert.equal(all.body.companies.find((c) => c.name.trim().toLowerCase() === "acme").total, 3);
        const acme = all.body.companies.find((c) => c.name.trim().toLowerCase().startsWith("acme"));
        assert.equal(acme.forms.length, 4, "'Acme Pvt. Ltd.' and 'Acme' are one company; every form sent to it is listed");
        assert.deepEqual(acme.forms.map((f) => f.title).sort(), ["A", "B", "C", "G"]);
        const applied = await request(app).get("/linkedin/applied").query({ type: "company" }).set("Authorization", `Bearer ${token}`);
        assert.ok(applied.body.jobs.length >= 3 && applied.body.jobs.every((j) => j.forms === 3), "every row says how many forms its company has had (B, C and G are company forms)");
        assert.equal((await get({ q: "(I)" })).body.totals.companies, 1);
    });
});

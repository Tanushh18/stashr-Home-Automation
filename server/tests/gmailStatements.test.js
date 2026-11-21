const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");
const fs = require("fs");
const path = require("path");
const jwt = require("jsonwebtoken");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.HOME_ROUTING = "off";
process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";

const app = require("../app");
const User = require("../models/schema");
const GmailLink = require("../models/gmailLink");
const gmailRouter = require("../router/expensesGmail");
const moneyRouter = require("../router/expenses");
const gm = require("../utils/gmailStatements");

const PDF = fs.readFileSync(path.join(__dirname, "fixtures", "pdf", "statement-aes-256.pdf"));      // locked, password secret123
const PLAIN_TEXT_PDF = fs.readFileSync(path.join(__dirname, "fixtures", "pdf", "statement-plain.pdf"));
const NOW = Date.parse("2026-11-21T12:00:00+05:30");
const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const REFRESH = "refresh-token-value-1234";

// A pretend Google and Gmail: one mail with one PDF attachment.
function fakeGoogle({ pdf = PDF, mails = ["m1"], scope = gm.SCOPE, refresh = REFRESH } = {}) {
    const calls = [];
    const f = async (url, opts = {}) => {
        const u = String(url); calls.push(u);
        const json = (data, ok = true, status = 200) => ({ ok, status, json: async () => data });
        if (u.startsWith("https://oauth2.googleapis.com/token")) { const body = String(opts.body || ""); return body.includes("authorization_code") ? json({ access_token: "at", refresh_token: refresh, scope: `openid email ${scope}` }) : json({ access_token: "at" }); }
        if (u.includes("userinfo")) return json({ email: "ana@gmail.example" });
        if (u.includes("/messages?")) return json({ messages: mails.map((id) => ({ id })) });
        if (u.includes("/attachments/")) return json({ data: b64url(pdf) });
        if (/\/messages\/[^/?]+\?format=full/.test(u)) return json({ payload: { mimeType: "multipart/mixed", parts: [{ mimeType: "text/plain", body: {} }, { filename: "statement.pdf", mimeType: "application/pdf", body: { attachmentId: "att1", size: pdf.length } }] } });
        return json({}, false, 404);
    };
    f.calls = calls;
    return f;
}

let mongo, realProcess;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); realProcess = moneyRouter.processStatement; });
afterAll(async () => { moneyRouter.processStatement = realProcess; await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { for (const M of [User, GmailLink]) await M.deleteMany({}); gmailRouter._deps.now = () => NOW; });

const signUp = async (email = "ana@example.com") => {
    await request(app).post("/register").send({ name: "Ana", email, password: "master-pass", cpassword: "master-pass" });
    const res = await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" });
    return { Authorization: `Bearer ${res.body.token}` };
};
// Connects Gmail the way Google's redirect does, with the pretend Google.
async function connect(auth, g = fakeGoogle()) {
    gmailRouter._deps.fetch = g;
    const u = await User.findOne({});
    const state = jwt.sign({ uid: String(u._id), kind: "gmail", returnTo: "/money" }, process.env.SECRET_KEY, { expiresIn: "10m" });
    const r = await request(app).get("/photo-cloud/google/callback").query({ code: "abc", state });
    return { r, g };
}
const stubCheck = () => { const calls = []; moneyRouter.processStatement = async (a) => { calls.push({ source: a.source, filename: a.filename, rows: a.table.length }); return { report: { lines: 5, verified: 5, mismatched: 0, added: 0 } }; }; return calls; };

describe("Gmail statements", () => {
    test("needs a sign-in, and asks for Google access with read-only Gmail", async () => {
        expect((await request(app).get("/expenses/gmail")).status).toBe(401);
        const auth = await signUp();
        const s = await request(app).post("/expenses/gmail/start").set(auth);
        expect(s.status).toBe(200);
        expect(s.body.url).toContain("gmail.readonly");
        expect(s.body.url).toContain("access_type=offline");
    });

    test("connecting stores the token sealed; the password is saved sealed and never shown again", async () => {
        const auth = await signUp();
        const { r } = await connect(auth);
        expect(r.status).toBe(302);
        expect(r.headers.location).toContain("gmail_connected");
        const st = (await request(app).get("/expenses/gmail").set(auth)).body;
        expect(st).toMatchObject({ connected: true, email: "ana@gmail.example", hasPassword: false, sender: "fedmail@federal.bank.in", auto: true });
        const put = (await request(app).put("/expenses/gmail").set(auth).send({ password: "secret123" })).body;
        expect(put.hasPassword).toBe(true);
        expect(JSON.stringify(put)).not.toContain("secret123");
        const raw = JSON.stringify(await GmailLink.findOne({}).lean());
        expect(raw).not.toContain("secret123"); expect(raw).not.toContain(REFRESH);
        // connecting again (a new token) keeps the saved password
        await connect(auth, fakeGoogle({ refresh: "another-refresh-token" }));
        expect((await request(app).get("/expenses/gmail").set(auth)).body.hasPassword).toBe(true);
    });

    test("a refused Gmail permission connects nothing", async () => {
        const auth = await signUp();
        const { r } = await connect(auth, fakeGoogle({ scope: "https://www.googleapis.com/auth/userinfo.email" }));
        expect(r.headers.location).toContain("missing_scope");
        expect((await request(app).get("/expenses/gmail").set(auth)).body.connected).toBe(false);
    });

    test("a statement mail is opened with the saved password and checked once", async () => {
        const auth = await signUp();
        const { g } = await connect(auth);
        await request(app).put("/expenses/gmail").set(auth).send({ password: "secret123" });
        const calls = stubCheck();
        const r = await request(app).post("/expenses/gmail/import").set(auth);
        expect(r.status).toBe(200);
        expect(r.body.result).toMatchObject({ found: 1, checked: 1, failed: 0 });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ source: "pdf", filename: "statement.pdf" });
        expect(calls[0].rows > 10).toBe(true);
        expect(g.calls.some((u) => u.includes("from%3Afedmail%40federal.bank.in"))).toBe(true);
        // the same mail is not checked again
        const again = (await request(app).post("/expenses/gmail/import").set(auth)).body.result;
        expect(again).toMatchObject({ checked: 0, skipped: 1 });
        expect(calls).toHaveLength(1);
    });

    test("with no password, or a wrong one, the mail waits and is read once the password is right", async () => {
        const auth = await signUp();
        await connect(auth);
        const calls = stubCheck();
        const none = (await request(app).post("/expenses/gmail/import").set(auth)).body.result;
        expect(none.failed).toBe(1); expect(none.message).toContain("no PDF password");
        await request(app).put("/expenses/gmail").set(auth).send({ password: "nope" });
        const wrong = (await request(app).post("/expenses/gmail/import").set(auth)).body.result;
        expect(wrong.message).toContain("did not open it");
        expect(calls).toHaveLength(0);
        await request(app).put("/expenses/gmail").set(auth).send({ password: "secret123" });
        const ok = (await request(app).post("/expenses/gmail/import").set(auth)).body.result;
        expect(ok.checked).toBe(1);
        expect(calls).toHaveLength(1);
    });

    test("a PDF with no lock needs no password, and a mail without a PDF is ignored", async () => {
        const auth = await signUp();
        await connect(auth, fakeGoogle({ pdf: PLAIN_TEXT_PDF }));
        const calls = stubCheck();
        expect((await request(app).post("/expenses/gmail/import").set(auth)).body.result.checked).toBe(1);
        expect(calls).toHaveLength(1);
        expect(gm.pdfParts({ parts: [{ filename: "a.png", body: { attachmentId: "x" } }, { parts: [{ filename: "S.PDF", body: { attachmentId: "y", size: 4 } }] }] })).toEqual([{ id: "y", filename: "S.PDF", size: 4 }]);
    });

    test("the sender and the on/off switch are checked and saved; disconnect forgets everything", async () => {
        const auth = await signUp();
        await connect(auth);
        expect((await request(app).put("/expenses/gmail").set(auth).send({ sender: "not an address" })).status).toBe(400);
        const ok = (await request(app).put("/expenses/gmail").set(auth).send({ sender: "Alerts@Bank.example", auto: false })).body;
        expect(ok).toMatchObject({ sender: "alerts@bank.example", auto: false });
        expect((await request(app).delete("/expenses/gmail").set(auth)).status).toBe(200);
        expect(await GmailLink.countDocuments({})).toBe(0);
        expect((await request(app).post("/expenses/gmail/import").set(auth)).status).toBe(400);
    });

    test("the automatic look runs about every 6 hours, only when switched on", async () => {
        const auth = await signUp();
        await connect(auth);
        await request(app).put("/expenses/gmail").set(auth).send({ password: "secret123" });
        const calls = stubCheck();
        expect(await gmailRouter.autoTick()).toBe(1);
        expect(calls).toHaveLength(1);
        expect(await gmailRouter.autoTick()).toBe(0);                        // just looked
        gmailRouter._deps.now = () => NOW + 5 * 3600 * 1000;
        expect(await gmailRouter.autoTick()).toBe(0);                        // 5 hours: not yet
        gmailRouter._deps.now = () => NOW + 7 * 3600 * 1000;
        await GmailLink.updateOne({}, { $set: { auto: false } });
        expect(await gmailRouter.autoTick()).toBe(0);                        // switched off
        await GmailLink.updateOne({}, { $set: { auto: true, seen: [] } });
        expect(await gmailRouter.autoTick()).toBe(1);
    });
});

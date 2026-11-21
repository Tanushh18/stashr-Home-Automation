// SMS scanning: one payment seen twice is one entry, two real payments stay two; a same-minute debit and credit are hidden from the list.
const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";

const app = require("../app");
const User = require("../models/schema");
const ExpenseSettings = require("../models/expenseSettings");
const ExpenseTx = require("../models/expenseTx");

let mongo;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { for (const M of [User, ExpenseSettings, ExpenseTx]) await M.deleteMany({}); });

// A day a few days ago (so the 4-month rule never matters), written the way the bank writes it: 21Oct26.
const d = new Date(Date.now() - 4 * 86400000);
const BANKDAY = `${String(d.getUTCDate()).padStart(2, "0")}${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}${String(d.getUTCFullYear()).slice(2)}`;
const MONTH = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const debit = (amt, to, hhmm, bal, ref = "") => ({ address: "VM-FEDBNK-S", date: Date.now() - 4 * 86400000, body: `Debited Rs ${amt}.00 from a/c X9229 on ${BANKDAY} ${hhmm} via UPI to ${to}.${ref ? ` Ref ${ref}.` : ""}Bal Rs ${bal}.00. Not you?Call 18004251199 -Federal Bank` });
const credit = (amt, from, hhmm, bal, ref = "") => ({ address: "VM-FEDBNK-S", date: Date.now() - 4 * 86400000, body: `Credited Rs ${amt}.00 to a/c X9229 on ${BANKDAY} ${hhmm} via UPI from ${from}.${ref ? ` Ref ${ref}.` : ""}Bal Rs ${bal}.00 -Federal Bank` });

const signUp = async () => {
    await request(app).post("/register").send({ name: "Ana", email: "ana@example.com", password: "master-pass", cpassword: "master-pass" });
    const res = await request(app).post("/login").send({ email: "ana@example.com", password: "master-pass", client: "mobile" });
    const auth = { Authorization: `Bearer ${res.body.token}` };
    await request(app).post("/expenses/start").set(auth).send({ date: `${MONTH}-01` });
    return auth;
};
const send = (auth, messages) => request(app).post("/expenses/sms").set(auth).send({ messages });
const list = async (auth) => (await request(app).get(`/expenses?month=${MONTH}`).set(auth)).body;

describe("scanning messages", () => {
    test("two payments of the same amount to the same place in the same minute are both kept; the same message twice is one", async () => {
        const auth = await signUp();
        const r = await send(auth, [debit(10, "Chai Shop", "19:42", "2490"), debit(10, "Chai Shop", "19:42", "2480"), debit(10, "Chai Shop", "19:42", "2480")]);
        expect(r.body.added).toBe(2);
        expect(r.body.duplicates).toBe(1);
        expect((await list(auth)).rows).toHaveLength(2);
        expect((await send(auth, [debit(10, "Chai Shop", "19:42", "2490"), debit(10, "Chai Shop", "19:42", "2480")])).body.added).toBe(0);    // scanning the inbox again adds nothing
        expect((await list(auth)).rows).toHaveLength(2);
    });
});

describe("a debit and a credit at the same minute", () => {
    test("are hidden from the list and the totals, the others stay, sorted by date and time", async () => {
        const auth = await signUp();
        await send(auth, [debit(500, "Shop A", "10:15", "9460", "111111111111"), credit(500, "Shop A", "10:15", "9960", "222222222222"), debit(40, "Cafe", "09:00", "9960", "333333333333"), debit(60, "Cafe", "21:30", "9900", "444444444444")]);
        const body = await list(auth);
        expect(body.rows.map((t) => t.time)).toEqual(["21:30", "09:00"]);        // newest first
        expect(body.reversedPairs).toBe(1);
        expect(body.totals.debit).toBe(100);                                     // 40 + 60 only
        expect(body.totals.credit).toBe(0);
    });
});

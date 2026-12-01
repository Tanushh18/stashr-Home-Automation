const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.HOME_ROUTING = "off";

const app = require("../app");
const User = require("../models/schema");
const Bill = require("../models/bill");
const ExpenseTx = require("../models/expenseTx");
const bills = require("../utils/bills");

// The tests pretend it is 12:00 noon India time on this fixed day, whatever the real date is.
const TODAY = "2026-06-10";
const NOON = Date.parse(`${TODAY}T06:30:00Z`);
const at = (day, hhmm = "12:00") => Date.parse(`${day}T${hhmm}:00+05:30`);

let mongo;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { app.set("billsNow", () => NOON); for (const M of [User, Bill, ExpenseTx]) await M.deleteMany({}); });

const signUp = async (email = "ana@example.com") => {
    await request(app).post("/register").send({ name: "Ana", email, password: "master-pass", cpassword: "master-pass" });
    const res = await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" });
    return { Authorization: `Bearer ${res.body.token}` };
};
const add = (auth, o = {}) => request(app).post("/bills").set(auth).send({ name: "Electricity", dueDate: "2026-06-12", account: "150322009", amount: 1284.5, ...o });

describe("bill helpers", () => {
    test("state of a bill is worked out from the given day", () => {
        expect(bills.stateOf({ status: "unpaid", dueDate: "2026-06-09" }, TODAY).state).toBe("overdue");
        expect(bills.stateOf({ status: "unpaid", dueDate: TODAY }, TODAY).state).toBe("today");
        expect(bills.stateOf({ status: "unpaid", dueDate: "2026-06-13" }, TODAY).state).toBe("soon");
        expect(bills.stateOf({ status: "unpaid", dueDate: "2026-06-14" }, TODAY).state).toBe("later");
        expect(bills.stateOf({ status: "paid", dueDate: "2026-06-01" }, TODAY).state).toBe("paid");
    });
    test("next month keeps the day as far as the month allows", () => {
        expect(bills.addMonth("2026-01-31")).toBe("2026-02-28");
        expect(bills.addMonth("2026-12-15")).toBe("2027-01-15");
    });
    test("reads an electricity bill (DHBVN style) and ignores the last-payment amount", () => {
        const r = bills.parseBillText("K No.: 1503 2200 9   Meter 77\nBill Issue Date: 05/11/2026\nLast Payment Details Amount 900 Receipt 12\nTotal Payable Amount (A+B+C) Rs 1,284.50\nDue Date: 15-11-2026");
        expect(r).toMatchObject({ amount: 1284.5, dueDate: "2026-11-15", billDate: "2026-11-05", account: "1503 2200 9" });
        expect(bills.parseBillText("Hello there").found).toBe(false);
    });
    test("dates without a year are not guessed", () => { expect(bills.firstDate("pay by 15 Nov")).toBe(""); });
});

describe("bills API", () => {
    test("needs a sign-in", async () => { expect((await request(app).get("/bills")).status).toBe(401); });

    test("add, list sorted by due date, edit and delete", async () => {
        const auth = await signUp();
        await add(auth, { name: "Water", dueDate: "2026-06-30" });
        const e = (await add(auth)).body;
        expect(e.account).toBe("150322009");
        const list = (await request(app).get("/bills").set(auth)).body;
        expect(list.today).toBe(TODAY);
        expect(list.bills.map((b) => b.name)).toEqual(["Electricity", "Water"]);
        expect(list.due.map((b) => b.name)).toEqual(["Electricity"]);
        const p = await request(app).patch(`/bills/${e.id}`).set(auth).send({ dueDate: "2026-06-05", notes: "autopay off" });
        expect(p.body.state).toBe("overdue");
        expect(p.body.notes).toBe("autopay off");
        expect(p.body.account).toBe("150322009");           // untouched by an edit that did not mention it
        expect((await request(app).delete(`/bills/${e.id}`).set(auth)).status).toBe(200);
        expect((await request(app).get("/bills").set(auth)).body.bills).toHaveLength(1);
    });

    test("pages unpaid and paid bills independently, and clamps a page past the end", async () => {
        const auth = await signUp();
        const user = await User.findOne({ email: "ana@example.com" }).lean();
        const unpaid = Array.from({ length: 23 }, (_, i) => ({
            owner: user._id, name: "Unpaid " + i,
            dueDate: new Date(Date.UTC(2026, 5, 11 + i)).toISOString().slice(0, 10),
            status: "unpaid", enc: ""
        }));
        const paid = Array.from({ length: 3 }, (_, i) => ({
            owner: user._id, name: "Paid " + i,
            dueDate: "2026-06-01", paidAt: new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10),
            status: "paid", enc: ""
        }));
        await Bill.insertMany([...unpaid, ...paid]);

        const page2 = await request(app).get("/bills?status=unpaid&page=2&pageSize=10").set(auth);
        expect(page2.status).toBe(200);
        expect(page2.body).toMatchObject({ total: 23, page: 2, pages: 3, pageSize: 10 });
        expect(page2.body.bills).toHaveLength(10);
        expect(page2.body.bills.every((b) => b.status === "unpaid")).toBe(true);

        const paidPage = await request(app).get("/bills?status=paid&page=2&pageSize=2").set(auth);
        expect(paidPage.status).toBe(200);
        expect(paidPage.body).toMatchObject({ total: 3, page: 2, pages: 2, pageSize: 2 });
        expect(paidPage.body.bills).toHaveLength(1);
        expect(paidPage.body.bills[0].status).toBe("paid");

        const pastEnd = await request(app).get("/bills?status=unpaid&page=99&pageSize=10").set(auth);
        expect(pastEnd.body.page).toBe(3);
        expect(pastEnd.body.bills).toHaveLength(3);
        expect((await request(app).get("/bills?status=archived&page=1").set(auth)).status).toBe(400);

        // Calls without ?page keep the original combined response for older apps and dashboard cards.
        const legacy = await request(app).get("/bills").set(auth);
        expect(legacy.body.bills).toHaveLength(26);
        expect(legacy.body.total).toBeUndefined();
    });

    test("checks the fields", async () => {
        const auth = await signUp();
        expect((await add(auth, { name: "" })).status).toBe(400);
        expect((await add(auth, { dueDate: "2026-02-31" })).status).toBe(400);
        expect((await add(auth, { amount: -4 })).status).toBe(400);
        expect((await add(auth, { billDate: "2026-06-20" })).status).toBe(400);
        expect((await request(app).patch("/bills/nope").set(auth).send({})).status).toBe(404);
    });

    test("the account number is stored sealed, and the banner list does not carry it", async () => {
        const auth = await signUp();
        await add(auth);
        const raw = await Bill.findOne({}).lean();
        expect(JSON.stringify(raw)).not.toContain("150322009");
        expect(raw.enc).toMatch(/^gcm:/);
        const due = (await request(app).get("/bills/due").set(auth)).body;
        expect(due.due).toHaveLength(1);
        expect(JSON.stringify(due)).not.toContain("150322009");
    });

    test("a bill belongs to its owner", async () => {
        const a = await signUp(), b = await signUp("bo@example.com");
        const e = (await add(a)).body;
        expect((await request(app).patch(`/bills/${e.id}`).set(b).send({ name: "x" })).status).toBe(404);
        expect((await request(app).delete(`/bills/${e.id}`).set(b)).status).toBe(404);
        expect((await request(app).get("/bills").set(b)).body.bills).toHaveLength(0);
    });

    test("paying adds a Money expense and marks the bill; undo removes both", async () => {
        const auth = await signUp();
        const e = (await add(auth)).body;
        const paid = await request(app).post(`/bills/${e.id}/pay`).set(auth).send({});
        expect(paid.status).toBe(200);
        expect(paid.body.bill).toMatchObject({ status: "paid", paidAt: TODAY, paidAmount: 1284.5, inMoney: true });
        const money = (await request(app).get(`/expenses?month=${TODAY.slice(0, 7)}`).set(auth)).body;
        const rows = JSON.stringify(money);
        expect(rows).toContain("Electricity");
        expect(rows).not.toContain("150322009");
        expect((await request(app).post(`/bills/${e.id}/pay`).set(auth).send({})).status).toBe(409);
        expect((await request(app).get("/bills/due").set(auth)).body.due).toHaveLength(0);
        const undo = await request(app).post(`/bills/${e.id}/unpay`).set(auth);
        expect(undo.body.status).toBe("unpaid");
        expect(await ExpenseTx.countDocuments({})).toBe(0);
    });

    test("a bill with no amount asks for one when paid", async () => {
        const auth = await signUp();
        const e = (await add(auth, { amount: "" })).body;
        expect((await request(app).post(`/bills/${e.id}/pay`).set(auth).send({})).status).toBe(400);
        const ok = await request(app).post(`/bills/${e.id}/pay`).set(auth).send({ amount: 500, date: "2026-06-09" });
        expect(ok.body.bill).toMatchObject({ paidAmount: 500, paidAt: "2026-06-09" });
        expect((await request(app).post(`/bills/${e.id}/pay`).set(auth).send({ amount: 5, date: "2026-07-30" })).status).toBe(409);
    });

    test("a monthly bill makes next month's when paid", async () => {
        const auth = await signUp();
        const e = (await add(auth, { repeat: true, dueDate: "2026-06-30" })).body;
        const r = (await request(app).post(`/bills/${e.id}/pay`).set(auth).send({})).body;
        expect(r.next).toMatchObject({ dueDate: "2026-07-30", status: "unpaid", repeat: true, account: "150322009" });
        expect((await request(app).get("/bills").set(auth)).body.bills).toHaveLength(2);
    });

    test("reads pasted bill text", async () => {
        const auth = await signUp();
        const r = await request(app).post("/bills/read").set(auth).send({ text: "Consumer No: 1503220091\nAmount Payable: Rs. 640\nDue Date: 12/06/2026" });
        expect(r.body).toMatchObject({ amount: 640, dueDate: "2026-06-12", account: "1503220091" });
        expect((await request(app).post("/bills/read").set(auth).send({ text: "" })).status).toBe(400);
    });
});

describe("daily Telegram note", () => {
    const run = async (now, sent) => bills.dailyNote({ now, send: async (owner, text) => { sent.push(text); return true; } });

    test("goes once a day, from 09:00, only for overdue or due-soon bills, without the account number", async () => {
        const auth = await signUp();
        await add(auth, { name: "Soon", dueDate: "2026-06-12" });
        await add(auth, { name: "Late", dueDate: "2026-06-08" });
        await add(auth, { name: "Far", dueDate: "2026-07-20" });
        const sent = [];
        expect(await run(at(TODAY, "08:30"), sent)).toBe(0);          // too early
        expect(await run(at(TODAY, "09:05"), sent)).toBe(1);
        expect(sent[0]).toContain("Soon"); expect(sent[0]).toContain("Late"); expect(sent[0]).not.toContain("Far");
        expect(sent[0]).toContain("overdue by 2 days");
        expect(sent[0]).not.toContain("150322009");
        expect(await run(at(TODAY, "15:00"), sent)).toBe(0);          // already told today
        expect(await run(at("2026-06-11", "09:00"), sent)).toBe(1);   // and again the next day
        expect(sent).toHaveLength(2);
    });

    test("a failed send is tried again later the same day, and paid bills are not mentioned", async () => {
        const auth = await signUp();
        const a = (await add(auth, { name: "Gas" })).body;
        await add(auth, { name: "Net", dueDate: "2026-06-11" });
        await request(app).post(`/bills/${a.id}/pay`).set(auth).send({});
        expect(await bills.dailyNote({ now: at(TODAY, "10:00"), send: async () => false })).toBe(0);
        const sent = [];
        expect(await run(at(TODAY, "10:01"), sent)).toBe(1);
        expect(sent[0]).toContain("Net"); expect(sent[0]).not.toContain("Gas");
    });
});

describe("WhatsApp group reminders", () => {
    const wa = require("../utils/billsWhatsapp");
    const tick = async (now, sent, ok = true) => wa.groupTick({ now, send: async (owner, group, text) => { sent.push({ group, text }); return ok; } });

    test("nothing is sent until a group is saved; then each step goes once, from 09:00, without the account number", async () => {
        const auth = await signUp();
        await add(auth, { name: "Power", dueDate: "2026-06-13", amount: 2340 });
        const sent = [];
        expect(await tick(at(TODAY, "10:00"), sent)).toBe(0);                      // no group yet
        expect((await request(app).put("/bills/settings").set(auth).send({ group: "We three", days: [3, 1, 0] })).body.group).toBe("We three");
        expect(await tick(at(TODAY, "08:00"), sent)).toBe(0);                      // too early
        expect(await tick(at(TODAY, "10:00"), sent)).toBe(1);                      // 3 days before
        expect(await tick(at(TODAY, "10:01"), sent)).toBe(0);                      // not twice
        expect(sent[0].group).toBe("We three");
        expect(sent[0].text).toContain("Power"); expect(sent[0].text).toContain("2,340"); expect(sent[0].text).toContain("13 Jun 2026");
        expect(sent[0].text).not.toContain("150322009");
        expect(await tick(at("2026-06-12", "10:00"), sent)).toBe(1);               // 1 day before
        expect(await tick(at("2026-06-13", "10:00"), sent)).toBe(1);               // the day
        expect(await tick(at("2026-06-15", "10:00"), sent)).toBe(1);               // overdue, once
        expect(await tick(at("2026-06-16", "10:00"), sent)).toBe(0);
    });

    test("a failed send (tablet offline) is tried again; a paid bill is not reminded", async () => {
        const auth = await signUp();
        const b = (await add(auth, { name: "Gas", dueDate: "2026-06-11" })).body;
        await request(app).put("/bills/settings").set(auth).send({ group: "We three" });
        const sent = [];
        expect(await tick(at(TODAY, "10:00"), sent, false)).toBe(0);
        expect(await tick(at(TODAY, "10:01"), sent, true)).toBe(1);
        const c = (await add(auth, { name: "Net", dueDate: "2026-06-11" })).body;
        await request(app).post(`/bills/${c.id}/pay`).set(auth).send({});
        expect(await tick(at(TODAY, "10:02"), sent)).toBe(0);
        expect(b.id).toBeTruthy();
    });
});

describe("bills are marked paid when their payment is already in Money", () => {
    test("a matching debit settles the bill, Undo keeps the bank entry and stops matching", async () => {
        const auth = await signUp();
        const real = Date.now();
        app.set("billsNow", () => real);
        const day = (n) => new Date(real + 5.5 * 3600000 + n * 86400000).toISOString().slice(0, 10);
        const bill = (await add(auth, { name: "Electricity - DHBVN", dueDate: day(3), amount: 2340, repeat: true })).body;
        expect((await request(app).get("/bills").set(auth)).body.bills[0].status).toBe("unpaid");
        await request(app).post("/expenses/manual").set(auth).send({ type: "Debit", amount: 2340, date: day(-1), merchant: "DHBVN Billdesk" });
        app.get("billsNow");                                                       // the once-a-minute guard is per clock reading
        app.set("billsNow", () => real + 120000);
        const list = (await request(app).get("/bills").set(auth)).body.bills;
        const paid = list.find((x) => x.id === bill.id);
        expect(paid.status).toBe("paid"); expect(paid.autoPaid).toBe(true); expect(paid.inMoney).toBe(false);
        expect(list.filter((x) => x.status === "unpaid").length).toBe(1);          // next month's, made by the repeat
        expect(await ExpenseTx.countDocuments({})).toBe(1);                        // no second Money entry
        await request(app).post(`/bills/${bill.id}/unpay`).set(auth).send({});
        expect(await ExpenseTx.countDocuments({})).toBe(1);                        // the bank entry stays
        app.set("billsNow", () => real + 300000);
        expect((await request(app).get("/bills").set(auth)).body.bills.find((x) => x.id === bill.id).status).toBe("unpaid");
    });
});

describe("keep every Money entry for life", () => {
    test("off: a 6-month-old entry is refused; on: it is kept with no expiry; off again: the 4-month rule returns", async () => {
        const auth = await signUp();
        const old = new Date(Date.now() + 5.5 * 3600000 - 200 * 86400000).toISOString().slice(0, 10);
        const body = { type: "Debit", amount: 321, date: old, merchant: "Old shop" };
        expect((await request(app).post("/expenses/manual").set(auth).send(body)).status).toBe(400);
        const on = await request(app).put("/expenses/forever").set(auth).send({ on: true });
        expect(on.body.keepForever).toBe(true); expect(on.body.retention).toBe("Kept for life");
        expect((await request(app).post("/expenses/manual").set(auth).send(body)).status).toBe(200);
        expect((await ExpenseTx.findOne({})).expireAt.getUTCFullYear()).toBe(2200);
        const off = await request(app).put("/expenses/forever").set(auth).send({ on: false });
        expect(off.body.keepForever).toBe(false);
        expect((await ExpenseTx.findOne({})).expireAt.getUTCFullYear() < 2100).toBe(true);
    });
});

describe("deleting a manual entry", () => {
    test("only an entry added by hand can be deleted", async () => {
        const auth = await signUp();
        const day = new Date(Date.now() + 5.5 * 3600000 - 86400000).toISOString().slice(0, 10);
        expect((await request(app).post("/expenses/manual").set(auth).send({ type: "Debit", amount: 150, date: day, merchant: "Tea stall" })).status).toBe(200);
        const tx = (await request(app).get("/expenses").set(auth)).body.rows.find((r) => r.amount === 150);
        expect((await request(app).delete("/expenses/manual").set(auth).send({})).status).toBe(400);
        // an entry that came from a statement is refused (it would only come back)
        const user = await User.findOne({ email: "ana@example.com" });
        const st = require("../utils/expenseStore").dbStore(user._id, await user.getDataKey());
        const ex = require("../utils/expenses");
        await st.append([ex.makeTx({ date: day, time: "", amount: 777, type: "Debit", counterparty: "Shop", method: "UPI", ref: "STMTDEL1" }, "Other", "Statement", "Verified", "", 0, [])]);
        const sRow = (await request(app).get("/expenses").set(auth)).body.rows.find((r) => r.amount === 777);
        const refused = await request(app).delete("/expenses/manual").set(auth).send({ index: sRow.index });
        expect(refused.status).toBe(400); expect(refused.body.error).toMatch(/added by hand/);
        const ok = await request(app).delete("/expenses/manual").set(auth).send({ index: tx.index });
        expect(ok.status).toBe(200);
        expect((await request(app).get("/expenses").set(auth)).body.rows.find((r) => r.amount === 150)).toBe(undefined);
        expect((await request(app).delete("/expenses/manual").set(auth).send({ index: tx.index })).status).toBe(404);
    });
});

describe("editing the amount of a manual entry", () => {
    test("only entries added by hand can be edited", async () => {
        const auth = await signUp();
        const day = new Date(Date.now() + 5.5 * 3600000 - 86400000).toISOString().slice(0, 10);
        expect((await request(app).post("/expenses/manual").set(auth).send({ type: "Credit", amount: 292, date: day, merchant: "Unknown" })).status).toBe(200);
        const list = (await request(app).get("/expenses").set(auth)).body;
        const tx = list.rows.find((r) => r.amount === 292);
        expect((await request(app).put("/expenses/amount").set(auth).send({ index: tx.index, amount: 0 })).status).toBe(400);
        const ok = await request(app).put("/expenses/amount").set(auth).send({ index: tx.index, amount: 291.73 });
        expect(ok.status).toBe(200); expect(ok.body.amount).toBe(291.73);
        const after = (await request(app).get("/expenses").set(auth)).body.rows.find((r) => r.index === tx.index);
        expect(after.amount).toBe(291.73); expect(after.note).toContain("was 292");
        // an entry that did not come from a manual add is refused
        await ExpenseTx.deleteMany({});
        expect((await request(app).put("/expenses/amount").set(auth).send({ index: tx.index, amount: 5 })).status).toBe(404);
    });
});

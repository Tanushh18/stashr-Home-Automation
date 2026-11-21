const { describe, test, before: beforeAll, after: afterAll } = require("node:test");
const expect = require("./expect");
const crypto = require("crypto");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const ex = require("../utils/expenses");
const stores = require("../utils/expenseStore");
const { processStatement } = require("../utils/statementRun");

let mongo;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

// A refund has the SAME bank reference and amount as the payment it undoes. Both are real lines of the statement.
const lines = [
    { date: "2026-01-15", desc: "UPI/DR/089867427513/Shop", amount: 1, type: "Debit", balance: 99, ref: "089867427513" },
    { date: "2026-01-16", desc: "UPIOUT/089867427513 /UPI4W/5817", amount: 1, type: "Credit", balance: 100, ref: "089867427513" },
    { date: "2026-01-17", desc: "UPI/DR/111111111111/Tea", amount: 20, type: "Debit", balance: 80, ref: "111111111111" }
];

describe("a refund and the payment it undoes share a reference", () => {
    test("both are stored, and checking the same statement again changes nothing", async () => {
        const st = stores.dbStore(new mongoose.Types.ObjectId(), crypto.randomBytes(32), { forever: true });
        const run = () => processStatement({ s: {}, st, copy: null, lines, source: "pdf", rules: [], cutoff: "1970-01-01" });
        const first = (await run()).report;
        expect(first.added).toBe(3);
        expect((await st.list()).length).toBe(3);                       // the credit was not dropped as a repeat of the debit
        const again = (await run()).report;
        expect(again.added).toBe(0); expect(again.mismatched).toBe(0); expect(again.verified).toBe(3);
        const rows = await st.list();
        expect(rows.length).toBe(3);
        expect(rows.filter((t) => t.type === "Credit").length).toBe(1); // the types were not swapped
        expect(rows.find((t) => t.type === "Credit").date).toBe("2026-01-16");
    });
    test("with keep-for-life the statement is not cut at the SMS start date", async () => {
        const run = async (s) => (await processStatement({ s, st: stores.dbStore(new mongoose.Types.ObjectId(), crypto.randomBytes(32), { forever: true }), copy: null, lines, source: "pdf", rules: [], cutoff: "1970-01-01" })).report;
        expect((await run({ startDate: "2026-01-16" })).lines).toBe(2);                       // SMS start date applies
        expect((await run({ startDate: "2026-01-16", keepForever: true })).lines).toBe(3);    // every row of the statement
    });
    test("reconcile pairs a same-reference line with the entry of its own type first", () => {
        const rows = [
            { index: "1", date: "2026-01-16", type: "Credit", amount: 1, ref: "089867427513", merchant: "", balance: 100, status: "Unverified", source: "Statement", flags: [] },
            { index: "2", date: "2026-01-15", type: "Debit", amount: 1, ref: "089867427513", merchant: "", balance: 99, status: "Unverified", source: "Statement", flags: [] }
        ];
        const r = ex.reconcile(rows, lines.slice(0, 2), [], {});
        expect(r.report.mismatched).toBe(0);
        expect(r.updates.every((u) => !/Corrected/.test(u.note || ""))).toBe(true);
    });
});

describe("a small mismatch is corrected from the statement", () => {
    const entry = (o) => ({ index: "1", date: "2026-11-18", time: "", type: "Credit", amount: 292, merchant: "Unknown", ref: "", balance: null, status: "Confirmed", source: "Manual", flags: [], category: "Other", method: "Manual", note: "", account: "" , ...o });
    const line = { date: "2026-11-18", desc: "UPIOUT/186207154574 /UPI4Wv4jtn6YyI/5411", amount: 291.73, type: "Credit", balance: 13514.78, ref: "186207154574" };

    test("a hand-typed 292 becomes the statement's 291.73 and nothing is added", () => {
        const r = ex.reconcile([entry()], [line], [], {});
        expect(r.additions.length).toBe(0);
        const u = r.updates.find((x) => x.index === "1");
        expect(u.fields.amount).toBe(291.73);
        expect(u.fields.ref).toBe("186207154574");
        expect(/amount 292/.test(u.fields.note)).toBe(true);
    });
    test("it must be the same payment: another name, or a time hours apart, is not matched", () => {
        expect(ex.reconcile([entry({ merchant: "Ramesh Traders" })], [{ ...line, desc: "UPI/CR/186207154574/Sunita Stores" }], [], {}).additions.length).toBe(1);
        expect(ex.reconcile([entry({ time: "09:00" })], [{ ...line, time: "19:00" }], [], {}).additions.length).toBe(1);
        expect(ex.reconcile([entry({ time: "09:00" })], [{ ...line, time: "09:05" }], [], {}).additions.length).toBe(0);
        const u = ex.reconcile([entry()], [line], [], {}).updates[0];
        expect(u.fields.note).toContain("matched to statement line 2026-11-18 186207154574");
    });
    test("a day either side counts, a bigger difference or another type does not", () => {
        expect(ex.reconcile([entry({ date: "2026-11-17" })], [line], [], {}).additions.length).toBe(0);
        expect(ex.reconcile([entry({ amount: 300 })], [line], [], {}).additions.length).toBe(1);
        expect(ex.reconcile([entry({ type: "Debit" })], [line], [], {}).additions.length).toBe(1);
    });
    test("two entries that fit the same line are left alone", () => {
        const r = ex.reconcile([entry(), entry({ index: "2", amount: 291.9 })], [line], [], {});
        expect(r.additions.length).toBe(1);
    });
});

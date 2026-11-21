// Same-minute debit+credit pairs are hidden, a statement's time is read, and two real payments are not merged into one.
const { describe, test } = require("node:test");
const expect = require("./expect");
const ex = require("../utils/expenses");

const tx = (o) => ({ index: o.index, date: "2026-11-10", time: "", amount: 100, type: "Debit", merchant: "Shop", category: "Other", status: "Unverified", ref: "", balance: null, source: "SMS", ...o });

describe("debit and credit at the same minute", () => {
    test("pair up and are hidden; each entry is used once", () => {
        const rows = [tx({ index: "a", time: "10:15" }), tx({ index: "b", time: "10:15", type: "Credit" }), tx({ index: "c", time: "10:15" })];
        const r = ex.reversedPairs(rows);
        expect([...r.hidden].sort()).toEqual(["a", "b"]);          // c has nothing to cancel with
    });
    test("different amount, minute or day, or no time, or a doubtful entry never pair", () => {
        const base = tx({ index: "a", time: "10:15" });
        for (const other of [tx({ index: "b", time: "10:16", type: "Credit" }), tx({ index: "b", time: "10:15", type: "Credit", amount: 101 }), tx({ index: "b", time: "10:15", type: "Credit", date: "2026-11-11" }), tx({ index: "b", time: "", type: "Credit" }), tx({ index: "b", time: "10:15", type: "Credit", status: "Flagged" })]) {
            expect(ex.reversedPairs([base, other]).hidden.size).toBe(0);
        }
    });
    test("seconds do not matter, the minute does", () => {
        expect(ex.reversedPairs([tx({ index: "a", time: "10:15:02" }), tx({ index: "b", time: "10:15:59", type: "Credit" })]).hidden.size).toBe(2);
    });
});

describe("two payments or one", () => {
    test("the same message twice is one payment, two payments with different balance-after stay two", () => {
        const a = tx({ index: "a", time: "10:15", balance: 900 }), again = tx({ index: "b", time: "10:15", balance: 900 }), second = tx({ index: "c", time: "10:15", balance: 800 });
        expect(ex.sameTx(a, again)).toBe(true);
        expect(ex.sameTx(a, second)).toBe(false);
        expect(ex.isTwin(a, second)).toBe(false);
    });
    test("an SMS and a statement line for one payment still join", () => {
        expect(ex.isTwin(tx({ time: "10:15", balance: 900 }), tx({ source: "Statement", time: "", balance: 900 }))).toBe(true);
    });
});

describe("the time on a statement", () => {
    const header = ["Date", "Time", "Particulars", "Withdrawals", "Deposits", "Balance"];
    test("a Time column is read, and the same line without one has none", () => {
        const rows = ex.statementRows([header, ["10/11/2026", "20:04:11", "UPI/DR/123456789012/Shop", "100.00", "", "900.00"], ["11/11/2026", "", "NEFT/ABC", "", "50.00", "950.00"]]);
        expect(rows.map((r) => r.time || "")).toEqual(["20:04", ""]);
    });
    test("a time inside the date cell is read too", () => {
        const rows = ex.statementRows([["Date", "Particulars", "Withdrawals", "Deposits", "Balance"], ["10/11/2026 07:05:09", "UPI/DR/123456789012/Shop", "100.00", "", "900.00"]]);
        expect(rows[0].time).toBe("07:05");
    });
    test("the statement gives its time to a stored payment that had none, and to a payment it adds", () => {
        const stored = [{ index: "1", date: "2026-11-10", time: "", amount: 100, type: "Debit", merchant: "Shop", category: "Other", status: "Unverified", ref: "123456789012", balance: 900, source: "SMS", note: "", flags: [], method: "UPI" }];
        const stmt = [{ date: "2026-11-10", time: "20:04", desc: "UPI/DR/123456789012/Shop", amount: 100, type: "Debit", balance: 900, ref: "123456789012" }, { date: "2026-11-10", time: "21:30", desc: "UPI/DR/999999999999/Cafe", amount: 40, type: "Debit", balance: 860, ref: "999999999999" }];
        const r = ex.reconcile(stored, stmt, [], { today: "2026-11-20" });
        expect(r.updates[0].fields.time).toBe("20:04");
        expect(r.additions[0].time).toBe("21:30");
    });
});

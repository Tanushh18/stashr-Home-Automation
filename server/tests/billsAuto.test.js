const { test } = require("node:test");
const bills = require("../utils/bills");
const wa = require("../utils/billsWhatsapp");
const expect = require("./expect");

const bill = { name: "Electricity - DHBVN", amount: 2340, dueDate: "2026-11-25" };
const debit = (o) => ({ type: "Debit", date: "2026-11-20", amount: 2340, merchant: "", note: "", ref: "", flags: [], ...o });

test("a debit with the bill's amount and name is its payment", () => {
    const t = debit({ merchant: "DHBVN BILLDESK" });
    expect(bills.findPayment(bill, [t, debit({ amount: 50, merchant: "Tea" })])).toBe(t);
});
test("an exact, lone amount in the window counts even without the name", () => {
    const t = debit({ merchant: "UPI-1234" });
    expect(bills.findPayment(bill, [t])).toBe(t);
});
test("two equal debits are not guessed", () => {
    expect(bills.findPayment(bill, [debit({}), debit({ date: "2026-11-21" })])).toBe(null);
});
test("wrong amount, a credit, a far date, a flagged row or a Stashr bill entry never match", () => {
    expect(bills.findPayment(bill, [debit({ amount: 2000 }), debit({ type: "Credit" }), debit({ date: "2026-09-01" }), debit({ flags: ["balance"] }), debit({ ref: "bill:x:1" })])).toBe(null);
});
test("a bill without an amount is never matched", () => {
    expect(bills.findPayment({ ...bill, amount: null }, [debit({})])).toBe(null);
});
test("reminder key: the smallest chosen day that has come, or overdue", () => {
    expect(wa.keyFor(5, [3, 1, 0])).toBe("");
    expect(wa.keyFor(3, [3, 1, 0])).toBe("3");
    expect(wa.keyFor(2, [3, 1, 0])).toBe("3");
    expect(wa.keyFor(1, [3, 1, 0])).toBe("1");
    expect(wa.keyFor(0, [3, 1, 0])).toBe("0");
    expect(wa.keyFor(-2, [3, 1, 0])).toBe("over");
});
test("the group message has name, amount and due date but no account number", () => {
    const t = wa.groupText({ name: "Electricity", amount: 2340, dueDate: "2026-11-25", account: "999888777" }, "2026-11-22");
    expect(t.includes("Electricity")).toBe(true);
    expect(t.includes("2,340")).toBe(true);
    expect(t.includes("25 Nov 2026")).toBe(true);
    expect(t.includes("999888777")).toBe(false);
});

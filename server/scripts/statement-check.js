#!/usr/bin/env node
/**
 * Local statement check: reads a bank statement (PDF, Excel or CSV) ON THIS COMPUTER and tells you whether every balance matches.
 * No database, no network, nothing is uploaded or stored. Use it to see exactly what Stashr's reader makes of your file.
 *
 *   node scripts/statement-check.js "/path/Account_Statement.pdf"            (asks for the PDF password, hidden)
 *   node scripts/statement-check.js file.pdf --json rows.json                (also saves the rows it read, for you to look at)
 *   STATEMENT_PASSWORD=... node scripts/statement-check.js file.pdf          (password from the environment, not typed)
 *
 * It prints: how many lines were read, the date range, every line whose balance does not follow from the line above
 * (previous balance + credit - debit), the first/last balance and the closing balance of each month.
 */
const fs = require("fs");
const ex = require("../utils/expenses");
const { tableFromPdf } = require("../utils/statementPdf");
const { chainBreaks } = require("../utils/statementRun");

const args = process.argv.slice(2);
const ji = args.indexOf("--json");
const jsonOut = ji >= 0 ? args[ji + 1] || "" : "";
const file = args.find((a, i) => !a.startsWith("--") && i !== (ji >= 0 ? ji + 1 : -2));
if (!file) { console.error("Usage: node scripts/statement-check.js <statement file> [--json rows.json]"); process.exit(2); }

const askHidden = (q) => new Promise((resolve) => {
    if (!process.stdin.isTTY) { let d = ""; process.stdin.on("data", (c) => (d += c)); process.stdin.on("end", () => resolve(d.trim())); return; }
    process.stdout.write(q);
    const rl = require("readline").createInterface({ input: process.stdin, terminal: true });
    rl._writeToOutput = () => {};                       // no echo
    rl.question("", (a) => { rl.close(); process.stdout.write("\n"); resolve(a); });
});
const money = (n) => (n == null ? "-" : Number(n).toFixed(2));

(async () => {
    const bytes = fs.readFileSync(file);
    let table;
    if (bytes.subarray(0, 4).toString() === "%PDF") {
        let password = process.env.STATEMENT_PASSWORD || "";
        for (let tries = 0; ; tries++) {
            try { table = await tableFromPdf(bytes, password); break; }
            catch (e) {
                if (/locked|password/i.test(e.message) && tries < 3 && process.stdin.isTTY) { password = await askHidden(tries ? "Wrong password, try again: " : "PDF password (hidden): "); continue; }
                throw e;
            }
        }
    } else table = bytes.subarray(0, 2).toString() === "PK" ? ex.parseXlsx(bytes) : ex.parseCsv(bytes.toString("utf8"));

    const lines = ex.statementRows(table);
    const breaks = [];
    for (let i = 1; i < lines.length; i++) {
        const a = lines[i - 1], b = lines[i];
        if (a.balance == null || b.balance == null) continue;
        const want = Math.round((a.balance + (b.type === "Credit" ? b.amount : -b.amount)) * 100) / 100;
        if (Math.abs(want - b.balance) >= 0.01) breaks.push({ at: i + 1, date: b.date, time: b.time || "", desc: String(b.desc || "").slice(0, 40), type: b.type, amount: b.amount, balance: b.balance, expected: want, off: Math.round((b.balance - want) * 100) / 100 });
    }
    const noBal = lines.filter((l) => l.balance == null).length;
    const months = new Map();
    for (const l of lines) months.set(String(l.date).slice(0, 7), l);          // the last line of each month is its closing balance
    const withTime = lines.filter((l) => l.time).length;

    console.log(`Read ${lines.length} lines${lines.length ? ` from ${lines[0].date} to ${lines[lines.length - 1].date}` : ""}.`);
    console.log(`Time found on ${withTime} of them. Lines without a balance: ${noBal}.`);
    console.log(`Balance check (previous balance ± amount = balance): ${breaks.length ? `${breaks.length} line(s) DO NOT match` : "every balance matches ✓"}  [Stashr's own rule: ${chainBreaks(lines)} break(s)]`);
    for (const b of breaks.slice(0, 40)) console.log(`  line ${b.at}  ${b.date} ${b.time}  ${b.type} ${money(b.amount)}  balance ${money(b.balance)}, should be ${money(b.expected)} (off by ${money(b.off)})  ${b.desc}`);
    if (breaks.length > 40) console.log(`  … and ${breaks.length - 40} more`);
    // Month by month: opening balance (the balance before the month's first line), money in, money out, closing balance.
    // opening + in - out must equal closing, and each month must open where the last one closed.
    const per = new Map();
    lines.forEach((l, i) => {
        const m = String(l.date).slice(0, 7);
        const row = per.get(m) || { n: 0, credit: 0, debit: 0, opening: i === 0 ? (l.balance == null ? null : l.balance - (l.type === "Credit" ? l.amount : -l.amount)) : lines[i - 1].balance, closing: null };
        row.n++; if (l.type === "Credit") row.credit += l.amount; else row.debit += l.amount; row.closing = l.balance;
        per.set(m, row);
    });
    let monthBad = 0, prevClose = null;
    console.log("Month      lines   opening      money in    money out     closing   check");
    for (const [m, r] of [...per.entries()].sort()) {
        const ok = r.opening != null && r.closing != null && Math.abs(r.opening + r.credit - r.debit - r.closing) < 0.015;
        const joins = prevClose == null || r.opening == null || Math.abs(prevClose - r.opening) < 0.015;
        if (!ok || !joins) monthBad++;
        console.log(`${m}  ${String(r.n).padStart(5)}  ${money(r.opening).padStart(10)}  ${money(r.credit).padStart(11)}  ${money(r.debit).padStart(11)}  ${money(r.closing).padStart(10)}   ${ok && joins ? "✓" : `✗ ${ok ? "does not open where the last month closed" : "does not add up"}`}`);
        prevClose = r.closing;
    }
    console.log(monthBad ? `${monthBad} month(s) do not reconcile.` : "Every month reconciles: opening + money in - money out = closing, and each month opens where the last one closed ✓");
    if (lines.length >= 2 && lines[0].date > lines[lines.length - 1].date) console.log("Note: the lines are newest-first in this file; compare each month's balance with your bank's.");
    if (jsonOut) { fs.writeFileSync(jsonOut, JSON.stringify(lines, null, 1)); console.log(`Rows saved to ${jsonOut} (it has your transactions: keep it private).`); }
    process.exit(breaks.length ? 1 : 0);
})().catch((e) => { console.error("Could not read it:", e.message); process.exit(2); });

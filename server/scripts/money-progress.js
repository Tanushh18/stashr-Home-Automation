#!/usr/bin/env node
/**
 * READ-ONLY live view of the Money entries stored for one account: how many there are per month and how many are Verified.
 * It only counts the readable fields (month, date, status). It does not decrypt anything and never writes.
 * The database link is NOT in this file: set it in your own terminal first (one of MONGO_URL, DATABASE, MONGODB_URI), e.g.
 *
 *   export MONGODB_URI='mongodb+srv://...'        (typed by you, in your own terminal)
 *   node scripts/money-progress.js --email you@example.com            (one look)
 *   node scripts/money-progress.js --email you@example.com --watch    (refreshes every 3 seconds; Ctrl-C to stop)
 *
 * Run money-recheck.js in another terminal tab and watch the numbers rise.
 */
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] || "" : ""; };
const email = (get("--email") || process.env.STASHR_EMAIL || "").toLowerCase();
const watch = args.includes("--watch");
const url = process.env.MONGO_URL || process.env.DATABASE || process.env.MONGODB_URI;
if (!url) { console.error("Set your database link in this terminal first: export MONGODB_URI='mongodb+srv://...'"); process.exit(2); }
if (!email) { console.error("Give your Stashr email: --email you@example.com"); process.exit(2); }

const mongoose = require("mongoose");
const User = require("../models/schema");
const ExpenseTx = require("../models/expenseTx");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    await mongoose.connect(url, { serverSelectionTimeoutMS: 15000, readPreference: "secondaryPreferred" });
    const user = await User.findOne({ email }, { _id: 1 }).lean() || await User.findOne({ email: new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }, { _id: 1 }).lean();
    if (!user) { console.error("No account with that email."); process.exit(1); }
    console.log("Connected (read-only). Counting entries for the account…");
    let prev = -1;
    for (;;) {
        const rows = await ExpenseTx.aggregate([{ $match: { owner: user._id } }, { $group: { _id: { month: "$month", status: "$status" }, n: { $sum: 1 } } }]);
        const by = new Map();
        for (const r of rows) { const m = by.get(r._id.month) || { n: 0, verified: 0 }; m.n += r.n; if (r._id.status === "Verified") m.verified += r.n; by.set(r._id.month, m); }
        const total = [...by.values()].reduce((a, m) => a + m.n, 0);
        const time = new Date().toLocaleTimeString();
        if (total !== prev || !watch) {
            console.log(`\n[${time}] ${total} entries in ${by.size} month(s)`);
            for (const [m, v] of [...by.entries()].sort()) console.log(`  ${m}  ${String(v.n).padStart(4)} entries, ${String(v.verified).padStart(4)} verified`);
            prev = total;
        }
        if (!watch) break;
        await sleep(3000);
    }
    await mongoose.disconnect();
})().catch((e) => { console.error("Failed:", e.message); process.exit(1); });

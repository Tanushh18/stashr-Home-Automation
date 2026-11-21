#!/usr/bin/env node
/**
 * Re-checks the statement lines Stashr ALREADY saved in your account, from this computer. You sign in here (the password is typed hidden,
 * goes only to your own Stashr server over HTTPS, and is never printed or stored), then it asks the server to run "Check again with my
 * saved statements" for the whole statement and shows the progress and the result. No PDF and no PDF password are needed.
 *
 *   node scripts/money-recheck.js --api https://your-stashr-server.onrender.com --email you@example.com
 *
 * With "keep every entry for life" off it is switched on first (so every row of the statement is added, however old).
 */
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] || "" : ""; };
const api = (get("--api") || process.env.STASHR_API || "").replace(/\/+$/, "");
let email = get("--email") || process.env.STASHR_EMAIL || "";
if (!/^https:\/\//.test(api)) { console.error("Give your Stashr server address: --api https://...onrender.com"); process.exit(2); }

const readline = require("readline");
const ask = (q, hidden) => new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(q); };       // no echo of what is typed
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); resolve(a.trim()); });
});
const call = async (path, { method = "GET", body, token } = {}) => {
    const res = await fetch(api + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    if (!email) email = await ask("Stashr email: ");
    const password = await ask("Stashr password (hidden): ", true);
    let login = await call("/login", { method: "POST", body: { email, password, client: "mobile" } });
    if (login.status === 401 && login.data.twoFactorRequired) {
        const code = await ask("Authenticator code: ");
        login = await call("/login", { method: "POST", body: { email, password, client: "mobile", code } });
    }
    if (!login.ok || !login.data.token) { console.error("Sign-in failed:", login.data.error || login.status); process.exit(1); }
    const token = login.data.token;
    console.log(`Signed in as ${login.data.name || email}.`);

    const s = await call("/expenses/settings", { token });
    if (!s.ok) { console.error("Could not read Money settings:", s.data.error || s.status); process.exit(1); }
    console.log(`Storage: ${s.data.storage}; keep for life: ${s.data.keepForever ? "on" : "off"}; start date: ${s.data.startDate || "-"}`);
    if (s.data.storage !== "db") { console.error("Money is set to Google Sheet only; this script is for Stashr storage."); process.exit(1); }
    if (!s.data.keepForever) { const f = await call("/expenses/forever", { method: "PUT", body: { on: true }, token }); if (!f.ok) { console.error("Could not turn on keep-for-life:", f.data.error); process.exit(1); } console.log("Keep every entry for life: turned on."); }

    const start = await call("/expenses/statement/recheck?async=1", { method: "POST", body: {}, token });
    if (!start.ok) { console.error("Could not start:", start.data.error || start.status); process.exit(1); }
    const id = start.data.job.id;
    let last = "";
    for (;;) {
        await sleep(2000);
        const r = await call(`/expenses/statement/status?job=${encodeURIComponent(id)}`, { token });
        const j = r.data.job;
        if (!j) { console.error("The check was lost (server restarted?). Run this again."); process.exit(1); }
        const line = `${String(j.pct || 0).padStart(3)}%  ${j.text || j.stage || j.status}`;
        if (line !== last) { console.log(line); last = line; }
        if (j.status === "done") {
            const x = j.report || {};
            console.log(`\nDone. ${x.lines} statement lines (${x.from} to ${x.to}): verified ${x.verified}, corrected ${x.mismatched}, added ${x.added}, not in statement ${x.notInStatement}.`);
            for (const m of x.months || []) console.log(`  ${m.month}  ${m.match ? "✓ matches" : "DIFFERS"}`);
            console.log(x.allMonthsMatch ? "Every month matches the statement ✓" : "Some months differ: see the Money page for why.");
            return;
        }
        if (j.status === "failed" || j.status === "error") { console.error("The check failed:", j.error || j.text); process.exit(1); }
    }
})().catch((e) => { console.error("Failed:", e.message); process.exit(1); });

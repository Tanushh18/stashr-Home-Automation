/*
 * Builds the fine-tuning data for the local Qwen model that answers LinkedIn form questions (see README.md here).
 *   node ml/qwen/buildData.js <outDir> [--server li-train.json] [harvest.jsonl ...]
 * Writes train.jsonl / valid.jsonl / test.jsonl in the chat format mlx_lm.lora reads. Each example is the exact prompt the server
 * sends (liBrain.modelPrompt + SYSTEM) and the JSON it should answer: the answer when the facts say it, {"UNKNOWN", sure:false}
 * when they do not (personal questions, skills not on the resume), so those still come to you in Telegram.
 * The held-out part of utils/liDataset.js goes to test.jsonl only, never into training.
 */
const fs = require("fs");
const path = require("path");
const brain = require("../../utils/liBrain");
const seed = require("../../utils/liSeed");
const { CASES } = require("../../utils/liDataset");

const args = process.argv.slice(2);
const si = args.indexOf("--server");
const server = si >= 0 ? JSON.parse(fs.readFileSync(args.splice(si, 2)[1], "utf8")) : null;     // li-train.json from the server
const out = args[0] || path.join(__dirname, "data");
const harvests = args.slice(1);
const P = server && server.profile ? { ...seed.DEFAULT_PROFILE, ...server.profile, skillYears: { ...seed.DEFAULT_PROFILE.skillYears, ...(server.profile.skillYears || {}) } } : seed.DEFAULT_PROFILE;
let rnd = 7; const random = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);   // fixed seed: the same data every run
const pick = (a, n) => [...a].sort(() => random() - 0.5).slice(0, n);

/** The answer the model should give for a case. */
function gold(c) {
    if (c.expect === "ASK") return { answer: "UNKNOWN", sure: false };
    if (typeof c.expect === "string" && c.expect.startsWith("NOT:")) {
        const s = seed.seedAnswer(c.q, P);
        return s && s.answer ? { answer: Array.isArray(s.answer) ? s.answer[0] : s.answer, sure: true } : null;
    }
    const list = Array.isArray(c.expect) ? c.expect : [c.expect];
    const a = c.options && c.options.length ? list.find((x) => c.options.includes(x)) || list[0] : list[0];
    return { answer: String(a), sure: true };
}

const heldStart = CASES.findIndex((c) => c.q === "Please mention your total years of experience");
const trainCases = CASES.slice(0, heldStart), testCases = CASES.slice(heldStart);

// Generated skill questions: every skill on the resume (years, yes/no) and skills it does not have or does not name.
const UNKNOWN_SKILLS = ["Customer Service", "Machine Tools", "SAP ABAP", "Salesforce", "Accounting", "Sales", "AutoCAD", "SolidWorks", "Embedded C", "Verilog", "Six Sigma", "Tally", "Recruiting", "Digital Marketing", "SEO", "Supply Chain", "Mainframe", "COBOL", "Unity", "Figma"];
const gen = [];
for (const [name, y] of Object.entries(P.skillYears)) {
    const nice = name.replace(/\b\w/g, (ch) => ch.toUpperCase());
    gen.push({ q: `How many years of work experience do you have with ${nice}?`, kind: "number", options: [], g: { answer: String(y), sure: true } });
    gen.push({ q: `Do you have experience with ${nice}?`, kind: "choice", options: ["Yes", "No"], g: { answer: Number(y) > 0 ? "Yes" : "No", sure: true } });
}
for (const n of UNKNOWN_SKILLS) {
    gen.push({ q: `How many years of work experience do you have with ${n}?`, kind: "number", options: [], g: { answer: "UNKNOWN", sure: false } });
    gen.push({ q: `Do you have experience with ${n}?`, kind: "choice", options: ["Yes", "No"], g: { answer: "UNKNOWN", sure: false } });
}

// Harvested real questions labelled by hand (label: an answer, "ASK", or omitted = not used).
const harvested = [];
for (const h of harvests) {
    for (const line of fs.readFileSync(h, "utf8").split("\n").filter(Boolean)) {
        const r = JSON.parse(line);
        if (!r.label) continue;
        harvested.push({ q: r.q, kind: r.kind, options: r.options || [], g: r.label === "ASK" ? { answer: "UNKNOWN", sure: false } : { answer: r.label, sure: true } });
    }
}

// Your answers on the live server (Telegram, website, learned): the newest knowledge, trained like the rest.
if (server) for (const r of server.rows || []) if (r.q && r.label && !brain.PERSONAL.test(r.q)) harvested.push({ q: r.q, kind: r.kind || "text", options: r.options || [], g: { answer: String(r.label), sure: true } });

const answeredBank = trainCases.filter((c) => c.expect !== "ASK" && !String(c.expect).startsWith("NOT:"))
    .map((c) => { const g = gold(c); return { text: c.q, norm: brain.norm(c.q), answer: g.answer, status: "answered" }; });

function example(q, kind, options, g, bank) {
    const user = brain.modelPrompt({ label: q, kind, options }, P, bank);
    return { messages: [{ role: "system", content: brain.SYSTEM }, { role: "user", content: user }, { role: "assistant", content: JSON.stringify(g) }] };
}

const items = [];
for (const c of trainCases) { const g = gold(c); if (g && !brain.PERSONAL.test(c.q)) items.push({ q: c.q, kind: c.kind, options: c.options, g }); }
items.push(...gen, ...harvested);

const train = [], valid = [];
items.forEach((it, i) => {
    // Each question twice: with no similar answers and with a few (as the bank grows), so it learns to use them but not need them.
    const rows = [example(it.q, it.kind, it.options, it.g, []), example(it.q, it.kind, it.options, it.g, pick(answeredBank.filter((b) => b.text !== it.q), 6))];
    (i % 10 === 0 ? valid : train).push(...rows);
});
const test = testCases.filter((c) => !brain.PERSONAL.test(c.q)).map((c) => ({ ...example(c.q, c.kind, c.options, gold(c) || { answer: "", sure: true }, []), expect: c.expect, options: c.options, kind: c.kind, q: c.q }));

fs.mkdirSync(out, { recursive: true });
const w = (f, rows) => fs.writeFileSync(path.join(out, f), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
w("train.jsonl", train.sort(() => random() - 0.5)); w("valid.jsonl", valid);
w("test.jsonl", test.map(({ expect, options, kind, q, ...r }) => r));
w("test-cases.jsonl", test.map(({ messages, ...r }) => ({ ...r, system: messages[0].content, prompt: messages[1].content })));
console.log(`train ${train.length}, valid ${valid.length}, test ${test.length} (harvested ${harvested.length}) -> ${out}`);

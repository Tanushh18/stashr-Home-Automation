// Runs the LinkedIn answer model over utils/liDataset.js (no AI, empty bank) and prints its accuracy and every miss.
//   node scripts/liEval.js
const brain = require("../utils/liBrain");
const seed = require("../utils/liSeed");
const { CASES } = require("../utils/liDataset");

function judge(expect, r) {
    const got = r.pending ? "ASK" : r.skip ? "SKIP" : String(r.answer);
    if (expect === "ASK") return { ok: r.pending === true, got };
    if (typeof expect === "string" && expect.startsWith("NOT:")) return { ok: !r.pending && !r.skip && got !== expect.slice(4) && got.trim() !== "", got };
    const list = Array.isArray(expect) ? expect : [expect];
    return { ok: list.some((e) => String(e).toLowerCase() === got.toLowerCase()), got };
}

async function evaluate(profile = seed.DEFAULT_PROFILE) {
    const misses = [];
    for (const c of CASES) {
        const r = await brain.answerField({ label: c.q, kind: c.kind, options: c.options, required: true, value: "" }, { profile, bank: [], complete: async () => null });
        const j = judge(c.expect, r);
        if (!j.ok) misses.push({ q: c.q, expect: c.expect, got: j.got });
    }
    return { total: CASES.length, right: CASES.length - misses.length, accuracy: (CASES.length - misses.length) / CASES.length, misses };
}

if (require.main === module) {
    evaluate().then((e) => {
        for (const m of e.misses) console.log(`MISS  ${m.q}\n      expected ${JSON.stringify(m.expect)}  got ${JSON.stringify(m.got)}`);
        console.log(`\n${e.right}/${e.total} right (${(e.accuracy * 100).toFixed(1)}%)`);
    });
}
module.exports = { evaluate, judge };

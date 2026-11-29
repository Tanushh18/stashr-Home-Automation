/*
 * The files for one Colab round, in the in-house model's fixed prompt form (ml/jarvis/toLocalForm.js):
 *   node ml/jarvis/roundData.js <bigDir> <outDir> [maxLessons=2500]
 * round-train.jsonl: Jarvis's own lessons (not the public function-calling ones, which have their own prompts), tool calls first
 *   (~70%: actions are what must be exactly right), then answers; the newest conversations always included.
 * round-test.jsonl: every held-back question, same form. Both gzipped too, for upload.
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { convert } = require("./toLocalForm");

const [bigDir, outDir, maxArg] = process.argv.slice(2);
const MAX = Number(maxArg || 2500);
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const jarvis = (ex) => /^You are Jarvis, Tanush's personal assistant/.test(String((ex.messages[0] || {}).content || ""));
let rnd = 5; const random = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

const all = read(path.join(bigDir, "train.jsonl")).filter(jarvis);
const real = read(path.join(path.dirname(bigDir), "data", "train.jsonl")).filter(jarvis);
const calls = shuffle(all.filter((ex) => ex.messages[ex.messages.length - 1].tool_calls));
const words = shuffle(all.filter((ex) => !ex.messages[ex.messages.length - 1].tool_calls));
const nCalls = Math.min(calls.length, Math.round(MAX * 0.7));
const picked = shuffle([...real, ...calls.slice(0, nCalls), ...words.slice(0, Math.max(0, MAX - nCalls - real.length))]).map(convert);
const test = read(path.join(bigDir, "test-cases.jsonl")).map(convert);

// The rest: every lesson not in this round (incl. the public function-calling ones), for the next round, so nothing is left out.
const key = (ex) => JSON.stringify(ex.messages.slice(1));
const inRound = new Set(picked.map(key));
const rest = shuffle(read(path.join(bigDir, "train.jsonl")).map(convert).filter((ex) => !inRound.has(key(ex))));

fs.mkdirSync(outDir, { recursive: true });
for (const [name, rows] of [["round-train.jsonl", picked], ["round-test.jsonl", test], ["round-rest.jsonl", rest]]) {
    const text = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
    fs.writeFileSync(path.join(outDir, name), text);
    fs.writeFileSync(path.join(outDir, name + ".gz"), zlib.gzipSync(text, { level: 9 }));
}
console.log(`round data: train ${picked.length} (calls ${nCalls}, real ${real.length}), rest ${rest.length}, test ${test.length} -> ${outDir}`);

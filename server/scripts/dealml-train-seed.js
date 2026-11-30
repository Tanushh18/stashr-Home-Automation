#!/usr/bin/env node
/*
 * Rebuild the seed model (ml/dealparse/seed-model.json.gz) from a JSONL file of labelled posts:
 *   node scripts/dealml-train-seed.js labelled.jsonl [epochs]
 * each line: { "key": "unique id", "text": "<post text>", "label": { "isDeal": true, "title": "...", "price": 899, "mrp": 4490 } }
 * Prints the hold-out score of the model and of the naive reader. The seed only matters until Groq-labelled posts have
 * taught the running server a better one (utils/dealml/runner.js).
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { train } = require("../utils/dealml/trainer");

const file = process.argv[2];
if (!file) { console.error("usage: node scripts/dealml-train-seed.js labelled.jsonl [epochs]"); process.exit(1); }
const items = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((x) => ({ ...x, weight: x.weight || 0.7 }));
const r = train(items, { epochs: Number(process.argv[3]) || 8 });
console.log(`train ${r.train} · hold-out ${r.test}`);
console.log("model   ", JSON.stringify(r.metrics));
console.log("baseline", JSON.stringify(r.baseline));
r.model.meta.source = `seed trained on ${items.length} labelled posts (${new Date().toISOString().slice(0, 10)})`;
const out = path.join(__dirname, "..", "ml", "dealparse", "seed-model.json.gz");
fs.writeFileSync(out, zlib.gzipSync(Buffer.from(JSON.stringify(r.model.toJSON())), { level: 9 }));
console.log("wrote", out, fs.statSync(out).size, "bytes");

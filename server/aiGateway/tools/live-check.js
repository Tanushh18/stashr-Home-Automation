#!/usr/bin/env node
/*
 * Real end-to-end check against a RUNNING gateway and the real Ollama model. No mocks.
 *   AI_BASE_URL=https://ai.your-domain.com STASHR_AI_KEY=sk-stashr_... node server/aiGateway/tools/live-check.js
 * Exits non-zero on the first failed check. Uses the key's own quota (about 3 small requests).
 */
const base = (process.env.AI_BASE_URL || "http://127.0.0.1:8788").replace(/\/+$/, "");
const key = process.env.STASHR_AI_KEY || "";
if (!key) { console.error("Set STASHR_AI_KEY to an API key created in Stashr > AI Infrastructure."); process.exit(2); }
const H = { Authorization: "Bearer " + key, "Content-Type": "application/json" };
let failed = 0;
const check = (name, ok, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  " + detail : "")); if (!ok) failed++; };
const j = async (path, opt) => { const r = await fetch(base + path, opt); return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers }; };

(async () => {
  const h = await j("/v1/health"); check("health", h.status === 200 && h.body.ollama === "up", JSON.stringify(h.body));
  const m = await j("/v1/models", { headers: H }); const model = m.body.data && m.body.data[0] && m.body.data[0].id;
  check("models lists the primary model", m.status === 200 && model, JSON.stringify((m.body.data || []).map((x) => x.id)));
  if (!model) process.exit(1);
  let t = Date.now();
  const c = await j("/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with a one-sentence greeting." }], max_tokens: 64, temperature: 0.2 }) });
  const text = c.body.choices && c.body.choices[0].message.content;
  check("chat completion", c.status === 200 && text && text.length > 0, `${Date.now() - t} ms, usage=${JSON.stringify(c.body.usage)}, reply="${String(text).slice(0, 80)}"`);
  check("token counts are real (not estimated)", c.body.usage && !c.body.usage.estimated && c.body.usage.total_tokens > 0);
  t = Date.now();
  const s = await fetch(base + "/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "Count from 1 to 5." }], max_tokens: 64 }) });
  let raw = "", first = 0; for await (const ch of s.body) { if (!first) first = Date.now() - t; raw += Buffer.from(ch).toString(); }
  check("streaming", s.status === 200 && raw.includes("data: [DONE]") && (raw.match(/chat\.completion\.chunk/g) || []).length > 2, `first chunk after ${first} ms`);
  const bad = await j("/v1/models", { headers: { Authorization: "Bearer sk-stashr_" + "x".repeat(43) } }); check("a wrong key is refused", bad.status === 401);
  const u = await j("/v1/usage", { headers: H }); check("usage is accounted", u.status === 200 && u.body.today.requests >= 2, JSON.stringify(u.body.today));
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll live checks passed"); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });

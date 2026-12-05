/* Ollama client. Loopback only: a non-loopback AI_OLLAMA_URL is refused, so inference is never reachable (or sent) anywhere else. */
const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

function baseUrl() {
  const raw = String(process.env.AI_OLLAMA_URL || process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname) || u.username || u.password) return "";
    return u.origin;
  } catch { return ""; }
}
const unavailable = (msg, code = "ollama_unavailable") => Object.assign(new Error(msg), { code });

async function getJson(path, timeoutMs = 4000) {
  const base = baseUrl();
  if (!base) throw unavailable("Ollama URL must be loopback.");
  let r;
  try { r = await fetch(base + path, { signal: AbortSignal.timeout(timeoutMs) }); } catch { throw unavailable("Ollama is not reachable."); }
  if (!r.ok) throw unavailable("Ollama HTTP " + r.status);
  return r.json();
}

async function listModels() { const j = await getJson("/api/tags"); return (j.models || []).map((m) => ({ name: String(m.name || m.model), size: Number(m.size) || 0, modifiedAt: m.modified_at || null, details: m.details || {} })); }
async function loadedModels() { const j = await getJson("/api/ps"); return (j.models || []).map((m) => ({ name: String(m.name || m.model), size: Number(m.size) || 0, sizeVram: Number(m.size_vram) || 0, expiresAt: m.expires_at || null, contextLength: Number(m.context_length) || null })); }
async function version() { try { return (await getJson("/api/version", 2000)).version || ""; } catch { return ""; } }

function buildBody({ model, messages, params, settings, stream }) {
  const options = { num_ctx: settings.numCtx };
  if (params.temperature !== undefined) options.temperature = params.temperature;
  if (params.top_p !== undefined) options.top_p = params.top_p;
  if (params.max_tokens !== undefined) options.num_predict = params.max_tokens;
  if (params.stop !== undefined) options.stop = params.stop;
  // Ollama wants a number for "forever"/"now" (-1, 0) and a unit string for a delay ("3m"); a bare "-1" string is rejected.
  const keep = /^-?\d+$/.test(String(settings.keepAlive)) ? Number(settings.keepAlive) : settings.keepAlive;
  return { model, messages, stream, think: settings.think === true, keep_alive: keep, options };
}

/** One non-streaming chat. Returns { text, inputTokens, outputTokens, finish, exact }. */
async function chat(args, signal) {
  const base = baseUrl();
  if (!base) throw unavailable("Ollama URL must be loopback.");
  let r;
  try {
    r = await fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildBody({ ...args, stream: false })), signal: combine(signal, args.settings.requestTimeoutMs) });
  } catch (e) { throw e && e.name === "TimeoutError" ? unavailable("Inference timed out.", "timeout") : e && e.name === "AbortError" ? e : unavailable("Ollama is not reachable."); }
  if (!r.ok) throw await failure(r);
  const j = await r.json();
  return summarize(j, j.message && j.message.content || "");
}

/** Streaming chat. Calls onToken(text) per piece; resolves with the same summary as chat(). */
async function chatStream(args, onToken, signal) {
  const base = baseUrl();
  if (!base) throw unavailable("Ollama URL must be loopback.");
  let r;
  try {
    r = await fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildBody({ ...args, stream: true })), signal: combine(signal, args.settings.requestTimeoutMs) });
  } catch (e) { throw e && e.name === "TimeoutError" ? unavailable("Inference timed out.", "timeout") : e && e.name === "AbortError" ? e : unavailable("Ollama is not reachable."); }
  if (!r.ok) throw await failure(r);
  const decoder = new TextDecoder(); let buf = "", text = "", last = null;
  try {
    for await (const chunk of r.body) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        if (j.error) throw unavailable("Model error.", "model_error");
        const piece = j.message && j.message.content || "";
        if (piece) { text += piece; onToken(piece); }
        if (j.done) last = j;
      }
    }
  } catch (e) { if (e && (e.name === "AbortError" || e.code)) throw e; throw e && e.name === "TimeoutError" ? unavailable("Inference timed out.", "timeout") : unavailable("Ollama stream ended unexpectedly."); }
  if (!last) throw unavailable("Ollama stream ended unexpectedly.");
  return summarize(last, text);
}

const combine = (signal, ms) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
async function failure(r) {
  let body = ""; try { body = (await r.text()).slice(0, 300); } catch { /* ignore */ }
  if (r.status === 404 || /not found/i.test(body)) return unavailable("The model is not installed.", "model_unavailable");
  return unavailable("Ollama HTTP " + r.status, "ollama_error");
}

/** Real counts come from prompt_eval_count / eval_count; if Ollama omitted them the caller estimates and flags it. */
function summarize(j, text) {
  const has = Number.isFinite(j.prompt_eval_count) && Number.isFinite(j.eval_count);
  return { text, inputTokens: Number(j.prompt_eval_count) || 0, outputTokens: Number(j.eval_count) || 0, finish: j.done_reason === "length" ? "length" : "stop", exact: has,
    timings: { totalMs: Math.round((Number(j.total_duration) || 0) / 1e6), loadMs: Math.round((Number(j.load_duration) || 0) / 1e6), evalMs: Math.round((Number(j.eval_duration) || 0) / 1e6) } };
}

/** Loads a model into memory without answering anything (an empty request), kept for keepAlive ("-1" = until unloaded). */
async function load(model, keepAlive = "-1", timeoutMs = 120000) {
  const base = baseUrl();
  if (!base) throw unavailable("Ollama URL must be loopback.");
  const keep = /^-?\d+$/.test(String(keepAlive)) ? Number(keepAlive) : keepAlive;
  const r = await fetch(base + "/api/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, keep_alive: keep }), signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw unavailable("Ollama HTTP " + r.status);
  await r.text();
  return true;
}

module.exports = { baseUrl, listModels, loadedModels, version, chat, chatStream, load };

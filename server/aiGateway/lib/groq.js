/* Optional external fallback. Off unless an admin switches it on; never used for a prompt that looks like it carries secrets or personal data. */
const SECRET = /(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|mongodb(?:\+srv)?:\/\/[^\s:@/]+:[^\s@]+@|Bearer\s+[A-Za-z0-9._~-]{24,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|passwd|secret|api[_ -]?key|token)\s*[:=]\s*\S{6,})/i;
const PII = /(?:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?\d[\d\s-]{8,}\d)|\b\d{4}\s?\d{4}\s?\d{4}\b)/;

const apiKey = () => process.env.AI_GROQ_API_KEY || process.env.GROQ_API_KEY || "";
const sensitive = (messages) => messages.some((m) => SECRET.test(m.content) || PII.test(m.content));

/** May this request be sent off the VM? Returns { ok } or { ok:false, reason }. */
function eligible({ settings, user, key, messages }) {
  const f = settings.fallback;
  if (f.enabled === false) return { ok: false, reason: "groq_disabled" };
  if (f.mode !== "groq-fallback") return { ok: false, reason: "fallback_off" };
  if (!apiKey()) return { ok: false, reason: "no_groq_key" };
  if (!user.allowFallback) return { ok: false, reason: "user_not_allowed" };
  if (f.apps.length && !f.apps.includes(key.application || "")) return { ok: false, reason: "app_not_allowed" };
  if (!f.apps.length) return { ok: false, reason: "app_not_allowed" };            // per-task policy: the app must be listed explicitly
  if (sensitive(messages)) return { ok: false, reason: "sensitive_content" };
  return { ok: true };
}

async function chat({ messages, params, settings }, signal) {
  const f = settings.fallback;
  let last;
  for (let attempt = 0; attempt <= f.retries; attempt++) {
    try {
      const r = await fetch((process.env.AI_GROQ_URL || "https://api.groq.com/openai/v1") + "/chat/completions", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey() },
        body: JSON.stringify({ model: f.model, messages, temperature: params.temperature, top_p: params.top_p, max_tokens: params.max_tokens, stop: params.stop, stream: false }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(f.timeoutMs)]) : AbortSignal.timeout(f.timeoutMs)
      });
      if (!r.ok) throw Object.assign(new Error("Groq HTTP " + r.status), { code: "groq_error" });
      const j = await r.json(); const c = j.choices && j.choices[0];
      if (!c) throw Object.assign(new Error("Groq returned no answer."), { code: "groq_error" });
      return { text: c.message.content || "", inputTokens: j.usage ? j.usage.prompt_tokens : 0, outputTokens: j.usage ? j.usage.completion_tokens : 0, finish: c.finish_reason === "length" ? "length" : "stop", exact: Boolean(j.usage), model: f.model };
    } catch (e) { last = e; if (e && e.name === "AbortError" && signal && signal.aborted) throw e; }
  }
  throw Object.assign(new Error("Fallback failed."), { code: "groq_error", cause: last });
}

module.exports = { eligible, chat, sensitive };

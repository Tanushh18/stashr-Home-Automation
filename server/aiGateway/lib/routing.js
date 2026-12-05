/*
 * Task routing for model "auto": classify the TYPE of work from the request text, then use the model aliased for that task.
 * Rule-based and deterministic (no extra model call). The task->alias table is editable in Settings; a task whose alias is not
 * available to the caller falls back to the default model. A caller can also force a task with "task": "<name>" in the body.
 */
const TASKS = ["code", "infra", "hindi", "extract", "quick", "longform", "general"];
const DEFAULT_ROUTING = { code: "code", infra: "quality", hindi: "quality", extract: "tiny", quick: "fast", longform: "quality", general: "balanced" };

const RE = {
  devanagari: /[ऀ-ॿ]/,
  hinglish: /\b(kya|hai|hain|karo|kaise|mujhe|nahi|nahin|bhai|batao|samjhao|kyun|kyu|aur|mera|tum|aap|krna|kar do|chahiye)\b/gi,
  infra: /\b(systemctl|journalctl|nginx|caddy|docker|kubernetes|ssh|iptables|ufw|cron|oom|dmesg|kernel|ollama|mongod|mongodb|pm2|deploy|server|latency|502|503|504|ssl|certificate|dns|disk|inode|cpu|ram|memory leak|log[s ]|uptime|load average|port \d+|eaddrinuse)\b/gi,
  code: /(```|\b(function|def |class |import |const |let |var |return |npm |pip |git |regex|sql|select .* from|bug|compile|refactor|unit test|typescript|javascript|python|node\.?js|react|api endpoint|stack trace|exception|syntax)\b)/gi,
  extract: /\b(extract|classify|categori[sz]e|label|parse|convert to json|as json|json only|tag|sentiment|yes or no|true or false|one word|translate this to|fill the)\b/i
};
const count = (re, t) => (t.match(re) || []).length;

function classify(text) {
  const t = String(text), len = t.length;
  if (RE.devanagari.test(t) || count(RE.hinglish, t) >= 2) return "hindi";
  const infra = count(RE.infra, t), code = count(RE.code, t);
  if (infra || code) return infra > code ? "infra" : "code";
  if (RE.extract.test(t) && len < 1500) return "extract";
  if (len > 1500) return "longform";
  if (len < 200) return "quick";
  return "general";
}

/** Returns { task, model } where model is a registered+enabled+allowed model (or null). */
function route({ allowed, messages, settings, hint }) {
  // what the user asked, not the caller's own instructions: a system prompt that mentions Hinglish or code must not
  // send every question to the "hindi" or "code" model
  const text = messages.filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
  const task = hint && TASKS.includes(hint) ? hint : classify(text);
  const table = { ...DEFAULT_ROUTING, ...(settings.routing || {}) };
  const want = table[task];
  const find = (n) => allowed.find((m) => m.name === n || (m.aliases || []).includes(n));
  const model = find(want) || allowed.find((m) => m.name === settings.defaultModel) || allowed[0] || null;
  return { task, model };
}

module.exports = { TASKS, DEFAULT_ROUTING, classify, route };

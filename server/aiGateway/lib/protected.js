/* Models that belong to Stashr's own apps (Jarvis, Stashr Qwen, Deal Radar). They can never be registered, enabled, made default or
 * served by the public API, whatever the database says. Add more exact names with AI_PROTECTED_MODELS=a,b. */
const PATTERN = /(^|[\/_-])(stashr|jarvis|deal[-_]?radar|dealml)/i;
const extra = () => String(process.env.AI_PROTECTED_MODELS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
const isProtected = (name) => PATTERN.test(String(name)) || extra().includes(String(name).toLowerCase());
module.exports = { isProtected };

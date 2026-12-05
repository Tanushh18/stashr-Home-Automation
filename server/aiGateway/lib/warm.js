/*
 * Keeps answers quick on the CPU-only server:
 *   - the small models (aliases fast / tiny, or under SMALL_BYTES on disk) stay loaded for good, so small talk, sums and
 *     extraction answer in about a second, never after a cold load;
 *   - while a small model answers, the bigger models a chat may need next ("balanced", "quality") are loaded in the
 *     background, so the next real question does not wait 30-70 s for a cold load either.
 * Needs room in Ollama: OLLAMA_MAX_LOADED_MODELS of 3 or more (server/ml/qwen/optimize-oracle-vm.sh sets it).
 * Loads go straight to Ollama (an empty request), outside the inference queue, and never more than once a minute per model.
 */
const ollama = require("./ollama");

const SMALL_BYTES = 2.6e9;              // ~3B parameters at 4-bit and below
const SMALL_ALIASES = new Set(["fast", "tiny"]);
const BIG_ALIASES = ["balanced", "quality"];
const AGAIN_MS = 60000;

let tags = { at: 0, list: [] }, ps = { at: 0, names: new Set() };
const lastLoad = new Map();             // model -> when a load was last asked

async function sizes(now = Date.now()) {
  if (now - tags.at > 10 * 60000) { try { tags = { at: now, list: await ollama.listModels() }; } catch (e) { tags.at = now; } }
  return tags.list;
}
async function loaded(now = Date.now()) {
  if (now - ps.at > 15000) { try { ps = { at: now, names: new Set((await ollama.loadedModels()).map((m) => m.name)) }; } catch (e) { ps.at = now; } }
  return ps.names;
}

/** A small model: alias fast/tiny, or small on disk. */
async function isSmall(model) {
  if (!model) return false;
  if ((model.aliases || []).some((a) => SMALL_ALIASES.has(a))) return true;
  const t = (await sizes()).find((m) => m.name === model.name);
  return Boolean(t && t.size > 0 && t.size <= SMALL_BYTES);
}

/** Loads a model unless it is loaded or was asked for in the last minute. Never throws; resolves when Ollama has it. */
async function ensure(name, keepAlive, now = Date.now()) {
  if (!name) return false;
  if ((await loaded(now)).has(name)) return false;
  if (now - (lastLoad.get(name) || 0) < AGAIN_MS) return false;
  lastLoad.set(name, now);
  try { await ollama.load(name, keepAlive); ps.names.add(name); return true; } catch (e) { return false; }
}

/** The enabled small models, loaded for good. Run at start and every few minutes (a restart of Ollama empties its memory). */
async function keepSmallLoaded(AiModel) {
  const models = await AiModel.find({ enabled: true }).lean().catch(() => []);
  const small = [];
  for (const m of models) if (await isSmall(m)) small.push(m.name);
  for (const name of small) await ensure(name, "-1");
  return small;
}

/** A small model is answering: load the bigger ones the next question may need, in the background. */
function prewarmBigger({ allowed = [], settings = {}, now = Date.now() } = {}) {
  const table = settings.routing || {};
  const wanted = [...new Set(BIG_ALIASES.map((a) => table[a] || a))];
  const names = [];
  for (const w of wanted) {
    const m = allowed.find((x) => x.name === w || (x.aliases || []).includes(w));
    if (m && !names.includes(m.name)) names.push(m.name);
  }
  const keep = settings.keepAlive || "3m";
  for (const n of names) void ensure(n, keep, now);
  return names;
}

function start(AiModel, everyMs = 4 * 60000) {
  const run = () => keepSmallLoaded(AiModel).catch(() => []);
  const first = setTimeout(run, 5000); first.unref();
  const t = setInterval(run, everyMs); t.unref();
  return () => { clearTimeout(first); clearInterval(t); };
}

const _reset = () => { tags = { at: 0, list: [] }; ps = { at: 0, names: new Set() }; lastLoad.clear(); };

module.exports = { SMALL_BYTES, isSmall, ensure, keepSmallLoaded, prewarmBigger, start, _reset };

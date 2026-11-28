/*
 * Which model answers Jarvis: the owner's choice in Jarvis → The brain (HomeSettings.jarvis.brain).
 *   auto  (default): the cloud model (Groq, about 1 s) first and the in-house model when no key works. Once the in-house model
 *                    has learned enough (it agrees with the cloud on at least GRADUATE of the held-out questions in the nightly
 *                    test), it goes first and the cloud is only the fallback.
 *   local: the in-house model only (stashr-jarvis on this server): nothing leaves the server; slower.
 *   cloud: the cloud model, the in-house model only when the cloud is down.
 * The order itself is in jarvisLLM.brains(). Every answer is logged (models/jarvisTurn.js); Groq's answers are what the in-house
 * model learns from every night (ml/jarvis/buildData.js, ml/qwen/nightly.sh).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const MODES = ["auto", "local", "cloud"];
const GRADUATE = 0.9;
const TRAIN_DIR = () => process.env.JARVIS_TRAIN_DIR || path.join(os.homedir(), "stashr-jarvis");

const modeOf = (settings) => (MODES.includes(((settings || {}).jarvis || {}).brain) ? settings.jarvis.brain : "auto");

/** The nightly training's result (state.json written by train_server.py): { live: { agree, right, of, at, steps } } or null. */
let cached = { at: 0, v: null };
function training(now = Date.now()) {
    if (now - cached.at < 60000) return cached.v;
    let v = null;
    try { v = JSON.parse(fs.readFileSync(path.join(TRAIN_DIR(), "state.json"), "utf8")); } catch { /* not trained yet */ }
    cached = { at: now, v };
    return v;
}
const graduated = (t = training()) => Boolean(t && t.live && Number(t.live.agree) >= GRADUATE && Number(t.live.of) >= 30);

/** Saves one answer (from jarvisLLM.chat's `log`). Tool-call arguments are kept as objects; long tool results are cut. */
async function logTurn(owner, row) {
    if (!owner) return;
    const cut = (m) => ({ ...m, content: typeof m.content === "string" ? m.content.slice(0, 3000) : m.content });
    await require("../models/jarvisTurn").create({
        owner, messages: (row.messages || []).map(cut), withTools: Boolean(row.withTools), content: String(row.content || "").slice(0, 3000),
        toolCalls: (row.toolCalls || []).map((c) => ({ name: c.name, args: c.args || {} })), provider: row.provider || "", brain: row.brain || "auto", ms: row.ms || 0
    });
}

/** For the Jarvis page: the choice, what it means now, and how far the in-house model has come. */
function status(settings) {
    const t = training();
    const live = t && t.live ? t.live : null;
    return {
        mode: modeOf(settings),
        graduated: graduated(t),
        goal: GRADUATE,
        inHouse: live ? { agree: live.agree, of: live.of, steps: live.steps, at: live.at } : null,
        steps: t ? t.steps || 0 : 0
    };
}

module.exports = { MODES, GRADUATE, modeOf, logTurn, status, graduated, training };

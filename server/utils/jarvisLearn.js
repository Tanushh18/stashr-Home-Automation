/**
 * Jarvis gets faster by itself: every night it reads the questions the model (Groq) had to answer with an action, and a
 * phrasing that led to the SAME action at least twice becomes a learned instant rule ("band kar do tv" -> the TV rules).
 * From then on that sentence skips the model (~1-2 s saved) and always does the same thing.
 *
 * Safe by design: only actions that finish the turn themselves are learned (never an information tool whose raw data the model
 * must still put into words), anything that needs a "yes" still asks for it, and a rule the owner undoes ("no", "wrong",
 * "cancel" right after it) is dropped. Kept in HomeSettings.jarvis.learned (at most 300), in memory for 10 minutes.
 */
const MAX = 300;
const MIN_HITS = 2;

const normText = (t) => String(t || "").toLowerCase().replace(/^\s*(hey|hi|ok|okay)\s+jarvis[\s,]*/i, "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/** Can this call be replayed without the model? (final tools, and Stashr actions that are not raw data). Pure. */
function replayable(call) {
    const jarvis = require("./jarvis");
    const def = (jarvis.TOOLS || []).find((t) => t.name === call.name);
    if (!def) return false;
    if (call.name === "stashr_do") {
        const a = require("./jarvisActions").ACTION[String((call.args || {}).action || "")];
        return Boolean(a && !a.info);
    }
    return Boolean(def.final) && !["add_reminder", "remember", "forget", "message_phone", "call_from_phone", "open_on_phone"].includes(call.name);
}

/** The user's last words in a logged turn. Pure. */
function askedIn(turn) {
    const m = [...(turn.messages || [])].reverse().find((x) => x && x.role === "user");
    const t = m ? String(m.content || "") : "";
    return t.replace(/^\[[^\]]*\]\s*/, "");        // the in-house model's form puts the context in [brackets] first
}

/** Builds the learned rules from logged turns. -> [{ text, call: { tool, args }, hits, at }]. Pure apart from the inputs. */
function build(turns, undone = new Set()) {
    const groups = new Map();
    for (const t of turns) {
        const calls = t.toolCalls || [];
        if (calls.length !== 1 || !replayable(calls[0])) continue;
        const text = normText(askedIn(t));
        if (!text || text.split(" ").length > 14 || undone.has(text)) continue;
        const key = text + "|" + JSON.stringify({ n: calls[0].name, a: calls[0].args });
        const g = groups.get(key) || { text, call: { tool: calls[0].name, args: calls[0].args || {} }, hits: 0, at: t.at };
        g.hits++; if (t.at > g.at) g.at = t.at;
        groups.set(key, g);
    }
    // One sentence, one action: when the model chose differently for the same words, the most frequent choice wins (if clear).
    const byText = new Map();
    for (const g of groups.values()) { const list = byText.get(g.text) || []; list.push(g); byText.set(g.text, list); }
    const out = [];
    for (const list of byText.values()) {
        list.sort((a, b) => b.hits - a.hits);
        if (list[0].hits >= MIN_HITS && (list.length === 1 || list[0].hits >= 2 * list[1].hits)) out.push(list[0]);
    }
    return out.sort((a, b) => b.hits - a.hits).slice(0, MAX);
}

/** Sentences the owner undid ("no", "wrong", "cancel" as the very next message). */
function undoneTexts(turns) {
    const out = new Set();
    for (const t of turns) {
        const users = (t.messages || []).filter((m) => m && m.role === "user").map((m) => String(m.content || ""));
        for (let i = 1; i < users.length; i++) if (/^\s*(no|nahi|wrong|galat|cancel|that'?s wrong|not that)\b/i.test(users[i])) out.add(normText(users[i - 1]));
    }
    return out;
}

/** Nightly: re-learn from the last 45 days. -> number of rules. */
async function learn(owner, { now = Date.now() } = {}) {
    const JarvisTurn = require("../models/jarvisTurn");
    const turns = await JarvisTurn.find({ owner, at: { $gte: new Date(now - 45 * 86400000) }, withTools: true }).select("messages toolCalls at").lean();
    const rules = build(turns, undoneTexts(turns));
    const HomeSettings = require("../models/homeSettings");
    await require("./homeAutomation").settingsOf(owner);
    await HomeSettings.updateOne({ owner }, { $set: { "jarvis.learned": rules, "jarvis.learnedAt": new Date(now) } });
    kept.delete(String(owner));
    return rules.length;
}

const kept = new Map();      // owner -> { at, map }
/** The learned rule for a sentence, or null (cached 10 minutes). */
async function match(owner, text) {
    const k = String(owner);
    let c = kept.get(k);
    if (!c || Date.now() - c.at > 10 * 60 * 1000) {
        const s = await require("./homeAutomation").settingsOf(owner);
        c = { at: Date.now(), map: new Map((((s.jarvis || {}).learned) || []).map((r) => [r.text, r.call])) };
        kept.set(k, c);
    }
    return c.map.get(normText(text)) || null;
}

/** Every night at 03:40 (owner's time), once. */
async function tickAll(now = Date.now()) {
    const automation = require("./homeAutomation");
    const JarvisTurn = require("../models/jarvisTurn");
    for (const owner of await JarvisTurn.distinct("owner")) {
        const s = await automation.settingsOf(owner);
        const local = automation.localParts(now, s.timezone || "Asia/Kolkata");
        if (local.minutes >= 220 && local.minutes < 230 && await automation.claim(`jarvis-learn:${owner}:${local.date}`))
            await learn(owner, { now }).then((n) => console.log(`[jarvis] learned ${n} instant rules`)).catch((e) => console.log("[jarvis] learning failed:", e.message));
    }
}

module.exports = { normText, replayable, askedIn, build, undoneTexts, learn, match, tickAll, MIN_HITS };

/**
 * Jarvis's memory (docs/JARVIS_PLAN.md phase 1; the OpenJarvis memory design, small): the conversation so far and facts the owner
 * asked Jarvis to remember. The conversation is kept 30 minutes after the last turn (a new talk starts fresh); facts stay until
 * the owner says "forget …". Passwords are never stored: a fact that looks like one is refused.
 */
const JarvisMemory = require("../models/jarvisMemory");

const MAX_TURNS = 20;              // 10 back-and-forths
const FRESH_MS = 30 * 60 * 1000;
const MAX_FACTS = 60;
const SECRET = /\b(password|passcode|pin|otp|cvv|card number|account number|ifsc)\b/i;

async function load(owner, now = Date.now()) {
    const doc = await JarvisMemory.findOne({ owner }).lean();
    const turns = ((doc && doc.turns) || []).filter((t) => now - new Date(t.at).getTime() < FRESH_MS);
    return { turns: turns.map((t) => ({ role: t.role, content: t.content })), facts: ((doc && doc.facts) || []).map((f) => f.text) };
}

async function addTurns(owner, list, now = Date.now()) {
    const items = list.filter((t) => t && t.content).map((t) => ({ role: t.role === "assistant" ? "assistant" : "user", content: String(t.content).slice(0, 1200), at: new Date(now) }));
    if (!items.length) return;
    await JarvisMemory.updateOne({ owner }, { $push: { turns: { $each: items, $slice: -MAX_TURNS } } }, { upsert: true });
}

/** -> { ok } | { error } */
async function remember(owner, text, now = Date.now()) {
    const t = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!t) return { error: "What should I remember?" };
    if (SECRET.test(t)) return { error: "I don't keep passwords, PINs or account numbers. Your vault is the safe place for those." };
    await JarvisMemory.updateOne({ owner }, { $push: { facts: { $each: [{ text: t, at: new Date(now) }], $slice: -MAX_FACTS } } }, { upsert: true });
    return { ok: true };
}

/** Forgets the facts that contain the words (all of them for "everything"). -> how many were forgotten. */
async function forget(owner, words) {
    const doc = await JarvisMemory.findOne({ owner });
    if (!doc) return 0;
    const w = String(words || "").toLowerCase().trim();
    const all = !w || /^(everything|all|sab|sab kuch)$/.test(w);
    const before = doc.facts.length;
    doc.facts = all ? [] : doc.facts.filter((f) => !f.text.toLowerCase().includes(w));
    await doc.save();
    return before - doc.facts.length;
}

async function clearTalk(owner) { await JarvisMemory.updateOne({ owner }, { $set: { turns: [] } }); }

const MAX_SUGGESTED = 20;
const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

/** A fact he may want kept (utils/jarvis.js selfFact): waits for his yes (Jarvis asks "Should I remember…?" after its answer). Already known: nothing changes. */
async function suggest(owner, text, now = Date.now()) {
    const t = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!t || SECRET.test(t)) return false;
    const doc = await JarvisMemory.findOne({ owner }).select("facts suggested").lean();
    if (doc && [...(doc.facts || []), ...(doc.suggested || [])].some((f) => same(f.text, t))) return false;
    await JarvisMemory.updateOne({ owner }, { $push: { suggested: { $each: [{ text: t, at: new Date(now) }], $slice: -MAX_SUGGESTED } } }, { upsert: true });
    return true;
}

/** What Jarvis remembers and what it suggests remembering (GET /home/jarvis/memory). */
async function overview(owner) {
    const doc = await JarvisMemory.findOne({ owner }).lean();
    return { facts: ((doc && doc.facts) || []).map((f) => f.text), suggested: ((doc && doc.suggested) || []).map((f) => f.text), turns: ((doc && doc.turns) || []).length };
}

/** Keep a suggestion (it becomes a fact) or drop it. -> { ok } | { error } */
async function decide(owner, text, keep, now = Date.now()) {
    const doc = await JarvisMemory.findOne({ owner });
    if (!doc) return { error: "There is nothing to keep." };
    const found = (doc.suggested || []).find((f) => same(f.text, text));
    if (!found) return { error: "That suggestion is gone." };
    doc.suggested = doc.suggested.filter((f) => !same(f.text, text));
    if (keep) {
        if (SECRET.test(found.text)) return { error: "I don't keep passwords, PINs or account numbers." };
        doc.facts = [...doc.facts.filter((f) => !same(f.text, found.text)), { text: found.text, at: new Date(now) }].slice(-MAX_FACTS);
    }
    await doc.save();
    return { ok: true };
}

module.exports = { load, addTurns, remember, forget, clearTalk, suggest, overview, decide, SECRET, MAX_TURNS, FRESH_MS };

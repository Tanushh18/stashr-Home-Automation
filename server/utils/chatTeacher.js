/*
 * Stashr Chat's teacher. The chat answers with the local model (the Stashr AI gateway). When that answer is "I don't know" (no
 * real-time information, not sure, nothing at all) or the gateway fails, Groq answers instead (with today's web results, see
 * liveSearch), and the question and Groq's answer are kept as a training example (AiLearningExample, source "groq-teacher"):
 *   - at once, as a "lesson" the local model is given the next time a similar question comes (lessonsFor);
 *   - for good, after the admin approves it on the AI Manager page (it is then in the fine-tuning export).
 * Never for a message that looks like it has a secret or personal data (the gateway's own check): those stay on the server.
 * Questions about today (news, releases, scores, prices: liveSearch.needsFresh) are searched on the web first and answered from
 * the results; lessons for them are used for two days only, as such answers go stale.
 */
const AiLearningExample = require("../models/aiLearningExample");
const { sensitive } = require("../aiGateway/lib/groq");
const live = require("./liveSearch");

/** Today's date in India, for the models ("5 December 2026"). */
const today = (now = new Date()) => now.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" });

/* The local model's ways of saying it does not know (English, Hindi, Hinglish). */
const DONT_KNOW = new RegExp([
    "\\bI (?:do not|don't|dont) (?:have|know)\\b(?:.{0,40}\\b(?:real[- ]?time|current|latest|up[- ]to[- ]date|information|access|data|details)\\b)?",
    "\\bI(?:'m| am) (?:not (?:sure|aware|able)|unable)\\b", "\\bI (?:cannot|can't|can not) (?:browse|access|provide|predict|confirm)\\b",
    "\\bas of my (?:last|knowledge)\\b", "\\bknowledge cut-?off\\b", "\\bno (?:real[- ]time|current|recent) (?:information|data|updates)\\b",
    "\\bI (?:recommend|suggest) (?:checking|visiting|referring)\\b",
    "जानकारी नहीं", "पता नहीं", "नहीं पता", "जानकारी उपलब्ध नहीं", "मेरे पास .{0,30}नहीं",
    "\\b(?:mujhe|muje) (?:nahi|nahin|nhi) pata\\b", "\\b(?:jaankari|jankari) (?:nahi|nahin|nhi)\\b", "\\bpata (?:nahi|nahin|nhi)\\b"
].join("|"), "i");

const dontKnow = (text) => { const t = String(text || "").trim(); return !t || t.length < 2 || DONT_KNOW.test(t.slice(0, 600)); };

const lastUserText = (messages) => {
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") return typeof messages[i].content === "string" ? messages[i].content : "";
    return "";
};

/* ---------- lessons: what the local model was taught before ---------- */
const STOP = new Set("the a an is are was were be to of in on for and or what when will kya hai hain ka ki ke ko se me mein aur bhi kab kaise kaun tha thi the this that with how why".split(" "));
const words = (t) => new Set(String(t || "").toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !STOP.has(w)));
function similarity(a, b) {
    const A = words(a), B = words(b);
    if (!A.size || !B.size) return 0;
    let both = 0;
    for (const w of A) if (B.has(w)) both++;
    return both / Math.min(A.size, B.size) * (both / Math.max(A.size, B.size)) ** 0.5;
}

/** Up to `max` earlier lessons close to this question: approved examples, and this account's own Groq-taught ones not rejected. */
async function lessonsFor(owner, question, { max = 2, min = 0.45, maxAgeDays = 0 } = {}) {
    if (!String(question || "").trim()) return [];
    const q = { $or: [{ status: "approved" }, { submittedBy: owner, source: "groq-teacher", status: "pending" }] };
    if (maxAgeDays) q.createdAt = { $gte: new Date(Date.now() - maxAgeDays * 86400000) };
    const rows = await AiLearningExample.find(q)
        .sort({ createdAt: -1 }).limit(400).select("prompt target").lean();
    return rows.map((r) => ({ prompt: r.prompt, target: r.target, score: similarity(question, r.prompt) }))
        .filter((r) => r.score >= min).sort((a, b) => b.score - a.score).slice(0, max);
}

const lessonText = (lessons) => lessons.length
    ? "\n\nYou were taught these answers before. Use them when they fit the question (they are correct):\n" + lessons.map((l, i) => `${i + 1}. Q: ${l.prompt.slice(0, 400)}\n   A: ${l.target.slice(0, 1200)}`).join("\n")
    : "";

/* ---------- Groq ---------- */
const groqReady = () => require("./aiAssistant").available("chat").some((p) => p.id === "groq");

const transcript = (messages, n = 8, cut = 2000) => messages.filter((m) => m.role !== "system" && typeof m.content === "string").slice(-n)
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, cut)}`).join("\n\n");

/* ---------- the web ---------- */
/** An English web search query for the user's last message (follow-ups made whole: "aur season 6?" -> "Panchayat season 6 release"). */
async function searchQuery(messages) {
    const question = lastUserText(messages);
    if (groqReady()) {
        const r = await require("./aiAssistant").complete(
            "You write web search queries. Reply with ONE short English search query (at most 10 words) that finds today's answer to the user's last message, using the conversation for context. No quotes, no explanation.",
            `Today is ${today()}.\n\n${transcript(messages, 6, 600)}`, { only: "groq", consumer: "chat", maxTokens: 400 }).catch(() => null);
        const line = r && String(r.text || "").split("\n").map((l) => l.replace(/^["'`*\s-]+|["'`*\s]+$/g, "")).find(Boolean);
        if (line && line.length <= 160) return line;
    }
    return live.plainQuery(question);
}

/** Today's web results for the conversation: [{ title, url, host, snippet, date }] ([] when nothing answered). */
async function liveSearch(messages) {
    const q = await searchQuery(messages).catch(() => live.plainQuery(lastUserText(messages)));
    return live.search(q).catch(() => []);
}

const teacherSystem = () => `You are the expert behind Stashr Chat. Today is ${today()}. Answer the user's last message directly, correctly and helpfully; use Markdown for lists and code. `
    + "Reply in the SAME language and script as the user's last message: Hinglish written in English letters gets Hinglish in English letters (never Devanagari); Hindi in Devanagari gets Hindi; English gets English. "
    + "When web search results are given, they are from today: trust them over what you remember for anything recent, give the answer first (dates, names, numbers), and say what is confirmed and what is only expected. "
    + "Never invent dates or facts; if it is still unknown, say so in one line and give what is known.";
const TEACHER_SYSTEM = teacherSystem();

/** Groq's answer to the conversation, with today's web results when given: { text, model } or null. */
async function askGroq(messages, { hits = [] } = {}) {
    if (!groqReady()) return null;
    const question = lastUserText(messages);
    const web = hits.length ? "\n\n" + live.notes(hits, today()) : "";
    const prompt = `Conversation so far:\n${transcript(messages)}${web}\n\nAnswer the user's last message: ${question}`;
    const r = await require("./aiAssistant").complete(teacherSystem(), prompt, { only: "groq", consumer: "chat", maxTokens: 1500 }).catch(() => null);
    return r && r.text ? { text: r.text, model: process.env.GROQ_MODEL || "groq" } : null;
}

/** Keeps the question and the teacher's answer as a training example (once per account and question). Returns whether it was saved. */
async function teach(user, question, answer, model) {
    const prompt = String(question || "").trim().slice(0, 4000), target = String(answer || "").trim().slice(0, 6000);
    if (prompt.length < 5 || target.length < 2 || sensitive([{ content: prompt }, { content: target }])) return false;
    if (await AiLearningExample.exists({ submittedBy: user._id, prompt })) return false;
    await AiLearningExample.create({ scope: "general", prompt, target, source: "groq-teacher", provider: "groq", model: String(model || "").slice(0, 120),
        consent: true, sanitized: true, status: "pending", submittedBy: user._id, submittedByEmail: String(user.email || "").slice(0, 200) });
    return true;
}

module.exports = { dontKnow, lessonsFor, lessonText, similarity, askGroq, teach, groqReady, lastUserText, sensitive, TEACHER_SYSTEM, teacherSystem,
    today, searchQuery, liveSearch, needsFresh: live.needsFresh, notes: live.notes, sourceList: live.sourceList };

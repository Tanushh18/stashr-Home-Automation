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
    // a first question searches as it is (no extra model call); only a follow-up ("aur season 6?") needs the chat to make sense
    const followUp = messages.filter((m) => m.role === "user").length > 1;
    if (followUp && groqReady()) {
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

/* ---------- the user's language ---------- */
const HINGLISH_WORDS = /\b(?:kya|kyaa|ky|hai|hain|h|ho|hoga|hogi|hota|hoti|tha|thi|kaise|kaisa|kaisi|kese|mujhe|muje|mera|meri|mere|tum|tera|teri|aap|apna|nahi|nahin|nhi|ni|batao|btao|bata|samjhao|karna|krna|karo|kro|kar|kr|karu|karun|chahiye|chaiye|aur|bhi|bhai|yaar|yr|kab|kaun|kon|kitna|kitne|kitni|kyun|kyu|kyon|accha|acha|achha|thik|theek|sab|sb|kuch|kch|wala|wali|raha|rahi|rahe|gaya|gayi|aaega|aayega|jaldi|jldi|abhi|matlab|lekin|toh|haan|na|ab|yeh|ye|woh|wo|vo|bdia|badhiya|bahut|bht|kaafi|ke|ka|ki|ko|se|mein|pe)\b/gi;
/** "hindi" (Devanagari), "hinglish" (Hindi in English letters) or "english", from the user's last message. */
function langOf(text) {
    const t = String(text || "");
    if (/[\u0900-\u097F]/.test(t)) return "hindi";
    const words = t.toLowerCase().match(/[a-z]+/g) || [];
    if (!words.length) return "english";
    const hi = (t.match(HINGLISH_WORDS) || []).length;
    return hi >= 2 || (hi >= 1 && words.length <= 3) || hi / words.length >= 0.25 ? "hinglish" : "english";
}
/** The one-line language rule for this reply (models follow a plain, specific instruction far better than a general one). */
const langRule = (text) => ({
    hindi: "The user wrote in Hindi (Devanagari): reply in Hindi, in Devanagari.",
    hinglish: "The user wrote in Hinglish (Hindi typed in English letters): reply in Hinglish written ONLY in English (Latin) letters, the way they type. Do NOT use Devanagari or any Hindi script at all.",
    english: "The user wrote in English: reply in English."
})[langOf(text)];

/* ---------- Groq as the main answerer (streamed, ChatGPT-style) ---------- */
const CHAT_MODEL = () => process.env.GROQ_CHAT_MODEL || process.env.GROQ_MODEL || "openai/gpt-oss-120b";

const chatSystem = ({ hits = [], custom = "", question = "" } = {}) => [
    custom ? custom.trim() : "",
    `You are Stashr Chat, a knowledgeable and friendly assistant, as good as ChatGPT. Today is ${today()}.`,
    "Give complete, correct and well-organised answers. Open with the answer itself in the first line, with no label in front of it. Then add the details that help, such as facts, steps, examples, numbers, options and caveats, under headings that name the topic (never generic headings about the answer itself). "
        + "Use Markdown: short headings for longer answers, bullet or numbered lists, tables for comparisons, code blocks for code. "
        + "Fit the length to the question: one or two lines for small talk and simple facts; thorough for explanations, how-tos, comparisons, plans and advice. No filler, no repeating the question.",
    "Reply in the SAME language and script as the user's last message: English gets English; Hinglish written in English letters (like 'kya haal hai') gets Hinglish in English letters, never Devanagari; Hindi in Devanagari gets Hindi.",
    "A message with [Photo …: description] means the user sent a photo that shows that: answer as if you saw it.",
    hits.length ? live.notes(hits, today()) + "\nThese results are from today: use them over what you remember for anything recent, give the answer first (dates, names, numbers), and say what is confirmed and what is only expected. Do not list the sources yourself; they are shown under the answer." : "",
    "Never invent facts, dates or links. If something is unknown, say so in one line and give what is known.",
    question ? langRule(question) : ""
].filter(Boolean).join("\n\n");

/**
 * Effort for gpt-oss: "low" for chat (first words in about a second); "medium" for code, server questions and long work,
 * where a little more thought (about a second) makes the answer clearly better. GROQ_CHAT_EFFORT sets one level for all.
 */
const HARD_TASKS = new Set(["code", "infra", "longform"]);
const effortFor = (task) => (/^(low|medium|high)$/.test(process.env.GROQ_CHAT_EFFORT || "") ? process.env.GROQ_CHAT_EFFORT : HARD_TASKS.has(task) ? "medium" : "low");

/**
 * Groq answers the conversation itself (all its turns), streaming: onText(piece) for each piece. Tries each Groq key the
 * "chat" service may use (a limited key -> the next). -> { text, model } or null when no key answered.
 */
async function streamGroq(messages, { hits = [], custom = "", task = "general", onText = () => {}, signal, fetchImpl = fetch } = {}) {
    const ai = require("./aiAssistant"), pool = require("./groqPool");
    const keys = ai.keyOrder({ id: "groq" }, "chat");
    if (!keys.length) { pool.noteBlocked("chat"); return null; }
    const model = CHAT_MODEL();
    const turns = messages.filter((m) => m.role !== "system" && typeof m.content === "string" && m.content.trim()).slice(-24)
        .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content.slice(0, 24000) }));
    const question = lastUserText(messages);
    // the language rule once more after the question: the model reads it last, so a Hinglish question is not answered in Devanagari
    const base = { model, stream: true, max_completion_tokens: 4096, temperature: 0.6,
        messages: [{ role: "system", content: chatSystem({ hits, custom, question }) }, ...turns, { role: "system", content: langRule(question) }] };
    const tuned = /gpt-oss/.test(model) ? { ...base, reasoning_effort: effortFor(task) } : base;
    for (const key of keys) {
        for (const body of tuned === base ? [base] : [tuned, base]) {   // an older model may not know reasoning_effort: ask again without it
            let r;
            try {
                pool.record("chat", { requests: 1 });
                r = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(body), signal });
            } catch (e) { if (e.name === "AbortError" && signal && signal.aborted) throw e; break; }
            if (r.status === 400 && body !== base) continue;
            if (!r.ok || !r.body) break;                                   // limited or failing: the next key
            const dec = new TextDecoder();
            let buf = "", text = "", tokens = 0;
            for await (const chunk of r.body) {
                buf += dec.decode(chunk, { stream: true });
                let i;
                while ((i = buf.indexOf("\n")) >= 0) {
                    const line = buf.slice(0, i).trim();
                    buf = buf.slice(i + 1);
                    if (!line.startsWith("data:") || line === "data: [DONE]") continue;
                    let j; try { j = JSON.parse(line.slice(5)); } catch (e) { continue; }
                    const piece = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
                    if (piece) { text += piece; onText(piece); }
                    const u = (j.x_groq && j.x_groq.usage) || j.usage;
                    if (u && u.total_tokens) tokens = u.total_tokens;
                }
            }
            if (tokens) pool.record("chat", { requests: 0, tokens });
            if (text.trim()) return { text, model };
            break;
        }
    }
    return null;
}

/* ---------- who answers ---------- */
/* Small talk and plain sums: the local fast model answers these in under a second. Everything else is worth the better model. */
const TRIVIAL = /^\s*(?:(?:hi+|hello+|hey+|hii+|yo|hola|namaste|namaskar|thanks?|thank you|thanku|thx|ty|ok(?:ay)?|cool|nice|great|bye|good ?(?:morning|night|evening|afternoon)|gm|gn|kaise ho|kaisa hai|kya haal(?: hai)?|sab badhiya|theek hai|accha|achha|shukriya|dhanyavaad)(?:\s+(?:bro|bhai|yaar|dost|there|buddy|ji|sir))?[\s!.?🙂😊👍]*|[\d\s.+\-*/×÷^%()=]+(?:\?|kitna(?: hota)?(?: hai)?\??|=\s*\?)?)\s*$/i;
const trivial = (question) => TRIVIAL.test(String(question || "")) && String(question || "").length <= 60;

/**
 * Who answers first, decided at once by rules (no model call):
 *   - "local" (the Stashr AI gateway): a message with a secret or personal data (it never leaves the server), extraction,
 *     a local model picked by hand, no Groq key, or CHAT_ROUTE=local-first; small talk too with CHAT_LOCAL_SMALLTALK=on
 *     (worth it once a good small model stays loaded on the server; llama3.2:1b answers small talk badly);
 *   - "groq": everything else, streamed (first words in about a second, the best answers).
 * Before either, a question Groq already answered word for word is answered from memory (memoryFor), with no model at all.
 */
const LOCAL_TASKS = new Set(["extract"]);
function plan({ model = "auto", question = "", mayAsk = true, task = "general", groqUp = groqReady() } = {}) {
    if (!mayAsk || !groqUp) return "local";
    if (model === "groq") return "groq";
    if (model !== "auto" || /^local/i.test(process.env.CHAT_ROUTE || "")) return "local";
    if (LOCAL_TASKS.has(task)) return "local";
    if (trivial(question) && /^(on|1|true|yes)$/i.test(process.env.CHAT_LOCAL_SMALLTALK || "")) return "local";
    return "groq";
}

/**
 * Stashr memory: the answer Groq gave to (almost) this exact question before, when it is safe to give again: a first message
 * (a follow-up depends on the chat before it), not about today (news goes stale), and the lesson is a near match.
 */
const MEMORY_SCORE = 0.9;
function memoryFor({ lessons = [], messages = [], question = "", fresh = false, model = "auto" } = {}) {
    if (fresh || model !== "auto" || messages.filter((m) => m.role === "user").length !== 1) return null;
    const best = lessons.filter((l) => l.score >= MEMORY_SCORE && l.target && l.target.trim().length > 1).sort((a, b) => b.score - a.score)[0];
    return best && langOf(best.prompt) === langOf(question) ? best : null;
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
    today, searchQuery, liveSearch, needsFresh: live.needsFresh, notes: live.notes, sourceList: live.sourceList,
    streamGroq, chatSystem, plan, trivial, effortFor, CHAT_MODEL, langOf, langRule, memoryFor, MEMORY_SCORE };

/*
 * The in-house Jarvis model's lessons: Groq's answers to real Jarvis conversations, from the JarvisTurn log.
 *   node ml/jarvis/buildData.js <outDir>        (reads MONGO_URL from server/config.env)
 * Writes train.jsonl ({ messages, tools }: the conversation Jarvis had and Groq's answer, a tool call or words) and
 * test-cases.jsonl: about 1 in 8 first answers to a new question are held out and never trained on; the nightly test checks how
 * often the in-house model makes the SAME choice as Groq (the same tool, or a plain answer).
 * Exits with code 3 when there are too few lessons yet (the nightly run then skips Jarvis).
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MIN_LESSONS = 20;
const MAX_ROWS = 6000;

/** OpenAI-style messages -> the shape Qwen's chat template wants (tool-call arguments as objects). Pure. */
function forQwen(messages) {
    return (messages || []).map((m) => {
        const out = { role: m.role, content: typeof m.content === "string" ? m.content : "" };
        if (m.tool_calls && m.tool_calls.length) {
            out.tool_calls = m.tool_calls.map((c) => {
                let args = c.function && c.function.arguments;
                if (typeof args === "string") { try { args = JSON.parse(args || "{}"); } catch { args = {}; } }
                return { type: "function", function: { name: c.function && c.function.name, arguments: args || {} } };
            });
        }
        if (m.role === "tool" && m.name) out.name = m.name;
        return out;
    }).filter((m) => ["system", "user", "assistant", "tool"].includes(m.role));
}

/** Groq's answer as the assistant message to learn. Pure. */
function target(r) {
    const calls = (r.toolCalls || []).filter((c) => c && c.name);
    if (calls.length) return { role: "assistant", content: "", tool_calls: calls.map((c) => ({ type: "function", function: { name: c.name, arguments: c.args || {} } })) };
    const text = String(r.content || "").trim();
    return text ? { role: "assistant", content: text } : null;
}

/** Rows (newest first) + the tool schemas -> { train, test }. Pure, for the tests. */
function build(rows, tools) {
    const seen = new Set(), train = [], test = [];
    for (const r of rows) {
        if (r.provider !== "groq" || !Array.isArray(r.messages) || !r.messages.length) continue;     // only Groq's answers are lessons
        const msgs = forQwen(r.messages), t = target(r);
        if (!t || !msgs.length) continue;
        const k = crypto.createHash("sha1").update(JSON.stringify(msgs.slice(1))).digest("hex");      // the system message has the time in it
        if (seen.has(k)) continue;                                                                  // the newest answer wins
        seen.add(k);
        // The tools that sentence was shown: Jarvis offers only the Stashr actions a sentence is about (utils/jarvis.js schemasFor).
        const lastUser = [...msgs].reverse().find((m) => m.role === "user");
        const withTools = r.withTools ? (typeof tools === "function" ? tools(lastUser ? lastUser.content : "") : tools) : null;
        const first = msgs[msgs.length - 1].role === "user";
        if (first && withTools && parseInt(k.slice(0, 8), 16) % 8 === 0) {
            test.push({ messages: msgs, tools: withTools, expect: t.tool_calls ? t.tool_calls[0].function.name : "answer" });
            continue;
        }
        train.push({ messages: [...msgs, t], ...(withTools ? { tools: withTools } : {}) });
    }
    return { train, test };
}

async function main() {
    const out = process.argv[2] || path.join(require("os").homedir(), "stashr-jarvis", "data");
    require("dotenv").config({ path: path.join(__dirname, "../../config.env"), quiet: true });
    const mongoose = require("mongoose");
    await mongoose.connect(process.env.MONGO_URL);
    const JarvisTurn = require("../../models/jarvisTurn");
    const rows = await JarvisTurn.find({ provider: "groq" }).sort({ at: -1 }).limit(MAX_ROWS).lean();
    await mongoose.disconnect();
    const { train, test } = build(rows, require("../../utils/jarvis").schemasFor);
    fs.mkdirSync(out, { recursive: true });
    const w = (f, list) => fs.writeFileSync(path.join(out, f), list.map((x) => JSON.stringify(x)).join("\n") + (list.length ? "\n" : ""));
    w("train.jsonl", train);
    w("test-cases.jsonl", test);
    console.log(`jarvis lessons: train ${train.length}, held out ${test.length} (from ${rows.length} answers) -> ${out}`);
    if (train.length < MIN_LESSONS) { console.log(`fewer than ${MIN_LESSONS} lessons yet: no training tonight`); process.exit(3); }
}

if (require.main === module) main().catch((e) => { console.error("jarvis buildData failed:", e.message); process.exit(1); });

module.exports = { build, forQwen, target, MIN_LESSONS };

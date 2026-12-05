const { describe, test, beforeEach, after: afterAll } = require("node:test");
const expect = require("./expect");

for (const k of Object.keys(process.env)) if (/^GROQ_API_KEY/i.test(k)) delete process.env[k];
process.env.GROQ_API_KEY = "gsk_first_key_aaaa";
process.env.GROQ_API_KEY_2 = "gsk_second_key_bbbb";
delete process.env.GROQ_CHAT_MODEL; delete process.env.GROQ_MODEL; delete process.env.GROQ_CHAT_EFFORT; delete process.env.CHAT_ROUTE;
const pool = require("../utils/groqPool");
const t = require("../utils/chatTeacher");

const sseOf = (...pieces) => new Response(pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join("")
    + `data: ${JSON.stringify({ choices: [{ delta: {} }], x_groq: { usage: { total_tokens: 321 } } })}\n\ndata: [DONE]\n\n`, { status: 200 });

describe("Stashr Chat: Groq streams its answer, and who answers first", () => {
    beforeEach(() => pool.reset());
    afterAll(() => pool.reset());

    test("streams the whole conversation with a ChatGPT-style system prompt; a limited key -> the next key", async () => {
        const seen = [], pieces = [];
        const fetchImpl = async (url, opts) => {
            seen.push({ url, key: opts.headers.Authorization, body: JSON.parse(opts.body) });
            if (seen.length === 1) return new Response("rate limited", { status: 429 });
            return sseOf("Mutual fund ", "ek pool hai.");
        };
        const convo = [{ role: "system", content: "local instructions" }, { role: "user", content: "mutual fund kya hai" }, { role: "assistant", content: "..." }, { role: "user", content: "aur SIP?" }];
        const g = await t.streamGroq(convo, { custom: "Call me Ana.", fetchImpl, onText: (p) => pieces.push(p) });
        expect(g).toEqual({ text: "Mutual fund ek pool hai.", model: "openai/gpt-oss-120b" });
        expect(pieces).toEqual(["Mutual fund ", "ek pool hai."]);
        expect(seen.length).toBe(2);
        expect(seen[0].key).not.toBe(seen[1].key);                                   // the second key after a 429
        const body = seen[1].body;
        expect(body).toMatchObject({ model: "openai/gpt-oss-120b", stream: true, reasoning_effort: "low" });
        expect(body.messages.at(-1)).toEqual({ role: "system", content: "The user wrote in Hinglish (Hindi typed in English letters): reply in Hinglish written ONLY in English (Latin) letters, the way they type. Do NOT use Devanagari or any Hindi script at all." });
        expect(body.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "system"]);   // the real turns (not a transcript), then the language rule
        expect(body.messages[0].content).toContain("Call me Ana.");
        expect(body.messages[0].content).toContain("as good as ChatGPT");
        expect(body.messages[0].content).toContain("Do NOT use Devanagari");                        // "aur SIP?" is Hinglish
        expect(body.messages[0].content).not.toContain("local instructions");
        expect(pool.snapshot().services.find((s) => s.id === "chat").today.tokens).toBe(321);
    });

    test("a model that does not know reasoning_effort is asked again without it", async () => {
        process.env.GROQ_CHAT_MODEL = "openai/gpt-oss-20b";
        const bodies = [];
        try {
            const g = await t.streamGroq([{ role: "user", content: "hi" }], { fetchImpl: async (url, opts) => {
                const b = JSON.parse(opts.body); bodies.push(b);
                return b.reasoning_effort ? new Response("unknown field", { status: 400 }) : sseOf("ok");
            } });
            expect(g.text).toBe("ok");
            expect(bodies.length).toBe(2);
            expect(bodies[1].reasoning_effort).toBe(undefined);
        } finally { delete process.env.GROQ_CHAT_MODEL; }
    });

    test("web results go into the instructions; no key answers -> null", async () => {
        let sys = "";
        await t.streamGroq([{ role: "user", content: "panchayat 5 aaya?" }], { hits: [{ title: "P5 out", host: "GQ India", snippet: "out now", date: "2026-12-02", url: "https://x" }],
            fetchImpl: async (url, opts) => { sys = JSON.parse(opts.body).messages[0].content; return sseOf("haan"); } });
        expect(sys).toContain("[1] P5 out (GQ India, 2026-12-02): out now");
        expect(await t.streamGroq([{ role: "user", content: "x" }], { fetchImpl: async () => new Response("down", { status: 503 }) })).toBe(null);
    });

    test("the plan: Groq streams; local for secrets, extraction, a picked model, no Groq; small talk local only when switched on", () => {
        const p = (question, extra = {}) => t.plan({ question, task: require("../aiGateway/lib/routing").classify(question), groqUp: true, ...extra });
        expect(p("hi")).toBe("groq");
        expect(p("explain black holes simply")).toBe("groq");
        expect(p("fix this python function, it throws a syntax error")).toBe("groq");
        expect(p("extract the dates from this text as json: met on 3 May, paid 9 June")).toBe("local");
        expect(p("explain black holes simply", { mayAsk: false })).toBe("local");
        expect(p("explain black holes simply", { groqUp: false })).toBe("local");
        expect(p("hi", { model: "groq" })).toBe("groq");
        expect(p("explain black holes simply", { model: "qwen3.5:9b" })).toBe("local");
        process.env.CHAT_ROUTE = "local-first";
        try { expect(p("explain black holes simply")).toBe("local"); } finally { delete process.env.CHAT_ROUTE; }
        process.env.CHAT_LOCAL_SMALLTALK = "on";
        try { expect(p("hi")).toBe("local"); expect(p("explain black holes simply")).toBe("groq"); } finally { delete process.env.CHAT_LOCAL_SMALLTALK; }
    });

    test("Stashr memory: only a near-identical first question, not about today, in the same language", () => {
        const lessons = [{ prompt: "explain how a mutual fund works", target: "A mutual fund pools money.", score: 1 }];
        const one = [{ role: "user", content: "explain how a mutual fund works" }];
        expect(t.memoryFor({ lessons, messages: one, question: one[0].content }).target).toBe("A mutual fund pools money.");
        expect(t.memoryFor({ lessons: [{ ...lessons[0], score: 0.7 }], messages: one, question: one[0].content })).toBe(null);
        expect(t.memoryFor({ lessons, messages: one, question: one[0].content, fresh: true })).toBe(null);
        expect(t.memoryFor({ lessons, messages: one, question: one[0].content, model: "qwen3.5:9b" })).toBe(null);
        expect(t.memoryFor({ lessons, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }, ...one], question: one[0].content })).toBe(null);
        expect(t.memoryFor({ lessons: [{ ...lessons[0], prompt: "mutual fund kya hai bhai" }], messages: one, question: one[0].content })).toBe(null);   // other language
        expect(require("../utils/liveSearch").needsFresh("5*12 kitna hai")).toBe(false);   // a sum is not a price question
    });

    test("language: Hinglish is answered in English letters, English in English, Hindi in Devanagari", () => {
        expect(t.langOf("panchayat ka agla season kab aaega")).toBe("hinglish");
        expect(t.langOf("sb bdia h na")).toBe("hinglish");
        expect(t.langOf("is it ok to go to the park")).toBe("english");
        expect(t.langOf("hi")).toBe("english");
        expect(t.langOf("पंचायत कब आएगा")).toBe("hindi");
        expect(t.chatSystem({ question: "mujhe goa trip plan karna hai" })).toContain("Do NOT use Devanagari");
        expect(t.chatSystem({ question: "plan a goa trip" })).toContain("reply in English");
        expect(t.chatSystem({ question: "x" })).toContain("with no label in front of it");
    });

    test("effort: low for chat, medium for code and long work", () => {
        expect(t.effortFor("general")).toBe("low");
        expect(t.effortFor("hindi")).toBe("low");
        expect(t.effortFor("code")).toBe("medium");
        expect(t.effortFor("longform")).toBe("medium");
    });
});

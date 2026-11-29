const { describe, test, afterEach } = require("node:test");
const expect = require("./expect");
const brain = require("../utils/jarvisBrain");
const llm = require("../utils/jarvisLLM");

const env = { ...process.env };
afterEach(() => { process.env = { ...env }; });

/** A fake fetch: Groq and Ollama answer (or fail) as told; the URLs called are recorded. */
function fakeFetch({ groq = true, local = true } = {}) {
    const calls = [];
    const f = async (url) => {
        const isGroq = String(url).includes("groq");
        calls.push(isGroq ? "groq" : "local");
        const ok = isGroq ? groq : local;
        if (!ok) return { ok: false, status: 429, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => (isGroq ? { choices: [{ message: { content: "from groq" } }] } : { message: { content: "from local" } }) };
    };
    f.calls = calls;
    return f;
}

describe("jarvis brain", () => {
    test("the choice and its order", () => {
        process.env.GROQ_API_KEY = "k"; process.env.OLLAMA_URL = "http://x";
        const ids = (o) => llm.brains(o).map((b) => b.id);
        expect(ids({ mode: "auto" })).toEqual(["groq", "local"]);
        expect(ids({ mode: "auto", graduated: true })).toEqual(["local", "groq"]);
        expect(ids({ mode: "cloud", graduated: true })).toEqual(["groq", "local"]);
        expect(ids({ mode: "local" })).toEqual(["local"]);
        expect(ids({ mode: "cloud", privateOnly: true })).toEqual(["local"]);
        expect(brain.modeOf({ jarvis: { brain: "local" } })).toBe("local");
        expect(brain.modeOf({ jarvis: { brain: "weird" } })).toBe("auto");
        expect(brain.modeOf(null)).toBe("auto");
    });

    test("every answer is logged with who gave it; Groq limited -> the in-house model", async () => {
        process.env.GROQ_API_KEY = "k"; process.env.OLLAMA_URL = "http://x";
        const logged = [];
        const messages = [{ role: "user", content: "hi" }];
        const r = await llm.chat({ messages, fetchImpl: fakeFetch(), log: (x) => logged.push(x) });
        expect(r.provider).toBe("groq");
        messages.push({ role: "assistant", content: "later" });                    // the agent goes on: the log keeps its own copy
        await new Promise((res) => setImmediate(res));
        expect(logged[0].provider).toBe("groq");
        expect(logged[0].messages.length).toBe(1);
        const f = fakeFetch({ groq: false });
        expect((await llm.chat({ messages, fetchImpl: f, log: () => {} })).provider).toBe("local");
        // Limited (429): each Groq model has its own limits, so the other Groq models are tried before the in-house one.
        expect(f.calls).toEqual(["groq", "groq", "groq", "groq", "local"]);
        const f2 = fakeFetch();
        expect((await llm.chat({ messages, fetchImpl: f2, mode: "local" })).provider).toBe("local");
        expect(f2.calls).toEqual(["local"]);
    });
});

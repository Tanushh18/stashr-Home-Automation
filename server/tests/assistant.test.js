const { describe, test, beforeEach } = require("node:test");
const expect = require("./expect");
const ai = require("../utils/aiAssistant");

const KEYS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GROQ_API_KEY", "GEMINI_API_KEY", "GOOGLE_CSE_KEY", "GOOGLE_CSE_CX"];
const reply = (body, ok = true) => async () => ({ ok, json: async () => body });
beforeEach(() => KEYS.forEach((k) => delete process.env[k]));

describe("search assistant", () => {
    test("no key: a clear message, nothing sent", async () => {
        let e; try { await ai.ask("hi", { fetchImpl: async () => { throw new Error("no"); } }); } catch (x) { e = x; }
        expect(e.status).toBe(503);
    });
    test("the chosen provider answers; a failing one falls through to the next", async () => {
        process.env.ANTHROPIC_API_KEY = "a"; process.env.OPENAI_API_KEY = "b";
        const urls = [];
        const f = async (url) => { urls.push(url); return url.includes("anthropic") ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => ({ choices: [{ message: { content: " 4 " } }] }) }; };
        const r = await ai.ask("2+2?", { want: "claude", fetchImpl: f });
        expect(r.provider).toBe("chatgpt"); expect(r.answer).toBe("4"); expect(urls.length).toBe(2);
    });
    test("Claude's reply is read from its content blocks", async () => {
        process.env.ANTHROPIC_API_KEY = "a";
        expect((await ai.ask("hello", { fetchImpl: reply({ content: [{ type: "text", text: "Namaste" }] }) })).answer).toBe("Namaste");
    });
    test("web results need the Google keys, keep only https links", async () => {
        expect(await ai.web("cricket")).toEqual([]);
        process.env.GOOGLE_CSE_KEY = "k"; process.env.GOOGLE_CSE_CX = "x";
        const r = await ai.web("cricket", { fetchImpl: reply({ items: [{ title: "A", link: "https://a.com/x", snippet: "s", displayLink: "a.com" }, { title: "B", link: "http://b.com" }] }) });
        expect(r.length).toBe(1); expect(r[0].host).toBe("a.com");
    });
});

describe("the local model (Ollama)", () => {
    test("callers that prefer it try it first; it sends the system and prompt to Ollama with JSON output", async () => {
        const saved = { ...process.env };
        process.env.OLLAMA_URL = "http://127.0.0.1:11434/"; process.env.OLLAMA_MODEL = "stashr-qwen"; process.env.GEMINI_API_KEY = "g";
        const calls = [];
        const fetchImpl = async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({ message: { content: "{\"answer\":\"2\",\"sure\":true}" } }) }; };
        try {
            const r = await ai.complete("SYS", "Q", { prefer: "local", fetchImpl });
            expect(r).toEqual({ provider: "local", text: "{\"answer\":\"2\",\"sure\":true}" });
            expect(calls[0].url).toBe("http://127.0.0.1:11434/api/chat");
            expect(calls[0].body.model).toBe("stashr-qwen");
            expect(calls[0].body.format).toBe("json");
            expect(calls[0].body.messages).toEqual([{ role: "system", content: "SYS" }, { role: "user", content: "Q" }]);
            expect(ai.available().map((p) => p.id)).toEqual(["gemini", "local"]);     // the general assistant still tries the cloud first
        } finally { process.env = saved; }
    });
});

describe("several keys for one provider", () => {
    test("three Groq keys are taken in turn, and a limited key passes the call to the next", async () => {
        const saved = { ...process.env };
        for (const k of Object.keys(process.env)) if (/^(GROQ|ANTHROPIC|OPENAI|GEMINI)_API_KEY|^OLLAMA_URL/.test(k)) delete process.env[k];
        process.env.GROQ_API_KEY = "k1"; process.env.GROQ_API_KEY_2 = "k2"; process.env.GROQ_API_KEY_3 = "k3";
        const used = [];
        const fetchImpl = async (url, opts) => {
            const key = opts.headers.Authorization.replace("Bearer ", ""); used.push(key);
            if (key === "k1") return { ok: false, status: 429, json: async () => ({ error: "rate limited" }) };
            return { ok: true, json: async () => ({ choices: [{ message: { content: "hi from " + key } }] }) };
        };
        try {
            expect(ai.available()).toEqual([{ id: "groq", label: "Groq", model: process.env.GROQ_MODEL || "openai/gpt-oss-120b", keys: 3 }]);
            const a = await ai.complete("S", "Q", { fetchImpl });
            expect(a.text).toBe("hi from k2");                 // k1 was limited
            const b = await ai.complete("S", "Q", { fetchImpl });
            expect(b.text).toMatch(/^hi from k[23]$/);
            expect(used.length >= 3).toBe(true);
        } finally { process.env = saved; }
    });
});

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const brain = require("../utils/liBrain");
const ai = require("../utils/aiAssistant");

describe("LinkedIn answer provider selection", () => {
    test("prefers Groq for a suitable unknown text question", async () => {
        let options;
        const profile = { skillYears: { python: 1 }, certifications: [] };
        const result = await brain.askModel(
            { label: "Why are you interested in this role?", kind: "text", options: [] },
            profile,
            [],
            { complete: async (_system, _prompt, received) => {
                options = received;
                return { provider: "groq", text: JSON.stringify({ answer: "The role matches my skills and learning goals.", sure: true, evidence: "python 1y" }) };
            } }
        );
        assert.equal(options.prefer, "groq");
        assert.equal(options.exclude, "local");
        assert.equal(result.provider, "groq");
        assert.match(result.answer, /matches my skills/);
    });



    test("cloud completion collects every configured key even when the first key returns text", async () => {
        const before = {
            one: process.env.ANTHROPIC_API_KEY,
            two: process.env.ANTHROPIC_API_KEY_2
        };
        process.env.ANTHROPIC_API_KEY = "key-one";
        process.env.ANTHROPIC_API_KEY_2 = "key-two";
        const seen = [];
        try {
            const responses = await ai.complete("system", "prompt", {
                only: "claude",
                collectAll: true,
                fetchImpl: async (_url, init) => {
                    const key = init.headers["x-api-key"];
                    seen.push(key);
                    return {
                        ok: true,
                        json: async () => ({ content: [{ type: "text", text: key === "key-one" ? '{"answer":"UNKNOWN","sure":false}' : '{"answer":"supported","sure":true}' }] })
                    };
                }
            });
            assert.deepEqual(new Set(seen), new Set(["key-one", "key-two"]));
            assert.equal(responses.length, 2);
            assert.ok(responses.every((x) => x.provider === "claude"));
        } finally {
            if (before.one === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before.one;
            if (before.two === undefined) delete process.env.ANTHROPIC_API_KEY_2; else process.env.ANTHROPIC_API_KEY_2 = before.two;
        }
    });

    test("Ollama completion discovers and tries all installed local models", async () => {
        const before = {
            url: process.env.OLLAMA_URL,
            model: process.env.OLLAMA_MODEL,
            list: process.env.LI_ANSWER_LOCAL_MODELS
        };
        process.env.OLLAMA_URL = "http://ollama.test";
        process.env.OLLAMA_MODEL = "qwen3.5:9b";
        delete process.env.LI_ANSWER_LOCAL_MODELS;
        const used = [];
        try {
            const responses = await ai.complete("system", "prompt", {
                only: "local",
                collectAll: true,
                allLocalModels: true,
                fetchImpl: async (url, init = {}) => {
                    if (String(url).endsWith("/api/tags")) {
                        return { ok: true, json: async () => ({ models: [{ name: "qwen3.5:9b" }, { name: "qwen2.5:3b-instruct" }] }) };
                    }
                    const body = JSON.parse(init.body);
                    used.push(body.model);
                    return { ok: true, json: async () => ({ message: { content: '{"answer":"UNKNOWN","sure":false}' } }) };
                }
            });
            assert.deepEqual(used, ["qwen3.5:9b", "qwen2.5:3b-instruct"]);
            assert.equal(responses.length, 2);
            assert.ok(responses.every((x) => x.provider === "local"));
        } finally {
            if (before.url === undefined) delete process.env.OLLAMA_URL; else process.env.OLLAMA_URL = before.url;
            if (before.model === undefined) delete process.env.OLLAMA_MODEL; else process.env.OLLAMA_MODEL = before.model;
            if (before.list === undefined) delete process.env.LI_ANSWER_LOCAL_MODELS; else process.env.LI_ANSWER_LOCAL_MODELS = before.list;
        }
    });
    test("a response without matching resume evidence is rejected", async () => {
        const result = await brain.askModel(
            { label: "Describe your approach to API debugging", kind: "text", options: [] },
            { skillYears: { python: 1 }, certifications: [] },
            [],
            { providers: ["claude"], complete: async () => ({ provider: "claude", text: JSON.stringify({ answer: "I led a large team", sure: true, evidence: "large team" }) }) }
        );
        assert.equal(result, null);
    });
    test("never asks Groq to guess sensitive personal questions", async () => {
        let called = false;
        const result = await brain.askModel(
            { label: "What is your expected salary?", kind: "text", options: [] },
            { skillYears: {} },
            [],
            { complete: async () => { called = true; return null; } }
        );
        assert.equal(called, false);
        assert.equal(result, null);
    });
});

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const brain = require("../utils/liBrain");

describe("LinkedIn answer provider selection", () => {
    test("prefers Groq for a suitable unknown text question", async () => {
        let options;
        const profile = { skillYears: {}, certifications: [] };
        const result = await brain.askModel(
            { label: "Why are you interested in this role?", kind: "text", options: [] },
            profile,
            [],
            { complete: async (_system, _prompt, received) => {
                options = received;
                return { provider: "groq", text: JSON.stringify({ answer: "The role matches my skills and learning goals.", sure: true }) };
            } }
        );
        assert.equal(options.prefer, "groq");
        assert.equal(options.exclude, "local");
        assert.equal(result.provider, "groq");
        assert.match(result.answer, /matches my skills/);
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

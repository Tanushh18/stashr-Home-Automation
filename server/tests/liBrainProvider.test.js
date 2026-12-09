const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const brain = require("../utils/liBrain");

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

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const ai = require("../utils/aiAssistant");

describe("vision completion input guard", () => {
    test("rejects unsupported image types before calling a provider", async () => {
        let called = false;
        const result = await ai.completeVision("system", "prompt", {
            imageBase64: "a".repeat(120),
            mimeType: "image/gif",
            fetchImpl: async () => { called = true; throw new Error("must not be called"); }
        });
        assert.equal(result, null);
        assert.equal(called, false);
    });

    test("rejects screenshots above the request-size guard", async () => {
        let called = false;
        const result = await ai.completeVision("system", "prompt", {
            imageBase64: "a".repeat(700001),
            mimeType: "image/jpeg",
            fetchImpl: async () => { called = true; throw new Error("must not be called"); }
        });
        assert.equal(result, null);
        assert.equal(called, false);
    });
});

describe("visual provider configuration", () => {
    test("requires an explicit vision model override instead of reusing the text default", () => {
        const keyBefore = process.env.OPENAI_API_KEY;
        const modelBefore = process.env.FORM_AGENT_OPENAI_MODEL;
        try {
            process.env.OPENAI_API_KEY = "test-openai-key";
            delete process.env.FORM_AGENT_OPENAI_MODEL;
            assert.equal(ai.visionProviders("linkedin").some((p) => p.id === "chatgpt"), false);
            process.env.FORM_AGENT_OPENAI_MODEL = "test-vision-model";
            assert.equal(ai.visionProviders("linkedin").some((p) => p.id === "chatgpt" && p.model === "test-vision-model"), true);
        } finally {
            if (keyBefore === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = keyBefore;
            if (modelBefore === undefined) delete process.env.FORM_AGENT_OPENAI_MODEL; else process.env.FORM_AGENT_OPENAI_MODEL = modelBefore;
        }
    });
});

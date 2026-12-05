const { describe, test, beforeEach } = require("node:test");
const expect = require("./expect");
const ollama = require("../aiGateway/lib/ollama");
const warm = require("../aiGateway/lib/warm");

describe("AI gateway: small models stay loaded, bigger ones are loaded ahead", () => {
    let loads, loadedNow;
    beforeEach(() => {
        warm._reset(); loads = []; loadedNow = ["qwen3.5:9b"];
        ollama.listModels = async () => [{ name: "llama3.2:1b", size: 1.3e9 }, { name: "qwen2.5:0.5b", size: 0.4e9 }, { name: "qwen3.5:9b", size: 6.6e9 }, { name: "qwen2.5:3b-instruct", size: 1.9e9 }];
        ollama.loadedModels = async () => loadedNow.map((name) => ({ name }));
        ollama.load = async (name, keep) => { loads.push([name, keep]); return true; };
    });

    test("small: an alias fast/tiny, or small on disk", async () => {
        expect(await warm.isSmall({ name: "llama3.2:1b" })).toBe(true);
        expect(await warm.isSmall({ name: "qwen3.5:9b" })).toBe(false);
        expect(await warm.isSmall({ name: "big:70b", aliases: ["fast"] })).toBe(true);
    });

    test("the enabled small models are loaded for good; a loaded or disabled one is left alone", async () => {
        const AiModel = { find: () => ({ lean: async () => [{ name: "llama3.2:1b" }, { name: "qwen2.5:0.5b" }, { name: "qwen3.5:9b" }] }) };
        expect(await warm.keepSmallLoaded(AiModel)).toEqual(["llama3.2:1b", "qwen2.5:0.5b"]);
        expect(loads).toEqual([["llama3.2:1b", "-1"], ["qwen2.5:0.5b", "-1"]]);
        await warm.keepSmallLoaded(AiModel);                                   // asked again within a minute: not again
        expect(loads.length).toBe(2);
    });

    test("while a small model answers, the balanced and quality models are loaded (those not loaded yet), once a minute at most", async () => {
        const allowed = [{ name: "llama3.2:1b", aliases: ["fast"] }, { name: "qwen2.5:3b-instruct", aliases: ["balanced"] }, { name: "qwen3.5:9b", aliases: ["quality"] }];
        expect(warm.prewarmBigger({ allowed, settings: { keepAlive: "3m", routing: {} } })).toEqual(["qwen2.5:3b-instruct", "qwen3.5:9b"]);
        await new Promise((r) => setTimeout(r, 10));
        expect(loads).toEqual([["qwen2.5:3b-instruct", "3m"]]);             // the 9B was already loaded
        warm.prewarmBigger({ allowed, settings: { keepAlive: "3m" } });
        await new Promise((r) => setTimeout(r, 10));
        expect(loads.length).toBe(1);
    });
});

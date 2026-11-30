const { describe, test } = require("node:test");
const expect = require("./expect");
const fs = require("fs");
const os = require("os");
const path = require("path");
const disk = require("../utils/jarvisDisk");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-disk-"));
const put = (p, n) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(n, 1)); };
/** A fake Ollama: the models it lists (name -> GB) and a record of what was removed. */
const fakeOllama = (models) => {
    const removed = [];
    return { removed, info: async () => ({ reachable: true, name: "stashr-jarvis", prev: models["stashr-jarvis-prev"] ? { size: models["stashr-jarvis-prev"] } : null, sizes: models, others: Object.keys(models).filter((n) => !["stashr-jarvis", "stashr-jarvis-prev"].includes(n)) }), remove: async (n) => { removed.push(n); return { ok: true }; } };
};
const MODELS = { "stashr-jarvis": 1.8, "stashr-jarvis-prev": 1.8, "stashr-qwen": 0.9, "qwen2.5:3b-instruct": 1.9, "qwen2.5:1.5b-instruct": 1.0, "qwen2.5:0.5b-instruct": 0.4 };

describe("jarvis free up disk", () => {
    test("the protected models are never offered and never removed", async () => {
        const trainDir = tmp(), home = tmp(), o = fakeOllama(MODELS);
        const s = await disk.scan({ trainDir, home, tmp: tmp(), ollama: await o.info() });
        const ids = s.items.map((i) => i.id);
        expect(ids.sort()).toEqual(["model:qwen2.5:0.5b-instruct", "model:qwen2.5:1.5b-instruct", "model:stashr-jarvis-prev"]);
        for (const n of ["stashr-jarvis", "stashr-qwen", "qwen2.5:3b-instruct", "stashr-jarvis:latest", "qwen2.5:3b-instruct:latest"]) {
            const r = await disk.clean("model:" + n, { trainDir, home, tmp: tmp(), ollama: o });
            expect(r.ok).toBe(false);
        }
        expect(o.removed).toEqual([]);
    });

    test("a model is removed through Ollama, only when Ollama lists it, and the freed size is reported", async () => {
        const o = fakeOllama(MODELS), t = tmp();
        const r = await disk.clean("model:qwen2.5:1.5b-instruct", { trainDir: t, home: tmp(), tmp: tmp(), ollama: o });
        expect(r).toEqual({ ok: true, freedBytes: 1e9, text: "Removed qwen2.5:1.5b-instruct." });
        expect(o.removed).toEqual(["qwen2.5:1.5b-instruct"]);
        expect((await disk.clean("model:not-listed", { trainDir: t, home: tmp(), tmp: tmp(), ollama: o })).ok).toBe(false);
        expect((await disk.clean("model:../../etc", { trainDir: t, home: tmp(), tmp: tmp(), ollama: o })).text).toContain("does not list");   // a name is only ever asked of Ollama, never a path
        expect((await disk.clean("model:bad name;rm", { trainDir: t, home: tmp(), tmp: tmp(), ollama: o })).text).toContain("not something");
        expect(o.removed).toHaveLength(1);
    });

    test("leftovers, caches and temp zips are found with their sizes and removed by id; nothing else is touched", async () => {
        const trainDir = tmp(), home = tmp(), t = tmp();
        put(path.join(trainDir, "merged", "model.safetensors"), 5000);
        put(path.join(trainDir, "model.gguf.f16"), 3000);
        put(path.join(trainDir, "rounds", "run1", "adapter_model.safetensors"), 9000);        // a Colab add-on: must survive
        put(path.join(trainDir, "adapter", "adapter_model.safetensors"), 800);                  // the live add-on: must survive
        put(path.join(home, ".cache", "pip", "x.whl"), 700);
        put(path.join(home, ".cache", "huggingface", "hub", "big.bin"), 20000);                // the base weights: must survive
        put(path.join(t, "jarvis-current-123.zip"), 400);
        put(path.join(t, "someone-elses.zip"), 400);
        const s = await disk.scan({ trainDir, home, tmp: t, ollama: { reachable: false } });
        expect(Object.fromEntries(s.items.map((i) => [i.id, i.bytes]))).toEqual({ "leftover-install": 8000, "pip-cache": 700, "tmp-zips": 400 });
        expect(s.where.find((w) => /Hugging Face/.test(w.label)).bytes).toBe(20000);
        expect((await disk.clean("leftover-install", { trainDir, home, tmp: t })).freedBytes).toBe(8000);
        expect((await disk.clean("pip-cache", { trainDir, home, tmp: t })).ok).toBe(true);
        expect((await disk.clean("tmp-zips", { trainDir, home, tmp: t })).ok).toBe(true);
        expect(fs.existsSync(path.join(trainDir, "merged"))).toBe(false);
        expect(fs.existsSync(path.join(trainDir, "model.gguf.f16"))).toBe(false);
        expect(fs.existsSync(path.join(trainDir, "rounds", "run1", "adapter_model.safetensors"))).toBe(true);
        expect(fs.existsSync(path.join(trainDir, "adapter", "adapter_model.safetensors"))).toBe(true);
        expect(fs.existsSync(path.join(home, ".cache", "huggingface", "hub", "big.bin"))).toBe(true);
        expect(fs.existsSync(path.join(t, "someone-elses.zip"))).toBe(true);
        expect((await disk.clean("leftover-install", { trainDir, home, tmp: t })).ok).toBe(false);       // nothing left to remove
    });

    test("an id that is not on the fixed list is refused, and nothing is removed while an install runs", async () => {
        const trainDir = tmp(), home = tmp(), t = tmp();
        put(path.join(trainDir, "merged", "x"), 100);
        for (const id of ["rounds", "adapter", "../../", "/", "", "home", "huggingface"]) expect((await disk.clean(id, { trainDir, home, tmp: t })).ok).toBe(false);
        const running = await disk.clean("leftover-install", { trainDir, home, tmp: t, running: true });
        expect(running.ok).toBe(false);
        expect(fs.existsSync(path.join(trainDir, "merged", "x"))).toBe(true);
        const o = fakeOllama(MODELS);
        expect((await disk.clean("model:qwen2.5:0.5b-instruct", { trainDir, home, tmp: t, running: true, ollama: o })).ok).toBe(false);
        expect(o.removed).toEqual([]);
        expect((await disk.scan({ trainDir, home, tmp: t, ollama: await o.info(), running: true })).items.every((i) => i.locked)).toBe(true);
    });

    test("symlinks are not followed when sizing, and Ollama's API is called with the model name", async () => {
        const dir = tmp(), outside = tmp();
        put(path.join(outside, "big"), 5000);
        fs.symlinkSync(outside, path.join(dir, "link"));
        expect(disk.sizeOf(dir)).toBe(0);
        const calls = [];
        const api = disk.ollamaApi({ base: "http://ollama:11434", fetchImpl: async (u, o = {}) => { calls.push([u, o.method || "GET", o.body]); return u.endsWith("/api/tags") ? { json: async () => ({ models: [{ name: "stashr-jarvis:latest", size: 1.8e9 }, { name: "qwen2.5:1.5b-instruct", size: 1.0e9 }] }) } : { ok: true }; } });
        const info = await api.info();
        expect(info).toMatchObject({ reachable: true, others: ["qwen2.5:1.5b-instruct"], sizes: { "qwen2.5:1.5b-instruct": 1 } });
        expect((await api.remove("qwen2.5:1.5b-instruct")).ok).toBe(true);
        expect(calls[1]).toEqual(["http://ollama:11434/api/delete", "DELETE", JSON.stringify({ model: "qwen2.5:1.5b-instruct", name: "qwen2.5:1.5b-instruct" })]);
        expect((await disk.ollamaApi({ base: "" }).info()).reachable).toBe(false);
    });
});

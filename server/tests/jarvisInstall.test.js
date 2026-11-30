const { describe, test } = require("node:test");
const expect = require("./expect");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const inst = require("../utils/jarvisInstall");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-install-"));
const live = { reachable: true, name: "stashr-jarvis", live: { size: 2.0, quant: "Q4_0", modifiedAt: "2026-11-30T06:00:00Z" }, prev: { size: 2.0 }, loaded: true, others: [] };

describe("jarvis model status: the install steps", () => {
    test("one list of steps is shared by the server and the installer", () => {
        expect(inst.STEPS.map((s) => s.id)).toEqual(["received", "space", "unpacked", "merge", "convert", "quantize", "template", "backup", "create", "keep", "warm"]);
        const py = fs.readFileSync(path.join(__dirname, "..", "ml", "jarvis", "install_adapter.py"), "utf8");
        for (const s of inst.STEPS.filter((x) => x.where === "installer")) expect(py.includes(`"${s.id}"`)).toBe(true);     // every installer step is really reported
    });

    test("a fresh upload starts with every step waiting; the upload's own steps are marked as they happen", () => {
        const dir = tmp();
        inst.init(dir, "colab-1");
        inst.mark(dir, "received", "done", "0.1 MB");
        inst.mark(dir, "space", "done", "20 GB free");
        inst.mark(dir, "unpacked", "running");
        const v = inst.stepsView(inst.read(dir));
        expect(v.map((s) => s.status)).toEqual(["done", "done", "running", ...Array(8).fill("pending")]);
        expect(v[0].detail).toBe("0.1 MB");
        expect(v[0].n).toBe(1);
    });

    test("the verdict says in words whether the new model is installed", () => {
        const dir = tmp();
        expect(inst.verdict(null, live, false).state).toBe("live");
        expect(inst.verdict(null, { reachable: true, name: "stashr-jarvis", live: null }, false).state).toBe("missing");
        expect(inst.verdict(null, { reachable: false, name: "x", why: "no" }, false).state).toBe("unknown");
        const doc = inst.init(dir, "colab-1");
        // running, with the installer alive
        inst.mark(dir, "merge", "running");
        const r = inst.verdict(inst.read(dir), live, true);
        expect(r.state).toBe("installing");
        expect(r.text).toContain("step 4 of 11");
        // the process died without finishing
        expect(inst.verdict(inst.read(dir), live, false).state).toBe("failed");
        // failed with a reason
        inst.mark(dir, "convert", "failed", "no space left");
        inst.finish(dir, false, "no space left");
        const f = inst.verdict(inst.read(dir), live, false);
        expect(f.state).toBe("failed");
        expect(f.text).toContain("no space left");
        expect(f.text).toContain("old model is still live");
        // finished fine and Ollama lists it
        const ok = { ...doc, finishedAt: "2026-11-30T06:30:00Z", ok: true, steps: inst.stepsView(doc).map((s) => ({ ...s, status: "done" })) };
        const done = inst.verdict(ok, live, false);
        expect(done.state).toBe("installed");
        expect(done.text).toContain("old one is kept as stashr-jarvis-prev");
        // finished but Ollama does not have it
        expect(inst.verdict(ok, { reachable: true, name: "stashr-jarvis", live: null }, false).state).toBe("failed");
    });

    test("the overview puts it together: running, disk warning, log tail", async () => {
        const dir = tmp();
        fs.writeFileSync(path.join(dir, "train.log"), Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"));
        inst.init(dir, "colab-2");
        const o = await inst.overview({ dir, installing: { name: "colab-2" }, deps: { ollama: async () => live, disk: () => ({ freeGB: 6.5, totalGB: 44, usedPct: 85, needGB: 12, enough: false }) } });
        expect(o.running).toBe(true);
        expect(o.verdict.state).toBe("installing");
        expect(o.warning).toBe("");                                   // an install that is already running is not told off about space
        expect(o.log).toHaveLength(8);
        const idle = await inst.overview({ dir: tmp(), deps: { ollama: async () => live, disk: () => ({ freeGB: 6.5, totalGB: 44, usedPct: 85, needGB: 12, enough: false }) } });
        expect(idle.warning).toContain("6.5 GB is free");
        expect(idle.verdict.state).toBe("live");
        expect(idle.steps).toHaveLength(11);
    });

    test("Ollama's answer becomes the live model, the kept previous one and what is in memory", async () => {
        const fetchImpl = async (url) => ({ json: async () => (url.endsWith("/api/tags")
            ? { models: [{ name: "stashr-jarvis:latest", size: 2.05e9, modified_at: "2026-11-30T06:00:00Z", details: { quantization_level: "Q4_0", parameter_size: "3.1B" } }, { name: "stashr-jarvis-prev:latest", size: 2e9 }, { name: "qwen2.5:3b-instruct", size: 1.9e9 }] }
            : { models: [{ name: "stashr-jarvis:latest" }] }) });
        const o = await inst.ollamaInfo({ fetchImpl, base: "http://ollama:11434", name: "stashr-jarvis" });
        expect(o).toMatchObject({ reachable: true, loaded: true, live: { size: 2.1, quant: "Q4_0", params: "3.1B" }, prev: { size: 2 }, others: ["qwen2.5:3b-instruct"] });
        expect((await inst.ollamaInfo({ fetchImpl: async () => { throw new Error("down"); }, base: "http://x" })).reachable).toBe(false);
        expect((await inst.ollamaInfo({ base: "" })).why).toContain("OLLAMA_URL");
    });

    test("the installer's own progress writer (python) keeps the file in step, and marks a running step failed when it dies", { skip: spawnSync("python3", ["--version"]).status !== 0 }, () => {
        const dir = tmp();
        inst.init(dir, "colab-3");
        inst.mark(dir, "received", "done");
        const script = `import sys\nsys.path.insert(0, ${JSON.stringify(path.join(__dirname, "..", "ml", "jarvis"))})\nfrom install_progress import Progress\np = Progress.open(${JSON.stringify(inst.file(dir))}, "x")\np.start("merge")\np.done("merge", "6 GB")\np.skip("quantize", "no tool")\np.start("convert")\np.fail_running("disk full")\np.finish(False, "disk full")`;
        expect(spawnSync("python3", ["-c", script]).status).toBe(0);
        const doc = inst.read(dir);
        const by = Object.fromEntries(doc.steps.map((s) => [s.id, s.status]));
        expect(by).toMatchObject({ received: "done", merge: "done", convert: "failed", quantize: "skipped", warm: "pending" });
        expect(doc.ok).toBe(false);
        expect(inst.verdict(doc, live, false).text).toContain("disk full");
    });
});

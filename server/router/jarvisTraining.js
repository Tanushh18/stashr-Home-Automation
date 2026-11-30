/**
 * Jarvis → Monthly training (utils/jarvisTraining.js): the status and due date, the Colab notebook, the dataset, and the
 * upload of the finished add-on, which the server installs as the live in-house model.
 *
 *   GET  /home/jarvis/training                 status: due date, lessons since the last round, rounds, nightly, log
 *   GET  /home/jarvis/training/notebook        the Colab notebook (.ipynb)
 *   GET  /home/jarvis/training/current         the live add-on (zip): each round continues from it, never a new model
 *   GET  /home/jarvis/training/dataset?part=   train (default; gzip of every lesson) or test (held-back questions)
 *   PUT  /home/jarvis/training/adapter         the jarvis-*.zip from Colab (raw body, up to 200 MB) -> installed in the background
 *   GET  /home/jarvis/training/install         Model status: is the new model installed, every install step live, the disk, Ollama
 *   GET  /home/jarvis/training/disk            what can be freed from the website, and where the space is (utils/jarvisDisk.js)
 *   POST /home/jarvis/training/disk/clean      { id } removes ONE item from that fixed list (never while an install runs)
 */
const express = require("express");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const training = require("../utils/jarvisTraining");
const install = require("../utils/jarvisInstall");
const diskTool = require("../utils/jarvisDisk");

const router = express.Router();
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 10, message: "Too many uploads. Wait a minute." });
const PY = () => process.env.JARVIS_PYTHON || path.join(os.homedir(), "stashr-qwen", ".venv", "bin", "python");
let installing = null;          // { name, at } while an install runs

router.get("/home/jarvis/training", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        return res.json({ ...(await training.status(req.rootUser._id)), installing });
    } catch (e) { return res.status(500).json({ error: "Could not read the training status." }); }
});

// Jarvis → Model status: the live model, the install steps (written by the installer as it goes), the disk, the last rounds.
router.get("/home/jarvis/training/install", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const owner = req.rootUser._id;
        const [settings, st] = await Promise.all([require("../utils/homeAutomation").settingsOf(owner), training.status(owner)]);
        return res.json(await install.overview({ dir: training.DIR(), installing, brain: require("../utils/jarvisBrain").status(settings), rounds: st.rounds }));
    } catch (e) { return res.status(500).json({ error: "Could not read the model status." }); }
});

router.get("/home/jarvis/training/disk", authenticate, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        const api = diskTool.ollamaApi();
        const running = Boolean(installing) || (() => { const d = install.read(training.DIR()); return Boolean(d && !d.finishedAt && install.alive(d.pid)); })();
        const out = await diskTool.scan({ trainDir: training.DIR(), ollama: await api.info(), running });
        return res.json({ ...out, running, disk: install.disk(training.DIR()) });
    } catch (e) { return res.status(500).json({ error: "Could not scan the disk." }); }
});

router.post("/home/jarvis/training/disk/clean", authenticate, writeLimiter, async (req, res) => {
    try {
        const running = Boolean(installing) || (() => { const d = install.read(training.DIR()); return Boolean(d && !d.finishedAt && install.alive(d.pid)); })();
        const out = await diskTool.clean(String((req.body && req.body.id) || ""), { trainDir: training.DIR(), running, ollama: diskTool.ollamaApi() });
        if (out.ok) require("../utils/jarvisDevices").logAction(req.rootUser._id, { action: "free_disk", area: "Jarvis", detail: String(req.body.id).slice(0, 80), source: "website", confirmed: true, ok: true, result: `${out.text} (${diskTool.gb(out.freedBytes || 0)} GB)` }).catch(() => {});
        return res.status(out.ok ? 200 : 409).json({ ...out, disk: install.disk(training.DIR()) });
    } catch (e) { return res.status(500).json({ error: "Could not free that." }); }
});

router.get("/home/jarvis/training/notebook", authenticate, (req, res) => {
    res.download(path.join(__dirname, "..", "ml", "jarvis", "colab_monthly.ipynb"), "stashr_jarvis_monthly.ipynb");
});

// The live add-on (the model every round continues from: training never starts a new one).
router.get("/home/jarvis/training/current", authenticate, async (req, res) => {
    const live = path.join(training.DIR(), "adapter");
    if (!fs.existsSync(path.join(live, "adapter_model.safetensors"))) return res.status(404).json({ error: "No in-house model is installed yet." });
    const zip = path.join(os.tmpdir(), `jarvis-current-${Date.now()}.zip`);
    const code = `import zipfile,sys,os\nz=zipfile.ZipFile(sys.argv[2],"w",zipfile.ZIP_DEFLATED)\nfor f in ("adapter_model.safetensors","adapter_config.json"):\n  z.write(os.path.join(sys.argv[1],f),f)\nz.close()`;
    try {
        await new Promise((ok, bad) => spawn(PY(), ["-c", code, live, zip]).on("exit", (c) => (c === 0 ? ok() : bad(new Error("zip failed")))));
        res.download(zip, "jarvis-current.zip", () => fs.unlink(zip, () => {}));
    } catch (e) { return res.status(500).json({ error: "Could not pack the model." }); }
});

router.get("/home/jarvis/training/dataset", authenticate, (req, res) => {
    const big = path.join(training.DIR(), "big");
    const test = req.query.part === "test";
    const files = test ? [path.join(big, "test-cases.jsonl")]
        : [path.join(big, "train.jsonl"), path.join(big, "more.jsonl"), path.join(training.DIR(), "data", "train.jsonl")];   // + the newest conversations
    const have = files.filter((f) => fs.existsSync(f));
    if (!have.length) return res.status(404).json({ error: "The dataset is not built on this server yet." });
    res.set("Content-Type", "application/gzip");
    res.set("Content-Disposition", `attachment; filename="${test ? "jarvis-test.jsonl.gz" : "jarvis-train.jsonl.gz"}"`);
    const gz = zlib.createGzip({ level: 9 });
    gz.pipe(res);
    // Every example in the in-house model's fixed prompt form (ml/jarvis/toLocalForm.js), the form it is asked in.
    const { convert } = require("../ml/jarvis/toLocalForm");
    const readline = require("readline");
    (async () => {
        for (const f of have) {
            for await (const line of readline.createInterface({ input: fs.createReadStream(f) })) {
                if (!line.trim()) continue;
                let ex; try { ex = JSON.parse(line); } catch { continue; }
                if (!gz.write(JSON.stringify(convert(ex)) + "\n")) await new Promise((r) => gz.once("drain", r));
            }
        }
        gz.end();
    })().catch(() => gz.destroy());
});

/*
 * Colab -> server directly (no browser download): a one-time key written on the server by the owner's admin
 * (~/stashr-jarvis/upload-key: "<key> <unix-ms expiry>"). The key can only SAVE an add-on under rounds/ (never install, never
 * read anything); it works once and is deleted at first use.  curl -T jarvis-run2.zip "https://<api>/home/jarvis/training/drop?key=…&name=run2"
 */
router.put("/home/jarvis/training/drop", express.raw({ type: "*/*", limit: "200mb" }), async (req, res) => {
    const file = path.join(training.DIR(), "upload-key");
    let ok = false;
    try {
        const [key, exp] = fs.readFileSync(file, "utf8").trim().split(/\s+/);
        const crypto = require("crypto");
        const got = Buffer.from(String(req.query.key || "")), want = Buffer.from(key || "");
        ok = key && got.length === want.length && crypto.timingSafeEqual(got, want) && Date.now() < Number(exp);
    } catch { ok = false; }
    if (!ok) return res.status(403).json({ error: "No valid upload key." });
    fs.unlinkSync(file);                                                    // one use only
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < 1000 || buf.readUInt32LE(0) !== 0x04034b50) return res.status(400).json({ error: "Not a zip." });
    const name = String(req.query.name || "drop").replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "drop";
    const dir = path.join(training.DIR(), "rounds", name + "-" + Date.now());
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, "upload.zip");
    fs.writeFileSync(zip, buf);
    const unpack = `import zipfile,sys,os\nz=zipfile.ZipFile(sys.argv[1])\nfor n in z.namelist():\n  b=os.path.basename(n)\n  if b in ("adapter_model.safetensors","adapter_config.json","colab-score.json"):\n    open(os.path.join(sys.argv[2],b),"wb").write(z.read(n))`;
    await new Promise((resolve) => spawn(PY(), ["-c", unpack, zip, dir]).on("exit", resolve));
    fs.unlinkSync(zip);
    return res.json({ ok: true, saved: path.basename(dir), files: fs.readdirSync(dir) });
});

router.put("/home/jarvis/training/adapter", authenticate, writeLimiter, express.raw({ type: "*/*", limit: "200mb" }), async (req, res) => {
    try {
        if (installing) return res.status(409).json({ error: `An install is running (${installing.name}). Wait for it to finish.` });
        const buf = req.body;
        if (!Buffer.isBuffer(buf) || buf.length < 1000 || buf.readUInt32LE(0) !== 0x04034b50) return res.status(400).json({ error: "Upload the jarvis-….zip that Colab made." });
        // The install needs about 12 GB at its peak (the merged copy and the 16-bit GGUF side by side). Refused up front, with the
        // reason, instead of failing halfway with a full disk.
        const space = install.disk(training.DIR());
        if (space && !space.enough) return res.status(507).json({ error: `Not enough disk space: ${space.freeGB} GB free, the install needs about ${space.needGB} GB at its peak. Free some space (for example old models: ollama rm …) and upload again.` });
        const name = "colab-" + new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
        const dir = path.join(training.DIR(), "rounds", name);
        fs.mkdirSync(dir, { recursive: true });
        install.init(training.DIR(), name);
        install.mark(training.DIR(), "received", "done", `${Math.round(buf.length / 1e5) / 10} MB`);
        install.mark(training.DIR(), "space", "done", space ? `${space.freeGB} GB free` : "");
        const zip = path.join(dir, "upload.zip");
        fs.writeFileSync(zip, buf);
        // Unpack with Python's zipfile (no unzip tool on the server); only the add-on's own files are taken.
        const unpack = `import zipfile,sys,os\nz=zipfile.ZipFile(sys.argv[1])\nfor n in z.namelist():\n  b=os.path.basename(n)\n  if b in ("adapter_model.safetensors","adapter_config.json","colab-score.json"):\n    open(os.path.join(sys.argv[2],b),"wb").write(z.read(n))`;
        await new Promise((ok, bad) => spawn(PY(), ["-c", unpack, zip, dir]).on("exit", (c) => (c === 0 ? ok() : bad(new Error("unzip failed")))));
        fs.unlinkSync(zip);
        if (!fs.existsSync(path.join(dir, "adapter_model.safetensors")) || !fs.existsSync(path.join(dir, "adapter_config.json"))) {
            install.mark(training.DIR(), "unpacked", "failed", "that zip has no Jarvis add-on in it");
            install.finish(training.DIR(), false, "no add-on in the zip");
            return res.status(400).json({ error: "That zip has no Jarvis add-on in it." });
        }
        install.mark(training.DIR(), "unpacked", "done", "adapter_model.safetensors + adapter_config.json");
        const score = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, "colab-score.json"), "utf8")); } catch { return {}; } })();
        installing = { name, at: new Date().toISOString() };
        const job = spawn("nice", ["-n", "10", PY(), path.join(__dirname, "..", "ml", "jarvis", "install_adapter.py"), dir, "--work", training.DIR()], { detached: true, stdio: "ignore" });
        install.setPid(training.DIR(), job.pid);
        job.on("error", () => { install.mark(training.DIR(), "merge", "failed", "the installer could not start (is the Python environment installed?)"); install.finish(training.DIR(), false, "could not start"); installing = null; });
        job.on("exit", (code) => {
            if (code === 0) training.recordRound({ name, agree: score.agree ?? null, of: score.of ?? null, lessons: score.lessons ?? null });
            else install.finish(training.DIR(), false, `the installer exited with code ${code}`);       // a no-op when it already wrote its own end
            installing = null;
        });
        job.unref();
        return res.status(202).json({ ok: true, name, installing: true, score });
    } catch (e) {
        installing = null;
        install.finish(training.DIR(), false, e.message || "the upload failed");
        return res.status(500).json({ error: e.message || "Could not take the upload." });
    }
});

module.exports = router;

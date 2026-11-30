/**
 * Jarvis → Model status: is the new in-house model installed, and where is an install right now?
 *
 * The upload route creates <train dir>/install.json with every step pending and marks the first ones done; the installer
 * (ml/jarvis/install_adapter.py through ml/jarvis/install_progress.py) updates the rest. The steps are listed once, in
 * ml/jarvis/install_steps.json. This module reads that file, asks Ollama what is really installed, checks the disk and gives
 * one verdict in words. Pure helpers (verdict, stepsView) are tested in tests/jarvisInstall.test.js.
 */
const fs = require("fs");
const path = require("path");

const STEPS = require("../ml/jarvis/install_steps.json");
/** Disk an install needs at its peak: the merged 16-bit copy and the 16-bit GGUF exist at the same time (about 6.2 GB each). */
const NEED_GB = Number(process.env.JARVIS_MIN_FREE_GB) || 12;

const file = (dir) => path.join(dir, "install.json");
function read(dir) { try { return JSON.parse(fs.readFileSync(file(dir), "utf8")); } catch { return null; } }
function write(dir, doc) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file(dir) + `.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...doc, updatedAt: new Date().toISOString() }));
    fs.renameSync(tmp, file(dir));
}

/** A fresh progress file for an upload: every step pending. */
function init(dir, name, now = Date.now()) {
    const doc = { name, startedAt: new Date(now).toISOString(), pid: process.pid, steps: STEPS.map((s) => ({ id: s.id, label: s.label, status: "pending" })) };
    write(dir, doc);
    return doc;
}

/** Marks one step (the upload route's own steps). */
function mark(dir, id, status, detail = "", now = Date.now()) {
    const doc = read(dir) || init(dir, "", now);
    const s = doc.steps.find((x) => x.id === id);
    if (!s) return doc;
    const at = new Date(now).toISOString();
    Object.assign(s, { status, detail, ...(status === "running" ? { startedAt: at } : { endedAt: at, startedAt: s.startedAt || at }) });
    write(dir, doc);
    return doc;
}

/** The installer process belongs to the file now: its pid, so "still running?" can be answered. */
function setPid(dir, pid) { const doc = read(dir); if (doc) write(dir, { ...doc, pid }); }

/** Ends the whole thing without the installer (it never started, or the upload was refused). */
function finish(dir, ok, result = "", now = Date.now()) {
    const doc = read(dir);
    if (!doc || doc.finishedAt) return;
    write(dir, { ...doc, finishedAt: new Date(now).toISOString(), ok, result });
}

function alive(pid) { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } }

/** Free and total disk space of the folder, in GB, or null. */
function disk(dir) {
    try {
        let p = dir;
        while (p && !fs.existsSync(p)) p = path.dirname(p);
        const s = fs.statfsSync(p);
        const total = (s.blocks * s.bsize) / 1e9, free = (s.bavail * s.bsize) / 1e9;
        return { freeGB: Math.round(free * 10) / 10, totalGB: Math.round(total * 10) / 10, usedPct: Math.round(((total - free) / total) * 100), needGB: NEED_GB, enough: free >= NEED_GB };
    } catch { return null; }
}

/** What Ollama has: the live model, the kept previous one and what is loaded in memory. `fetchImpl` for the tests. */
async function ollamaInfo({ fetchImpl = fetch, base = process.env.OLLAMA_URL, name = process.env.JARVIS_MODEL || "stashr-jarvis" } = {}) {
    const url = String(base || "").replace(/\/+$/, "");
    if (!url) return { reachable: false, name, why: "OLLAMA_URL is not set on this server" };
    try {
        const [tags, ps] = await Promise.all([
            fetchImpl(url + "/api/tags", { signal: AbortSignal.timeout(4000) }).then((r) => r.json()),
            fetchImpl(url + "/api/ps", { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).catch(() => ({ models: [] }))
        ]);
        const find = (n) => (tags.models || []).find((m) => m.name === n || m.name === n + ":latest");
        const view = (m) => (m ? { size: Math.round((m.size || 0) / 1e8) / 10, modifiedAt: m.modified_at || null, quant: (m.details || {}).quantization_level || "", params: (m.details || {}).parameter_size || "" } : null);
        const loaded = (ps.models || []).some((m) => m.name === name || m.name === name + ":latest");
        return { reachable: true, name, live: view(find(name)), prev: view(find(name + "-prev")), loaded, others: (tags.models || []).map((m) => m.name).filter((n) => ![name, name + ":latest", name + "-prev", name + "-prev:latest"].includes(n)).slice(0, 12) };
    } catch { return { reachable: false, name, why: "Ollama is not answering" }; }
}

/** The steps for the page: label, status, how long it took, and which one is current. Pure. */
function stepsView(doc, now = Date.now()) {
    const list = (doc && doc.steps) || STEPS.map((s) => ({ id: s.id, label: s.label, status: "pending" }));
    const sec = (s) => (s.startedAt && (s.endedAt || s.status === "running") ? Math.max(0, Math.round(((s.endedAt ? Date.parse(s.endedAt) : now) - Date.parse(s.startedAt)) / 1000)) : null);
    return list.map((s, i) => ({ n: i + 1, id: s.id, label: (STEPS.find((x) => x.id === s.id) || s).label, status: s.status, detail: s.detail || "", seconds: sec(s) }));
}

/**
 * One verdict in words. `doc` the progress file, `model` ollamaInfo(), `running` whether the installer process is alive (or the
 * server just started it). -> { state: installing | installed | failed | live | missing | unknown, text, step? } Pure.
 */
function verdict(doc, model, running, now = Date.now()) {
    const name = (model && model.name) || "stashr-jarvis";
    const steps = stepsView(doc, now);
    const total = steps.length;
    const done = steps.filter((s) => s.status === "done" || s.status === "skipped").length;
    const failed = steps.find((s) => s.status === "failed");
    const current = steps.find((s) => s.status === "running") || steps.find((s) => s.status === "pending");
    const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
    if (model && !model.reachable) return { state: "unknown", text: `Ollama is not answering (${model.why || "unreachable"}), so I can't say which model is live.`, done, total };
    if (doc && !doc.finishedAt) {
        if (running) return { state: "installing", text: `Installing: step ${current ? current.n : done + 1} of ${total}, “${current ? current.label : "starting"}”. It takes about 10 minutes. The old model keeps answering until the last step.`, done, total, step: current && current.id };
        return { state: "failed", text: `The install stopped before it finished${failed ? ` at “${failed.label}”` : current ? ` at “${current.label}”` : ""}. The old model is still live.`, done, total, step: (failed || current || {}).id };
    }
    if (doc && doc.finishedAt && !doc.ok) return { state: "failed", text: `The install failed${failed ? ` at “${failed.label}”${failed.detail ? `: ${failed.detail}` : ""}` : ""}. The old model is still live.`, done, total, step: failed && failed.id };
    if (doc && doc.finishedAt && doc.ok) {
        if (model && model.live) return { state: "installed", text: `The new model is installed and live (${name}${model.live.size ? `, ${model.live.size} GB` : ""}${model.live.quant ? `, ${model.live.quant}` : ""}), finished ${when(doc.finishedAt)}.${model.prev ? ` The old one is kept as ${name}-prev.` : ""}`, done, total };
        return { state: "failed", text: `The install says it finished, but Ollama does not list ${name}. Check ollama list on the server.`, done, total };
    }
    if (model && model.live) return { state: "live", text: `${name} is live in Ollama (${model.live.size} GB). No upload has been installed through this page yet.`, done, total };
    return { state: "missing", text: `${name} is not installed in Ollama yet. Upload the Colab zip under “What Jarvis can do → Monthly training”.`, done, total };
}

/** Everything the page needs. `installing`: the route's in-memory flag. `deps` for the tests. */
async function overview({ dir, installing = null, brain = null, rounds = [], deps = {} } = {}) {
    const now = deps.now || Date.now();
    const doc = read(dir);
    const model = await (deps.ollama || ollamaInfo)();
    const running = Boolean(installing) || (doc && !doc.finishedAt && alive(doc.pid));
    const d = (deps.disk || disk)(dir);
    let log = [];
    try { log = fs.readFileSync(path.join(dir, "train.log"), "utf8").split("\n").filter(Boolean).slice(-8); } catch { /* none yet */ }
    const v = verdict(doc, model, running, now);
    return {
        at: new Date(now).toISOString(), verdict: v, running,
        install: doc ? { name: doc.name || "", startedAt: doc.startedAt || null, finishedAt: doc.finishedAt || null, ok: doc.finishedAt ? Boolean(doc.ok) : null } : null,
        steps: stepsView(doc, now), model, disk: d, brain, rounds: (rounds || []).slice(0, 3), log,
        warning: d && !d.enough && !running ? `Only ${d.freeGB} GB is free. A new install needs about ${d.needGB} GB at its peak, so it would be refused. Free some space first (old models: ollama rm …).` : ""
    };
}

module.exports = { STEPS, NEED_GB, file, read, init, mark, setPid, finish, alive, disk, ollamaInfo, stepsView, verdict, overview };

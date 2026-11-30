/**
 * Jarvis → Model status → "Free up disk": the owner frees space from the website, with no terminal.
 *
 * Only a fixed list can ever be removed, each one by its own button: leftovers of a failed install, package caches, Jarvis's
 * temporary zips, and Ollama models that are NOT on the protected list. Nothing else: never the live model, the base model the
 * installer reads its chat template from, the LinkedIn model, an add-on under rounds/, or the Hugging Face weights (those are
 * only shown, with their sizes, so the owner can see where the space is). Nothing is removed while an install runs.
 * What needs root (apt, system logs) cannot be done here and is left alone.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

/** Models that must stay: the live Jarvis model, the base the installer copies its template from, the LinkedIn/assistant model. */
const PROTECTED = ["stashr-jarvis", "qwen2.5:3b-instruct", "stashr-qwen"];
const bare = (n) => String(n || "").replace(/:latest$/, "");
const isProtected = (n, live = "stashr-jarvis") => [...PROTECTED, live].map(bare).includes(bare(n));

const NOTES = {
    "stashr-jarvis-prev": "The undo copy of the model before the last install. Keep it for a few days after an install; remove it once the new model has proved itself.",
    "qwen2.5:0.5b-instruct": "Only the starting point of the first LinkedIn model (setup-vm.sh). Stashr's code does not use it now.",
    "qwen2.5:1.5b-instruct": "Not used by Stashr's code."
};

/** Size in bytes of a file or folder (symlinks are not followed). Never throws. */
function sizeOf(p, depth = 0) {
    try {
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink()) return 0;
        if (!st.isDirectory()) return st.size;
        if (depth > 12) return 0;
        let n = 0;
        for (const f of fs.readdirSync(p)) n += sizeOf(path.join(p, f), depth + 1);
        return n;
    } catch { return 0; }
}
const gb = (b) => Math.round((b / 1e9) * 100) / 100;

/** The fixed removable file items. Each: { id, label, note, paths }. `trainDir`, `home`, `tmp` so the tests can use temp folders. */
function fileItems({ trainDir, home, tmp }) {
    let zips = [];
    try { zips = fs.readdirSync(tmp).filter((f) => /^jarvis-current-\d+\.zip$/.test(f)).map((f) => path.join(tmp, f)); } catch { /* none */ }
    return [
        { id: "leftover-install", label: "Leftovers of a failed install", note: "The merged copy and the 16-bit model file an install makes on the way. They are rebuilt by the next install; each can be about 6 GB.", paths: ["merged", "model.gguf", "model.gguf.f16"].map((f) => path.join(trainDir, f)) },
        { id: "pip-cache", label: "Python package cache", note: "Downloaded packages kept by pip. Downloaded again when needed.", paths: [path.join(home, ".cache", "pip")] },
        { id: "npm-cache", label: "npm package cache", note: "Downloaded packages kept by npm. Downloaded again when needed.", paths: [path.join(home, ".npm", "_cacache")] },
        { id: "tmp-zips", label: "Temporary Jarvis zips", note: "Left over when a download of the current model was cut off.", paths: zips }
    ];
}

/** Only folders and files that sit under one of these roots may ever be removed. */
function inside(p, roots) { const r = path.resolve(p); return roots.some((root) => r.startsWith(path.resolve(root) + path.sep)); }

/** What can be freed and where the space is. -> { items, where, protectedModels } */
async function scan({ trainDir, home = os.homedir(), tmp = os.tmpdir(), ollama, running = false } = {}) {
    const items = [];
    for (const it of fileItems({ trainDir, home, tmp })) {
        const have = it.paths.filter((p) => fs.existsSync(p));
        const bytes = have.reduce((n, p) => n + sizeOf(p), 0);
        if (have.length && bytes > 0) items.push({ id: it.id, kind: "files", label: it.label, note: it.note, bytes, risk: "safe", locked: running && it.id === "leftover-install" });
    }
    const m = ollama || {};
    if (m.reachable) {
        const live = m.name || "stashr-jarvis";
        const prev = m.prev && { name: live + "-prev", size: m.prev.size };
        const others = (m.others || []).map((n) => ({ name: n, size: (m.sizes || {})[n] }));
        for (const o of [...(prev ? [prev] : []), ...others]) {
            if (isProtected(o.name, live)) continue;
            items.push({ id: "model:" + o.name, kind: "model", label: `Ollama model ${o.name}`, note: NOTES[o.name] || "Not used by Stashr's code that I know of. Check that you do not use it yourself before removing it.", bytes: Math.round((o.size || 0) * 1e9), risk: "check", locked: running });
        }
    }
    const where = [
        ["Hugging Face weights (the base models training and installs merge into)", path.join(home, ".cache", "huggingface"), "Kept: removing them makes the next install download about 6 GB again."],
        ["Jarvis add-ons (every Colab round)", path.join(trainDir, "rounds"), "Kept for ever on purpose: move them to a bigger disk instead of deleting them."],
        ["Jarvis working folder (everything above included)", trainDir, ""],
        ["llama.cpp (the converter the installer needs)", path.join(home, "llamacpp-src"), "Kept: the installer needs it."]
    ].map(([label, p, note]) => ({ label, path: p, bytes: sizeOf(p), note })).filter((w) => w.bytes > 0);
    return { items: items.sort((a, b) => b.bytes - a.bytes), where, protectedModels: PROTECTED };
}

/**
 * Removes ONE item by its id. -> { ok, freedBytes, text }. `ollama`: { info(), remove(name) }. Refuses while an install runs, an unknown id,
 * a protected model, and a model Ollama does not list.
 */
async function clean(id, { trainDir, home = os.homedir(), tmp = os.tmpdir(), running = false, ollama } = {}) {
    if (running) return { ok: false, text: "An install is running. Wait until it has finished." };
    const key = String(id || "");
    if (/^model:[A-Za-z0-9._:/-]{1,100}$/.test(key)) {
        const name = key.slice(6);
        const info = ollama ? await ollama.info() : null;
        if (!info || !info.reachable) return { ok: false, text: "Ollama is not answering, so no model was removed." };
        const live = info.name || "stashr-jarvis";
        if (isProtected(name, live)) return { ok: false, text: `${name} is protected and is never removed from here.` };
        const known = [live + "-prev", ...(info.others || [])].map(bare);
        if (!known.includes(bare(name))) return { ok: false, text: `Ollama does not list ${name}.` };
        const size = Math.round((((info.sizes || {})[bare(name)]) || 0) * 1e9);
        const r = await ollama.remove(name);
        return r.ok ? { ok: true, freedBytes: size, text: `Removed ${name}.` } : { ok: false, text: r.text || `Ollama could not remove ${name}.` };
    }
    const item = fileItems({ trainDir, home, tmp }).find((x) => x.id === key);
    if (!item) return { ok: false, text: "That is not something this page can remove." };
    const roots = [trainDir, path.join(home, ".cache", "pip"), path.join(home, ".npm"), tmp];
    let freed = 0, removed = 0;
    for (const p of item.paths) {
        if (!fs.existsSync(p)) continue;
        const target = path.resolve(p);
        // Belt and braces: the path must be under a known root and not be a root itself, and symlinks are never followed into.
        if (!inside(target, roots) && !roots.some((r) => path.resolve(r) === target && item.id !== "tmp-zips")) continue;
        if (target === path.resolve(home) || target === path.resolve(trainDir) || target === path.resolve(tmp) || target === path.parse(target).root) continue;
        freed += sizeOf(target);
        fs.rmSync(target, { recursive: true, force: true });
        removed++;
    }
    return removed ? { ok: true, freedBytes: freed, text: `Removed ${item.label.toLowerCase()}.` } : { ok: false, text: "There was nothing to remove." };
}

/** Ollama through its HTTP API: the model list with sizes, and removing one. `fetchImpl` for the tests. */
function ollamaApi({ fetchImpl = fetch, base = process.env.OLLAMA_URL, name = process.env.JARVIS_MODEL || "stashr-jarvis" } = {}) {
    const url = String(base || "").replace(/\/+$/, "");
    return {
        async info() {
            if (!url) return { reachable: false, name };
            try {
                const tags = await (await fetchImpl(url + "/api/tags", { signal: AbortSignal.timeout(4000) })).json();
                const sizes = Object.fromEntries((tags.models || []).map((m) => [bare(m.name), Math.round((m.size || 0) / 1e7) / 100]));
                const prevName = name + "-prev";
                return { reachable: true, name, prev: sizes[prevName] !== undefined ? { size: sizes[prevName] } : null, sizes, others: Object.keys(sizes).filter((n) => n !== name && n !== prevName) };
            } catch { return { reachable: false, name }; }
        },
        async remove(model) {
            try {
                const r = await fetchImpl(url + "/api/delete", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, name: model }), signal: AbortSignal.timeout(15000) });
                return r.ok ? { ok: true } : { ok: false, text: `Ollama answered ${r.status}.` };
            } catch { return { ok: false, text: "Ollama is not answering." }; }
        }
    };
}

module.exports = { PROTECTED, isProtected, sizeOf, scan, clean, ollamaApi, fileItems, gb };

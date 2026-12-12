const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const crypto = require("crypto");

const id = () => crypto.randomBytes(8).toString("hex");

/** All names are made here; nothing a user typed or named becomes part of a path. */
function paths(dataDir) {
    const p = { root: dataDir, uploads: path.join(dataDir, "uploads"), renders: path.join(dataDir, "renders") };
    for (const d of Object.values(p)) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    return p;
}

async function freeMb(dir) {
    const s = await fsp.statfs(dir);
    return Math.floor((s.bavail * s.bsize) / 1048576);
}

const remove = (file) => (file ? fsp.rm(file, { force: true, recursive: true }).catch(() => {}) : Promise.resolve());

module.exports = { id, paths, freeMb, remove };

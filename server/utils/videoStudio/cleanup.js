const fs = require("fs");
const path = require("path");
const files = require("./files");
const { ACTIVE } = require("./queue");

const SESSION_TTL = 24 * 3600000;

/** Old sessions, failed or cancelled jobs' files, stray renders and old job records. Never touches an active job. */
async function cleanup({ store, config, dirs }, now = Date.now()) {
    const keep = new Set();
    for (const [uid, u] of Object.entries(store.state.users)) {
        if (u.session && now - u.session.touchedAt > SESSION_TTL) u.session = null;
        if (u.session) keep.add(`s-${uid}-${u.session.id}`);
    }
    const jobs = Object.values(store.state.jobs).sort((a, b) => b.createdAt - a.createdAt);
    jobs.forEach((j, i) => {
        const done = !ACTIVE.includes(j.status);
        const expired = done && (j.status === "COMPLETED" || now - (j.finishedAt || j.createdAt) > config.failedRetentionMs);
        if (!expired && j.dir) keep.add(path.basename(j.dir));
        if (done && i >= 200) delete store.state.jobs[j.id];
    });
    for (const name of await fs.promises.readdir(dirs.uploads)) {
        if (!keep.has(name)) await files.remove(path.join(dirs.uploads, name));
    }
    const running = new Set(jobs.filter((j) => ACTIVE.includes(j.status)).map((j) => `${j.id}.mp4`));
    for (const name of await fs.promises.readdir(dirs.renders)) if (!running.has(name)) await files.remove(path.join(dirs.renders, name));
    store.save();
}

module.exports = { cleanup };

/* Everything that must survive a restart, in one JSON file written atomically. One process owns it, so no database is needed. */
const fs = require("fs");
const path = require("path");
const logger = require("./logger");

function createStore(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = path.join(dataDir, "state.json");
    let state = { offset: 0, total: 0, failed: 0, users: {}, jobs: {} };
    try { state = { ...state, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch (e) {
        if (e.code !== "ENOENT") { logger.error("state file is damaged; keeping a copy and starting clean", e); fs.copyFileSync(file, `${file}.damaged-${Date.now()}`); }
    }
    const save = () => { fs.writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600 }); fs.renameSync(file + ".tmp", file); };
    const user = (id) => (state.users[id] = state.users[id] || { defaults: {}, library: {}, session: null, recent: [] });
    return { state, save, user };
}

module.exports = { createStore };

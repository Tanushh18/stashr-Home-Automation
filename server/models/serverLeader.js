const mongoose = require("mongoose");

// Which Stashr server is the leader. One document, shared by every server (they all use the same database), so a change made on the
// Server Manager page reaches all of them within seconds. Only an administrator changes it (router/serverManager.js).
const historySchema = new mongoose.Schema({
    at: { type: Date, default: Date.now },
    by: { type: String, default: "" },
    from: { type: String, default: "" },
    to: { type: String, default: "" },
    note: { type: String, default: "" }
}, { _id: false });

const serverLeaderSchema = new mongoose.Schema({
    _id: { type: String, default: "leader" },
    url: { type: String, default: "" },               // "" = no leader: every server serves requests as before
    failOpen: { type: Boolean, default: true },        // when the leader is down, the standby servers serve until it is back
    setAt: { type: Date, default: null },
    setBy: { type: String, default: "" },
    history: { type: [historySchema], default: [] }    // the last 25 changes
}, { versionKey: false, collection: "server_leader" });

module.exports = mongoose.models.ServerLeader || mongoose.model("ServerLeader", serverLeaderSchema);

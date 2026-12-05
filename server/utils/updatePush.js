/**
 * New Stashr Hub build -> the tablets update now, not at their next 6-hourly check.
 *
 * Every 5 minutes (from the home sweep): reads the newest Hub release (the same answer the update check gives), and every online
 * tablet that reports an older versionCode, and that the rollout page lets have it, is sent "check_update" once (again after an
 * hour if it is still behind). The tablet then downloads and installs it as it always does. Off with UPDATE_PUSH=off.
 */
const HomeDevice = require("../models/homeDevice");
const home = require("./home");
const rollout = require("./rollout");

const EVERY_MS = 5 * 60 * 1000;
const AGAIN_MS = 60 * 60 * 1000;
const pushedAt = new Map();          // device id -> when check_update was last sent
let lastRun = 0;

/** Which tablets to nudge. Pure: devices, the latest versionCode, the rollout policy, now. */
function behind(devices, latestCode, policy, now, sent = pushedAt) {
    return devices.filter((d) => {
        const s = d.status || {};
        if (d.kind !== "hub" || s.agent !== "stashr-hub" || !d.online || !home.isOnline(d, now)) return false;
        const have = Number(s.versionCode);
        if (!Number.isFinite(have) || have >= latestCode) return false;
        if (!rollout.allows(policy, latestCode, String(d._id))) return false;
        if ((d.commands || []).some((c) => c.type === "check_update" && (c.status === "pending" || c.status === "sent"))) return false;
        return now - (sent.get(String(d._id)) || 0) >= AGAIN_MS;
    });
}

async function tick(now = Date.now(), { latest } = {}) {
    if (process.env.UPDATE_PUSH === "off" || now - lastRun < EVERY_MS) return 0;
    lastRun = now;
    let release;
    try { release = latest || await require("../router/mobileUpdates")._latest.side("hub"); } catch { return 0; }
    const code = Number(release && release.versionCode);
    if (!Number.isSafeInteger(code) || code < 1) return 0;
    const policy = await rollout.policyOf("hub");
    const devices = await HomeDevice.find({ kind: "hub", online: true }).select("owner name kind online lastSeen status commands").lean();
    const automation = require("./homeAutomation");
    let n = 0;
    for (const d of behind(devices, code, policy, now)) {
        const entry = await automation.queue(d, "check_update", {}, { note: `Stashr Hub ${release.version} is out: the tablet was asked to update.` }).catch(() => null);
        if (entry) { pushedAt.set(String(d._id), now); n++; }
    }
    if (n) console.log(`[updates] asked ${n} tablet(s) to install Stashr Hub ${release.version}`);
    return n;
}

const _reset = () => { lastRun = 0; pushedAt.clear(); };
module.exports = { tick, behind, _reset };

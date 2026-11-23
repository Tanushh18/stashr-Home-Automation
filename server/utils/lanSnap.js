/* Keeps the history of which devices were up on the home Wi-Fi (models/lanSnapshot.js). Best effort: never throws, never delays the tablet's report. */
const crypto = require("node:crypto");
const LanSnapshot = require("../models/lanSnapshot");
const { hashId } = require("./roomModel");

const KEEP_MS = 120 * 24 * 3600 * 1000;
const MIN_GAP_MS = 2 * 60 * 1000, MAX_GAP_MS = 30 * 60 * 1000;
const GONE_MS = 15 * 60 * 1000;            // a device not seen for this long is not "up" (the same rule as utils/home.js)
const last = new Map();                    // hub id -> { at, sig }

/** Stores a snapshot when the set of devices that are up changed (at most every 2 minutes), or every 30 minutes anyway. `book` = the hub's lanBook. */
async function keep(owner, hub, book, now = Date.now()) {
    try {
        const entries = Object.entries(book || {});
        if (!entries.length) return false;
        const up = entries.filter(([, d]) => d && d.up && now - Number(d.lastSeen || 0) < GONE_MS).map(([k]) => hashId(owner, k)).sort();
        const sig = crypto.createHash("md5").update(up.join(",")).digest("hex");
        const key = String(hub), prev = last.get(key);
        if (prev) {
            const age = now - prev.at;
            if (age < MIN_GAP_MS) return false;
            if (prev.sig === sig && age < MAX_GAP_MS) return false;
        }
        last.set(key, { at: now, sig });
        if (last.size > 200) last.delete(last.keys().next().value);
        await LanSnapshot.create({ owner, hub, at: new Date(now), up, n: entries.length, expireAt: new Date(now + KEEP_MS) });
        return true;
    } catch (e) { return false; }
}

module.exports = { keep, KEEP_MS, _reset: () => last.clear() };

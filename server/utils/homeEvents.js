const HomeEvent = require("../models/homeEvent");

/**
 * Events that stay on the timeline only, because Telegram would drown in them or already says it another way:
 * a device joining or leaving the Wi-Fi (phones do it all day), the technical "crossed the circle" line (the place message follows),
 * and "came home / left home", which the presence watch announces once, for GPS and Wi-Fi alike.
 */
const TIMELINE_ONLY = new Set(["lan_joined", "lan_left", "home_arrived", "home_left", "place_state", "room_change", "learned_home"]);

/** Writes one line to the Home timeline, and lets the Telegram feed decide whether, when and how to say it. Never throws. */
async function record({ owner, device, deviceName, kind, text, notify = false, at, person }) {
    try {
        await HomeEvent.create({ owner, device, deviceName: deviceName || "", ...(person ? { person: String(person).slice(0, 60) } : {}), kind, text: String(text).slice(0, 300), ...(at ? { at } : {}) });
        // Telegram gets one short human line (or the next quiet note), never the full report: utils/homeFeed.js decides which, and when.
        await require("./homeFeed").deliver(owner, { kind, text: String(text).slice(0, 300), at: at ? new Date(at).getTime() : Date.now(), person, notify });
    } catch (e) {
        console.log("[home] could not record event:", e.message);
    }
}

module.exports = { record, TIMELINE_ONLY };

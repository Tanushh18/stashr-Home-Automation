/**
 * Phone commands that travel as a Firebase data push to Stashr Location (where-app FcmService): "call" (a notification whose tap
 * opens the dialer with the number; nothing is dialled by itself) and "open_url" (a notification whose tap opens an https link).
 * Used by Jarvis (call_from_phone, open_on_phone) and by POST /home/devices/:id/commands for a phone.
 */
const home = require("./home");

/** The push's data (every value a string, as Firebase wants), or null when the command is not a valid call / link. Pure. */
function pushData(command) {
    const c = command && home.cleanCommand("phone", command.type, command.args);
    if (!c || !home.PUSH_ONLY.has(c.type)) return null;
    if (c.type === "call") return { type: "call", number: c.args.number, name: c.args.name || "" };
    return { type: "open_url", url: c.args.url };
}

/** Sends it to the phone. -> true when Firebase took it. */
async function pushCommand(device, command) {
    const data = pushData(command);
    if (!data) return false;
    const fcm = require("./fcm");
    if (!fcm.enabled()) return false;
    const HomeDevice = require("../models/homeDevice");
    let token = device.fcmToken;
    if (!token) token = ((await HomeDevice.findById(device._id).select("+fcmToken").lean()) || {}).fcmToken;
    if (!token) return false;
    const r = await fcm.sendData(token, data, "120s").catch(() => ({ ok: false }));
    if (r.dead) await HomeDevice.updateOne({ _id: device._id }, { $set: { fcmToken: "", fcmSet: false } }).catch(() => {});
    return Boolean(r.ok);
}

module.exports = { pushData, pushCommand };

const HomeDevice = require("../models/homeDevice");
const { ONLINE_MS, isOnline, DURABLE, DURABLE_MAX_MS } = require("./home");
const { record } = require("./homeEvents");
const automation = require("./homeAutomation");
const phonePush = require("./phonePush");

const COMMAND_WAIT_MS = 10 * 60 * 1000;

/** Marks devices that stopped reporting as offline, and gives up on commands nobody answered. */
async function sweepOnce(now = Date.now()) {
    const quiet = await HomeDevice.find({ online: true, kind: { $ne: "phone" }, lastSeen: { $lt: new Date(now - ONLINE_MS) } });
    const stale = quiet.filter((d) => !isOnline(d, now));            // a tablet on its battery (above 20%) is given longer
    for (const d of stale) {
        const res = await HomeDevice.updateOne({ _id: d._id, online: true }, { $set: { online: false } });
        if (res.modifiedCount) {
            await record({ owner: d.owner, device: d._id, deviceName: d.name, kind: "offline", text: `⚠️ ${d.name} disconnected (no signal since ${new Date(d.lastSeen).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })})`, notify: true });
        }
    }
    const cut = new Date(now - COMMAND_WAIT_MS);
    const durable = [...DURABLE];
    // Ordinary commands nobody answered are given up on. Durable ones (removing a movie) wait for the device however long it is off.
    await HomeDevice.updateMany(
        // A tablet in tablet mode (standby) keeps its queue: everything runs when it is switched back on.
        { standby: { $ne: true }, commands: { $elemMatch: { status: { $in: ["pending", "sent"] }, createdAt: { $lt: cut }, type: { $nin: durable } } } },
        { $set: { "commands.$[c].status": "failed", "commands.$[c].result": "No answer from the device", "commands.$[c].doneAt": new Date(now) } },
        { arrayFilters: [{ "c.status": { $in: ["pending", "sent"] }, "c.createdAt": { $lt: cut }, "c.type": { $nin: durable } }] }
    );
    // A durable command the device took but never answered (it was switched off mid-way) goes back in the queue.
    await HomeDevice.updateMany(
        { commands: { $elemMatch: { status: "sent", type: { $in: durable }, sentAt: { $lt: cut } } } },
        { $set: { "commands.$[c].status": "pending" } },
        { arrayFilters: [{ "c.status": "sent", "c.type": { $in: durable }, "c.sentAt": { $lt: cut } }] }
    );
    const giveUp = new Date(now - DURABLE_MAX_MS);
    await HomeDevice.updateMany(
        { commands: { $elemMatch: { status: "pending", type: { $in: durable }, createdAt: { $lt: giveUp } } } },
        { $set: { "commands.$[c].status": "failed", "commands.$[c].result": "The TV never came online for 90 days", "commands.$[c].doneAt": new Date(now) } },
        { arrayFilters: [{ "c.status": "pending", "c.type": { $in: durable }, "c.createdAt": { $lt: giveUp } }] }
    );
}

function startHomeSweep() {
    const timer = setInterval(() => {
        sweepOnce().catch((e) => console.log("[home] sweep failed:", e.message));
        automation.tickAll().catch((e) => console.log("[home] automations failed:", e.message));
        require("./waSender").tickAll().catch((e) => console.log("[wa] sender failed:", e.message));
        require("./leadWhatsApp").tickBatches().catch((e) => console.log("[leads] batch tick failed:", e.message));
        require("./reminders").tickAll().catch((e) => console.log("[reminders] tick failed:", e.message));
        require("./updatePush").tick().catch((e) => console.log("[updates] push failed:", e.message));
        // LinkedIn, then Naukri: one after the other, so they never both start a job on the tablet in the same minute.
        require("./linkedin").tickAll().catch((e) => console.log("[linkedin] tick failed:", e.message))
            .then(() => require("./naukri").tickAll()).catch((e) => console.log("[naukri] tick failed:", e.message));
        require("./bills").dailyNote({ send: automation.sendTelegram }).catch((e) => console.log("[bills] note failed:", e.message));
        require("./vehicles").dailyNote({ send: automation.sendTelegram }).catch((e) => console.log("[vehicles] note failed:", e.message))
            .then(() => require("./vehiclesWhatsapp").groupTick()).catch((e) => console.log("[vehicles] whatsapp failed:", e.message));
        require("./billsWhatsapp").groupTick().catch((e) => console.log("[bills] whatsapp note failed:", e.message));
        require("../router/expensesGmail").autoTick().catch((e) => console.log("[gmail] auto check failed:", e.message));
        phonePush.nudgeStale().catch((e) => console.log("[home] phone push failed:", e.message));
        require("./placeLearn").tickAll().catch((e) => console.log("[places] tick failed:", e.message));
        require("./homeFeed").tickAll().catch((e) => console.log("[home] quiet note failed:", e.message));
        require("./dailyModelStore").tickAll().catch((e) => console.log("[daily] tick failed:", e.message));
        require("./jarvisTraining").tickAll().catch((e) => console.log("[jarvis] training note failed:", e.message));
        require("./jarvisLearn").tickAll().catch((e) => console.log("[jarvis] learn tick failed:", e.message));
        require("./jarvisProactive").tickAll().catch((e) => console.log("[jarvis] proactive failed:", e.message));
    }, 60 * 1000);
    if (typeof timer.unref === "function") timer.unref();
}

module.exports = { sweepOnce, startHomeSweep };

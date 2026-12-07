const TabletTask = require("../models/tabletTask");
const home = require("./home");

const stateOf = (status) => status === "pending" ? "queued" : status;
const asDate = (value, fallback = new Date()) => value ? new Date(value) : fallback;

/** Persist the command as soon as it is added to a device's queue. */
async function queued(device, entry, source = "automation", note = "Added to the tablet queue") {
    if (!device || !entry || !entry.id) return null;
    const at = asDate(entry.createdAt);
    return TabletTask.updateOne(
        { device: device._id, commandId: String(entry.id) },
        { $setOnInsert: {
            owner: device.owner, device: device._id, deviceName: device.name || "Tablet",
            commandId: String(entry.id), type: String(entry.type || "task"), args: entry.args || {},
            priority: home.priorityOfCommand(entry),
            source, status: "queued", result: "", createdAt: at,
            events: [{ status: "queued", note: String(note).slice(0, 240), at }]
        } },
        { upsert: true }
    );
}

/** Keep the complete delivery/execution lifecycle outside HomeDevice.commands' rolling last-50 buffer. */
async function transition(device, commandId, status, { result, note, at = new Date() } = {}) {
    if (!device || !commandId) return null;
    const next = stateOf(status);
    if (!["queued", "sent", "done", "failed"].includes(next)) return null;
    const row = await TabletTask.findOne({ device, commandId: String(commandId) }).lean();
    if (!row) return null;
    const changed = row.status !== next || (result !== undefined && String(result || "") !== String(row.result || ""));
    if (!changed) return row;
    const set = { status: next };
    if (result !== undefined) set.result = String(result || "").slice(0, 1200);
    if (next === "sent" && !row.sentAt) set.sentAt = at;
    if (next === "done" || next === "failed") set.doneAt = at;
    const eventNote = String(note || (result || (next === "sent" ? "Delivered to tablet" : next === "queued" ? "Returned to queue" : next === "done" ? "Completed by tablet" : "Tablet reported a failure"))).slice(0, 240);
    await TabletTask.updateOne(
        { _id: row._id },
        { $set: set, $push: { events: { $each: [{ status: next, note: eventNote, at }], $slice: -40 } } }
    );
    return TabletTask.findById(row._id).lean();
}

/** Import the currently retained device records once, so the new queue is useful immediately after deployment. */
const backfilledDevices = new Set();
async function backfillDevice(device) {
    if (!device || !Array.isArray(device.commands) || !device.commands.length) return;
    const deviceKey = String(device._id);
    if (backfilledDevices.has(deviceKey)) return;
    const ops = device.commands.filter((c) => c && c.id && c.type).map((c) => {
        const status = stateOf(c.status || "pending");
        const createdAt = asDate(c.createdAt);
        const events = [{ status: "queued", note: "Imported from the tablet's retained command history", at: createdAt }];
        if (c.sentAt) events.push({ status: "sent", note: "Previously delivered to the tablet", at: asDate(c.sentAt) });
        if (c.doneAt) events.push({ status, note: String(c.result || (status === "done" ? "Previously completed" : "Previously failed")).slice(0, 240), at: asDate(c.doneAt) });
        return {
            updateOne: {
                filter: { device: device._id, commandId: String(c.id) },
                update: { $setOnInsert: {
                    owner: device.owner, device: device._id, deviceName: device.name || "Tablet",
                    commandId: String(c.id), type: String(c.type), args: c.args || {},
                    priority: home.priorityOfCommand(c),
                    source: "legacy-import", status, result: String(c.result || "").slice(0, 1200),
                    createdAt, sentAt: c.sentAt || undefined, doneAt: c.doneAt || undefined, events
                } },
                upsert: true
            }
        };
    });
    if (ops.length) await TabletTask.bulkWrite(ops, { ordered: false });
    backfilledDevices.add(deviceKey);
}

module.exports = { queued, transition, backfillDevice, stateOf };

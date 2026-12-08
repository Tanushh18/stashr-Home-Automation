const Delivery = require("../models/ShineIdDelivery");
const WaSend = require("../models/waSend");
const automation = require("./homeAutomation");

const TERMINAL = new Set(["completed", "completed_with_errors", "failed"]);

function view(batch) {
    if (!batch) return null;
    const items = (batch.items || []).map((item) => ({
        id: item.key,
        fileName: item.fileName,
        contactName: item.contactName,
        phone: item.phone,
        status: item.status,
        result: item.result || "",
        queuedAt: item.queuedAt || null,
        doneAt: item.doneAt || null
    }));
    const total = items.length;
    const sent = items.filter((item) => item.status === "sent").length;
    const failed = items.filter((item) => item.status === "failed").length;
    const queued = items.filter((item) => item.status === "queued").length;
    const pending = items.filter((item) => item.status === "pending").length;
    return {
        id: String(batch._id), status: batch.status, total, sent, failed, queued, pending,
        completed: TERMINAL.has(batch.status), createdAt: batch.createdAt,
        startedAt: batch.startedAt || null, completedAt: batch.completedAt || null,
        items
    };
}

async function settle(batchId, now = Date.now()) {
    const batch = await Delivery.findById(batchId);
    if (!batch) return null;
    const pending = batch.items.some((item) => item.status === "pending" || item.status === "queued");
    if (!pending && !batch.currentSendId) {
        const sent = batch.items.filter((item) => item.status === "sent").length;
        const failed = batch.items.filter((item) => item.status === "failed").length;
        batch.status = failed ? (sent ? "completed_with_errors" : "failed") : "completed";
        batch.completedAt = new Date(now);
        batch.processing = false;
        await batch.save();
    }
    return batch;
}

/** Queue exactly one file/person pair. The next pair is not released until the tablet acknowledges this one. */
async function tickOwner(owner, now = Date.now()) {
    const batch = await Delivery.findOneAndUpdate(
        { owner, status: { $in: ["queued", "sending"] }, processing: { $ne: true }, currentSendId: "" },
        { $set: { processing: true, status: "sending", startedAt: new Date(now) } },
        { new: true, sort: { createdAt: 1 } }
    );
    if (!batch) return null;

    const index = batch.items.findIndex((item) => item.status === "pending");
    if (index < 0) {
        await settle(batch._id, now);
        return view(await Delivery.findById(batch._id).lean());
    }

    const release = async (status = "queued") => {
        await Delivery.updateOne({ _id: batch._id, processing: true }, { $set: { processing: false, status } });
    };

    try {
        const wa = require("./waSender");
        if (await WaSend.exists({ owner, status: "queued" })) {
            await release();
            return view(await Delivery.findById(batch._id).lean());
        }
        const tablet = await wa.tabletOf(owner, now);
        if (!tablet) {
            await release();
            return view(await Delivery.findById(batch._id).lean());
        }

        const item = batch.items[index];
        const settings = await wa.settingsOf(owner);
        const local = automation.localParts(now, settings.timezone);
        const send = await wa.dispatch({
            owner, tablet, sheet: null, recipient: null,
            phone: item.phone, name: item.contactName,
            text: "Requested document: " + item.fileName,
            kind: "document", day: local.date, now, account: "normal", archiveAfter: false,
            document: {
                driveFileId: item.driveFileId,
                fileName: item.fileName,
                mimeType: item.mimeType,
                size: item.size,
                deliveryBatchId: batch._id,
                deliveryItemId: item.key
            }
        });
        if (!send) {
            await Delivery.updateOne({ _id: batch._id }, {
                $set: { ["items." + index + ".status"]: "failed", ["items." + index + ".result"]: "The tablet queue is full", ["items." + index + ".doneAt"]: new Date(now), currentSendId: "", processing: false, status: "queued" }
            });
            return view(await Delivery.findById(batch._id).lean());
        }
        // dispatch persisted the batch/send relationship before exposing the tablet command.
        return view(await Delivery.findById(batch._id).lean());
    } catch (error) {
        // A provider/queue error must not leave an orphaned "queued" send blocking every later document.
        await WaSend.updateOne(
            { owner, deliveryBatchId: batch._id, deliveryItemId: batch.items[index]?.key, status: "queued", commandId: "" },
            { $set: { status: "failed", result: String(error.message || "Could not queue this document").slice(0, 180), doneAt: new Date(now) } }
        ).catch(() => {});
        await Delivery.updateOne({ _id: batch._id }, {
            $set: {
                ["items." + index + ".status"]: "failed",
                ["items." + index + ".result"]: String(error.message || "Could not queue this document").slice(0, 180),
                ["items." + index + ".doneAt"]: new Date(now),
                currentSendId: "",
                processing: false,
                status: "queued"
            }
        });
        return view(await Delivery.findById(batch._id).lean());
    }
}

async function onSendFinished(send, now = Date.now()) {
    if (!send || send.kind !== "document" || !send.deliveryBatchId || !send.deliveryItemId) return null;
    const batch = await Delivery.findOneAndUpdate(
        { _id: send.deliveryBatchId, currentSendId: String(send._id), "items.key": send.deliveryItemId },
        { $set: {
            "items.$.status": send.status === "sent" ? "sent" : "failed",
            "items.$.result": String(send.result || "").slice(0, 180),
            "items.$.doneAt": new Date(now),
            currentSendId: "",
            processing: false,
            status: "queued"
        } },
        { new: true }
    );
    if (!batch) return null;
    await settle(batch._id, now);
    const fresh = await Delivery.findById(batch._id).lean();
    if (fresh && !TERMINAL.has(fresh.status)) await tickOwner(fresh.owner, now).catch(() => {});
    return view(await Delivery.findById(batch._id).lean());
}

async function tickAll(now = Date.now()) {
    const owners = await Delivery.distinct("owner", { status: { $in: ["queued", "sending"] } });
    for (const owner of owners) {
        try { await tickOwner(owner, now); }
        catch (error) { console.warn("[shine-ids] delivery tick failed:", error.message); }
    }
}

async function get(owner, id) {
    const batch = await Delivery.findOne({ _id: id, owner }).lean();
    return batch ? view(batch) : null;
}

async function recent(owner, limit = 5) {
    const batches = await Delivery.find({ owner }).sort({ createdAt: -1 }).limit(Math.max(1, Math.min(10, Number(limit) || 5))).lean();
    return batches.map(view);
}

module.exports = { view, tickOwner, tickAll, onSendFinished, get, recent, TERMINAL };

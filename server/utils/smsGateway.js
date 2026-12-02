/**
 * The SMS service. Every SMS goes through Stashr; nothing else talks to the phones.
 *
 *   websites (ggnHome, Shine One...) ──POST /api/sms-relay/send──▶ Stashr ◀── GET /api/sms-gateway/next ── the SMS Service phones
 *
 * Two kinds of message reach a phone, both through this server:
 *  1. Website messages (OTPs...): queued here (SmsMessage). They are urgent and go out at once, whatever the hour.
 *  2. The We Three lead campaign: its queue, sending times and limits stay on the We Three server (the leads live there). Stashr
 *     asks We Three for the next lead on the phone's behalf and hands it to the phone, and passes the phone's report back, so the
 *     phones only ever connect to Stashr. Ids from We Three are prefixed "w3:".
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const SmsPhone = require("../models/smsPhone");
const SmsMessage = require("../models/smsMessage");
const Registry = require("../models/registry");
const { DEFAULTS } = require("./registryDefaults");

const MAX_ATTEMPTS = 3;
/** A message a phone claimed but never reported on (the phone died mid-send) goes back to the pool after this long. */
const RECLAIM_AFTER_MS = 30 * 1000;
const MIN_TTL_SEC = 30;
const MAX_TTL_SEC = 900;
const DEFAULT_TTL_SEC = 240;
/** A phone seen this recently counts as reachable (a sleeping phone wakes about once a minute, sometimes only every few minutes). */
const REACHABLE_MS = 15 * 60 * 1000;
const W3_PREFIX = "w3:";
const W3_GATE_MS = 15 * 1000;

const httpError = (status, message) => Object.assign(new Error(message), { status });

/* ───────── keys ───────── */
/** The key the phones carry: the one shared SMS_KEY (the same value is built into the app). Unset in production = refuse everyone. */
const phoneKey = () => process.env.SMS_KEY || process.env.SMS_DEVICE_KEY || (process.env.NODE_ENV === "production" ? "" : "test123");

/** One key per website, "ggnhome=key,shine=key". Unset in production = the relay refuses everyone. */
function relayKeys() {
    const raw = process.env.SMS_RELAY_KEYS ?? (process.env.NODE_ENV === "production" ? "" : "ggnhome=relay-ggnhome-test,shine=relay-shine-test");
    const out = {};
    for (const part of raw.split(",")) {
        const i = part.indexOf("=");
        if (i < 1) continue;
        const name = part.slice(0, i).trim().toLowerCase(), key = part.slice(i + 1).trim();
        if (/^[a-z0-9_-]{1,30}$/.test(name) && key) out[name] = key;
    }
    return out;
}

function verifyKey(given, expected) {
    if (!expected) return false;
    const a = Buffer.from(String(given ?? "")), b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const serviceForKey = (token) => Object.keys(relayKeys()).find((name) => verifyKey(token, relayKeys()[name])) || null;

/** A valid Indian mobile as +91XXXXXXXXXX, else null. */
function normalizePhone(raw) {
    let digits = String(raw ?? "").replace(/\D/g, "");
    if (digits.length === 14 && digits.startsWith("0091")) digits = digits.slice(4);
    if (digits.length === 13 && digits.startsWith("091")) digits = digits.slice(3);
    if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    if (!/^[6-9]\d{9}$/.test(digits) || /^(\d)\1{9}$/.test(digits)) return null;
    return `+91${digits}`;
}

/* ───────── phones ───────── */
async function touchPhone(h) {
    return SmsPhone.findOneAndUpdate(
        { deviceId: h.deviceId },
        { $set: { lastSeen: new Date(), ready: h.ready !== false, appVersion: String(h.appVersion || "").slice(0, 20) }, $setOnInsert: { name: String(h.name || "Android phone").slice(0, 60) } },
        { upsert: true, returnDocument: "after" }
    );
}

const roleFilter = (role) => (role === "both" ? {} : role === "ggnhome" ? { service: "ggnhome" } : { service: { $ne: "ggnhome" } });

/* ───────── website messages ───────── */
async function expireRelay(now = new Date()) {
    await SmsMessage.updateMany({ status: "pending", expiresAt: { $lt: now } }, { status: "expired", message: "", error: "Expired before a phone could send it" });
}

const claimable = (role, now) => ({
    ...roleFilter(role),
    expiresAt: { $gt: now },
    attempts: { $lt: MAX_ATTEMPTS },
    $or: [{ status: "pending" }, { status: "sending", claimedAt: { $lt: new Date(now.getTime() - RECLAIM_AFTER_MS) } }]
});

async function pendingFor(role, now = new Date()) {
    await expireRelay(now);
    return SmsMessage.countDocuments(claimable(role, now));
}

/** A website hands over one SMS. It goes out as soon as a phone is awake; it is dropped if no phone sends it within ttlSec. */
async function queueRelay(service, input = {}) {
    const phone = normalizePhone(input.phoneNumber);
    if (!phone) throw httpError(400, "phoneNumber must be a valid 10-digit Indian mobile number");
    const message = String(input.message ?? "").trim();
    if (!message) throw httpError(400, "message is required");
    if (message.length > 600) throw httpError(400, "message is too long (600 characters max)");
    if (input.mode !== undefined && input.mode !== "sms" && input.mode !== "display") throw httpError(400, 'mode must be "sms" or "display"');
    let ttl = DEFAULT_TTL_SEC;
    if (input.ttlSec !== undefined && input.ttlSec !== null && input.ttlSec !== "") {
        ttl = Number(input.ttlSec);
        if (!Number.isFinite(ttl) || ttl < MIN_TTL_SEC || ttl > MAX_TTL_SEC) throw httpError(400, `ttlSec must be between ${MIN_TTL_SEC} and ${MAX_TTL_SEC}`);
        ttl = Math.round(ttl);
    }
    const row = await SmsMessage.create({
        service, mode: input.mode === "display" ? "display" : "sms", phone, message, status: "pending",
        expiresAt: new Date(Date.now() + ttl * 1000), clientRef: String(input.ref ?? "").slice(0, 64)
    });
    return { id: String(row._id), status: "queued", expiresAt: row.expiresAt };
}

/** A website may ask about its own messages only. */
async function relayStatus(service, id) {
    if (!mongoose.isValidObjectId(id)) throw httpError(404, "Message not found");
    await expireRelay();
    const row = await SmsMessage.findOne({ _id: id, service }).lean();
    if (!row) throw httpError(404, "Message not found");
    return { id: String(row._id), status: row.status, delivery: row.delivery, error: row.error, sentAt: row.sentAt, createdAt: row.createdAt };
}

/** How many phones can send for this website right now, and how many of its messages wait. */
async function relayHealth(service, now = new Date()) {
    await expireRelay(now);
    const phones = await SmsPhone.find({ enabled: true, ready: true, lastSeen: { $gt: new Date(now.getTime() - REACHABLE_MS) } }).lean();
    const usable = phones.filter((d) => (service === "ggnhome" ? d.role !== "shine" : d.role !== "ggnhome"));
    const pending = await SmsMessage.countDocuments({ service, status: { $in: ["pending", "sending"] }, expiresAt: { $gt: now } });
    return { phones: usable.length, pending };
}

async function claimRelay(phone, now) {
    await expireRelay(now);
    const row = await SmsMessage.findOneAndUpdate(
        claimable(phone.role, now),
        { $set: { status: "sending", deviceId: phone.deviceId, deviceName: phone.name || "", claimedAt: now }, $inc: { attempts: 1 } },
        { sort: { createdAt: 1 }, returnDocument: "after" }
    );
    return row ? { id: String(row._id), phoneNumber: row.phone, message: row.message, mode: row.mode } : null;
}

/* ───────── the We Three lead campaign, through Stashr ───────── */
/** The We Three server, from the Stashr registry ("wethree"), WETHREE_SMS_URL, or WA_THREE_URL. An address ending in /api is cut back to the server. */
async function w3Bases() {
    const env = process.env.WETHREE_SMS_URL || process.env.WA_THREE_URL;
    if (env === "off") return [];   // switches the lead campaign off here (the phones then only send website messages)
    let urls = env ? [env] : (((await Registry.findOne({ app: "wethree" }).lean()) || {}).urls || []);
    if (!urls.length && !env) urls = DEFAULTS.wethree;
    return urls.map((u) => String(u).trim().replace(/\/+$/, "").replace(/\/api$/, "")).filter(Boolean);
}

/** One call to We Three's phone endpoints on behalf of a phone (same key, same device id, so We Three keeps its own phone list). */
async function w3Call(method, path, phone, body, timeoutMs = 20000) {
    const bases = await w3Bases();
    const key = phoneKey();
    if (!bases.length || !key) return null;
    for (const base of bases) {
        try {
            const res = await fetch(`${base}/api/sms-gateway${path}`, {
                method, signal: AbortSignal.timeout(timeoutMs),
                headers: {
                    "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${key}`,
                    "X-Device-Id": phone.deviceId, "X-Device-Name": phone.name || "Android phone", "X-App-Version": phone.appVersion || "", "X-Device-Ready": phone.ready === false ? "0" : "1"
                },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
            const text = await res.text();
            let json = {};
            try { json = text ? JSON.parse(text) : {}; } catch (e) { json = {}; }
            if (res.status >= 502 && res.status <= 504) continue;
            return { status: res.status, json };
        } catch (e) { /* asleep or unreachable: try the next address */ }
    }
    return null;
}

const gate = new Map(); // deviceId -> { at, work, body }
/** Does We Three have leads for this phone to send now (a sending window is open and leads wait)? Remembered for a few seconds. */
async function w3Work(phone, force = false) {
    const hit = gate.get(phone.deviceId);
    if (!force && hit && Date.now() - hit.at < W3_GATE_MS) return hit;
    const r = await w3Call("GET", "/status", phone, undefined, 8000);
    const body = r && r.status === 200 ? r.json || {} : null;
    const work = !!body && body.enabled !== false && !body.paused && !!body.window && Number(body.pending) > 0;
    const entry = { at: Date.now(), work, body };
    gate.set(phone.deviceId, entry);
    if (gate.size > 500) gate.delete(gate.keys().next().value);
    return entry;
}

async function claimLead(phone) {
    if (!(await w3Bases()).length) return null;
    if (!(await w3Work(phone)).work) return null;
    const r = await w3Call("GET", "/next", phone);
    if (!r || r.status !== 200 || !r.json || !r.json.id) return null;
    return { id: W3_PREFIX + r.json.id, phoneNumber: r.json.phoneNumber, message: r.json.message, mode: "sms" };
}

/* ───────── what the phone calls ───────── */
/** Website messages first (they are urgent), then the next lead from We Three. null = nothing for this phone now. */
async function claimNext(h, now = new Date()) {
    const phone = await touchPhone(h);
    if (!phone.enabled || !phone.ready) return null;
    return (await claimRelay(phone, now)) || (await claimLead(phone));
}

/** The phone reports { status: "sent" | "failed", error? }. */
async function reportResult(id, deviceId, status, error = "") {
    if (id.startsWith(W3_PREFIX)) {
        const phone = (await SmsPhone.findOne({ deviceId }).lean()) || { deviceId };
        const r = await w3Call("POST", `/${encodeURIComponent(id.slice(W3_PREFIX.length))}/result`, phone, { status, error });
        if (!r) throw httpError(502, "We Three could not be reached");
        if (r.status >= 400) throw httpError(r.status, "We Three did not accept the report");
        gate.delete(deviceId);
        return;
    }
    if (!mongoose.isValidObjectId(id)) throw httpError(404, "Message not found");
    const row = await SmsMessage.findById(id);
    if (!row) throw httpError(404, "Message not found");
    if (row.status === "sent") return; // a repeated report must not count twice
    const now = new Date(), errText = String(error).slice(0, 200);
    // A failed message goes back in the queue (another phone may take it) while it is still worth sending.
    const retry = status === "failed" && row.attempts < MAX_ATTEMPTS && row.expiresAt > now;
    row.status = retry ? "pending" : status;
    row.error = status === "failed" ? errText : "";
    if (status === "sent") { row.sentAt = now; row.message = ""; }
    if (status === "failed" && !retry) row.message = "";
    await row.save();
    await SmsPhone.updateOne({ deviceId: deviceId || row.deviceId },
        status === "sent" ? { $inc: { sentTotal: 1 }, $set: { lastSentAt: now } } : { $inc: { failedTotal: 1 }, $set: { lastError: errText } });
}

/** The carrier's delivery report, as { status: "delivered" | "undelivered" }. */
async function reportDelivery(id, status, deviceId = "") {
    if (id.startsWith(W3_PREFIX)) {
        const phone = (await SmsPhone.findOne({ deviceId }).lean()) || { deviceId };
        const r = await w3Call("POST", `/${encodeURIComponent(id.slice(W3_PREFIX.length))}/delivery`, phone, { status });
        if (!r) throw httpError(502, "We Three could not be reached");
        return;
    }
    if (!mongoose.isValidObjectId(id)) throw httpError(404, "Message not found");
    const row = await SmsMessage.findByIdAndUpdate(id, { delivery: status });
    if (!row) throw httpError(404, "Message not found");
}

/** What the phone needs to decide whether to stay awake (`work`) and what its screen shows. */
async function statusFor(h, now = new Date()) {
    const phone = await touchPhone(h);
    const relayPending = await pendingFor(phone.role, now);
    const lead = (await w3Bases()).length ? await w3Work(phone) : { work: false, body: null };
    const b = lead.body || {};
    const work = phone.enabled && phone.ready && (relayPending > 0 || lead.work);
    return {
        role: phone.role, enabled: phone.enabled, paused: !!b.paused, window: b.window ?? null,
        sentToday: b.sentToday ?? 0, dailyLimit: b.dailyLimit ?? null,
        pending: b.pending ?? 0, relayPending, work, wakeInSec: null
    };
}

module.exports = {
    MAX_ATTEMPTS, W3_PREFIX, phoneKey, relayKeys, verifyKey, serviceForKey, normalizePhone,
    resetLeadGate: () => gate.clear(),
    touchPhone, queueRelay, relayStatus, relayHealth, pendingFor, claimNext, reportResult, reportDelivery, statusFor
};

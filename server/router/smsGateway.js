/**
 * The SMS service's two doors (see utils/smsGateway.js). Everything the phones send or receive goes through Stashr.
 *
 * Phones (the SMS Service app): "Authorization: Bearer <SMS_KEY>" plus an X-Device-Id header.
 *   GET  /api/sms-gateway/next?wait=25   the next message, held open up to 25 s until one arrives (204 when none)
 *   GET  /api/sms-gateway/status         { work, relayPending, ... }: should the phone stay awake?
 *   POST /api/sms-gateway/:id/result     { status: "sent" | "failed", error? }
 *   POST /api/sms-gateway/:id/delivery   { status: "delivered" | "undelivered" }
 *
 * Websites (ggnHome, Shine One...): "Authorization: Bearer <that website's key>", keys in SMS_RELAY_KEYS ("ggnhome=...,shine=...").
 *   POST /api/sms-relay/send             { phoneNumber, message, mode?: "sms"|"display", ttlSec?: 30..900, ref? } -> 202 { id }
 *   GET  /api/sms-relay/health           { phones, pending }
 *   GET  /api/sms-relay/:id              { status, delivery, error, sentAt }  (only the website's own messages)
 */
const express = require("express");
const sms = require("../utils/smsGateway");

/** Runs an async handler and turns a thrown { status, message } into a JSON answer. */
const wrap = (fn) => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
        if (res.headersSent) return;
        const status = e && e.status >= 400 && e.status < 600 ? e.status : 500;
        if (status === 500) console.error("[sms]", e);
        res.status(status).json({ error: status === 500 ? "Server error" : e.message });
    }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ───────── phones ───────── */
const gateway = express.Router();
gateway.use((req, res, next) => {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!sms.verifyKey(token, sms.phoneKey())) return res.status(401).json({ error: "Bad device key" });
    const deviceId = String(req.headers["x-device-id"] || "").slice(0, 64);
    if (!deviceId) return res.status(400).json({ error: "X-Device-Id header required" });
    req.phone = {
        deviceId, name: String(req.headers["x-device-name"] || ""), ready: req.headers["x-device-ready"] !== "0",
        appVersion: String(req.headers["x-app-version"] || "")
    };
    next();
});

/** The longest a phone may be held waiting. It asks again straight away, so a message waits at most about 2 seconds. */
const MAX_WAIT_SEC = 25, WAIT_STEP_MS = 2000;

gateway.get("/next", wrap(async (req, res) => {
    // ?wait=25 holds the request open until there is a message (or the time is up): the phone then needs one request every
    // ~25 seconds instead of one every 3, which is what saves its battery.
    const wait = Math.min(MAX_WAIT_SEC, Math.max(0, Number(req.query.wait) || 0));
    const until = Date.now() + wait * 1000;
    let closed = false;
    req.on("close", () => { closed = true; });
    for (;;) {
        const msg = await sms.claimNext(req.phone);
        if (msg) {
            res.set("X-Queue-Pending", String(await sms.pendingFor("both")));
            return res.json(msg);
        }
        if (closed || Date.now() + WAIT_STEP_MS > until) break;
        await sleep(WAIT_STEP_MS);
    }
    if (!closed) {
        res.set("X-Queue-Pending", String(await sms.pendingFor("both")));
        res.status(204).end();
    }
}));

gateway.get("/status", wrap(async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(await sms.statusFor(req.phone));
}));

gateway.post("/:id/result", wrap(async (req, res) => {
    const { status, error } = req.body || {};
    if (!["sent", "failed"].includes(status)) return res.status(400).json({ error: "Invalid status" });
    await sms.reportResult(req.params.id, req.phone.deviceId, status, error);
    res.json({ ok: true });
}));

gateway.post("/:id/delivery", wrap(async (req, res) => {
    const { status } = req.body || {};
    if (!["delivered", "undelivered"].includes(status)) return res.status(400).json({ error: "Invalid status" });
    await sms.reportDelivery(req.params.id, status, req.phone.deviceId);
    res.json({ ok: true });
}));

/* ───────── websites ───────── */
const relay = express.Router();
const hits = new Map();
const PER_MINUTE = 120;

relay.use((req, res, next) => {
    const service = sms.serviceForKey((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
    if (!service) return res.status(401).json({ error: "Bad relay key" });
    req.service = service;
    // A website that goes wild (a bug, or a stolen key) cannot flood the phones.
    const hit = hits.get(service);
    const cur = hit && hit.until > Date.now() ? hit : { n: 0, until: Date.now() + 60 * 1000 };
    cur.n += 1;
    hits.set(service, cur);
    if (cur.n > PER_MINUTE) return res.status(429).json({ error: "Too many messages. Slow down." });
    next();
});

relay.post("/send", wrap(async (req, res) => { res.status(202).json(await sms.queueRelay(req.service, req.body || {})); }));
relay.get("/health", wrap(async (req, res) => { res.json(await sms.relayHealth(req.service)); }));
relay.get("/:id", wrap(async (req, res) => { res.json(await sms.relayStatus(req.service, req.params.id)); }));

module.exports = { gateway, relay };

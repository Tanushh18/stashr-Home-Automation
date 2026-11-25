/**
 * WhatsApp reminders for the website (the signed-in owner). The same rules as the Telegram /reminder buttons (utils/reminders.js).
 *
 *   GET    /api/reminders            the latest reminders (scheduled, sending, sent, failed, cancelled)
 *   POST   /api/reminders            { contact, text, when }  contact: tanush | mom | dad | shineone; when: "30/11/26 18:00" or "+3h"
 *   PATCH  /api/reminders/:id        change a reminder that is not sent yet (any of contact, text, when)
 *   DELETE /api/reminders/:id        cancel a reminder that is not sent yet
 */
const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const reminders = require("../utils/reminders");

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });
const validId = (id) => /^[a-f0-9]{24}$/.test(String(id || ""));
const out = (r) => ({
    id: String(r._id), contact: r.contact, name: r.name, text: r.text, dueAt: r.dueAt, status: r.status,
    error: r.error || "", sentAt: r.sentAt || null, createdBy: r.createdBy || "", via: r.via || "telegram"
});

router.get("/", authenticate, async (req, res) => {
    try { res.json({ reminders: (await reminders.listFor(req.rootUser._id)).map(out), contacts: reminders.CONTACTS.map((c) => ({ key: c.key, name: c.name })) }); }
    catch (e) { res.status(500).json({ error: "Could not load the reminders." }); }
});

router.post("/", authenticate, writeLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        const r = await reminders.createScheduled(req.rootUser._id, { contact: b.contact, text: b.text, when: b.when }, req.rootUser.name || "", "web");
        if (r.error) return res.status(400).json({ error: r.error });
        res.status(201).json(out(r.reminder));
    } catch (e) { res.status(500).json({ error: "Could not save the reminder." }); }
});

router.patch("/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(404).json({ error: "Reminder not found." });
        const b = req.body || {};
        const fields = {};
        if (b.contact !== undefined) fields.contact = b.contact;
        if (b.text !== undefined) fields.text = b.text;
        if (b.when !== undefined) fields.when = b.when;
        const r = await reminders.updateScheduled(req.rootUser._id, req.params.id, fields);
        if (r.error) return res.status(r.status || 400).json({ error: r.error });
        res.json(out(r.reminder));
    } catch (e) { res.status(500).json({ error: "Could not change the reminder." }); }
});

router.delete("/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(404).json({ error: "Reminder not found." });
        const r = await reminders.cancelReminder(req.rootUser._id, req.params.id);
        if (r.error) return res.status(r.status || 400).json({ error: r.error });
        res.json(out(r.reminder));
    } catch (e) { res.status(500).json({ error: "Could not cancel the reminder." }); }
});

module.exports = router;

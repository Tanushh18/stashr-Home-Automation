/**
 * WhatsApp reminders for the website (the signed-in owner). The same rules as the Telegram /reminder buttons (utils/reminders.js).
 *
 *   GET    /api/reminders            the latest reminders (scheduled, sending, sent, failed, cancelled)
 *   POST   /api/reminders            { contact, text, when }  contact: tanush | mom | dad | shineone; when: "30/11/26 18:00" or "+3h"
 *   PATCH  /api/reminders/:id        change a reminder that is not sent yet (any of contact, text, when)
 *   DELETE /api/reminders/:id        cancel a reminder that is not sent yet
 *   POST   /api/reminders/:id/done   a task / repeating reminder is finished (it stops repeating)
 *   POST   /api/reminders/:id/send-now  send it within a minute
 *   GET    /api/reminders/board      every reminder Stashr sends (own, bills, vehicles, places, leads) with counts
 *   GET    /api/reminders/queue      the live WhatsApp queue
 *   GET    /api/reminders/leads?q=   leads to link (admins: Stashr Leads / the Leads app)
 *
 * New fields: title, kind (reminder | task), repeatDays (0 = once), leadId, withLead; contact "lead" (the lead's number)
 * or "custom" (phone + name). Everything on WhatsApp goes from NORMAL WhatsApp and the chat is never archived.
 */
const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const reminders = require("../utils/reminders");
const board = require("../utils/reminderBoard");
const { reminderTypeOf } = require("../utils/reminderKind");
const registry = require("./registry");

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });
const validId = (id) => /^[a-f0-9]{24}$/.test(String(id || ""));
const out = (r) => ({
    id: String(r._id), contact: r.contact, name: r.name, phone: ["custom", "lead"].includes(r.contact) ? r.phone : "", text: r.text, title: r.title || "",
    kind: r.kind || "reminder", reminderType: reminderTypeOf(r), repeatDays: r.repeatDays || 0, dueAt: r.dueAt, status: r.status,
    error: r.error || "", sentAt: r.sentAt || null, lastSentAt: r.lastSentAt || r.sentAt || null, sentCount: r.sentCount || (r.status === "sent" ? 1 : 0),
    history: (r.history || []).slice(-10), lead: r.leadId ? { id: String(r.leadId), name: r.leadName || "", phone: r.leadPhone || "", sourceType: (reminders.storedLeads(r)[0] || {}).sourceType || "" } : null,
    leads: reminders.storedLeads(r).map((l) => ({ id: String(l._id), name: l.name || "", phone: l.phone || "", sourceType: l.sourceType || "" })),
    withLead: r.withLead !== false, doneAt: r.doneAt || null, createdBy: r.createdBy || "", via: r.via || "telegram"
});
const FIELDS = ["contact", "text", "when", "title", "kind", "repeatDays", "leadId", "leadIds", "withLead", "phone", "name"];
const isAdmin = (req) => registry.isAdminUser(req.rootUser);
/** Only an admin may link a lead (leads belong to Stashr Leads). */
function fieldsOf(req) {
    const b = req.body || {}, f = {};
    for (const k of FIELDS) if (b[k] !== undefined) f[k] = b[k];
    if ((f.leadId || (f.leadIds && f.leadIds.length) || f.contact === "lead") && !isAdmin(req)) return { error: "Only an admin can link a lead." };
    return f;
}

router.get("/", authenticate, async (req, res) => {
    try { res.json({ reminders: (await reminders.listFor(req.rootUser._id)).map(out), contacts: reminders.CONTACTS.map((c) => ({ key: c.key, name: c.name, channel: c.channel })), canLinkLeads: isAdmin(req), maxRepeat: reminders.MAX_REPEAT }); }
    catch (e) { res.status(500).json({ error: "Could not load the reminders." }); }
});

router.get("/board", authenticate, async (req, res) => {
    try { res.json(await board.board(req.rootUser._id, Date.now(), { leads: isAdmin(req) })); }
    catch (e) { console.log("[reminders] board:", e.message); res.status(500).json({ error: "Could not load the reminders board." }); }
});

router.get("/queue", authenticate, async (req, res) => {
    try { res.json(await board.live(req.rootUser._id, Date.now(), { leads: isAdmin(req) })); }
    catch (e) { console.log("[reminders] queue:", e.message); res.status(500).json({ error: "Could not load the queue." }); }
});

router.get("/leads", authenticate, async (req, res) => {
    try {
        if (!isAdmin(req)) return res.status(403).json({ error: "Not allowed." });
        const Lead = require("../models/Lead");
        const q = String((req.query || {}).q || "").trim().slice(0, 60);
        const filter = { archived: { $ne: true } };
        if (q) {
            const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
            const digits = q.replace(/\D/g, "").slice(-10);
            filter.$or = [{ name: re }, { origin: re }, ...(digits.length >= 3 ? [{ phone: new RegExp(digits) }] : [])];
        }
        const rows = await Lead.find(filter).sort({ updatedAt: -1 }).limit(20).select("name phone origin status").lean();
        const { leadSourceType } = require("../utils/leadSourceType");
        res.json({ leads: rows.map((l) => ({ id: String(l._id), name: l.name || "", phone: l.phone || "", list: l.origin || "", sourceType: leadSourceType(l.origin), status: l.status || "" })) });
    } catch (e) { res.status(500).json({ error: "Could not search the leads." }); }
});

router.post("/", authenticate, writeLimiter, async (req, res) => {
    try {
        const f = fieldsOf(req);
        if (f.error) return res.status(403).json({ error: f.error });
        const r = await reminders.createScheduled(req.rootUser._id, f, req.rootUser.name || "", "web");
        if (r.error) return res.status(400).json({ error: r.error });
        res.status(201).json(out(r.reminder));
    } catch (e) { res.status(500).json({ error: "Could not save the reminder." }); }
});

router.patch("/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(404).json({ error: "Reminder not found." });
        const fields = fieldsOf(req);
        if (fields.error) return res.status(403).json({ error: fields.error });
        const r = await reminders.updateScheduled(req.rootUser._id, req.params.id, fields);
        if (r.error) return res.status(r.status || 400).json({ error: r.error });
        res.json(out(r.reminder));
    } catch (e) { res.status(500).json({ error: "Could not change the reminder." }); }
});

for (const [path, fn] of [["done", "markDone"], ["send-now", "sendNow"]]) {
    router.post(`/:id/${path}`, authenticate, writeLimiter, async (req, res) => {
        try {
            if (!validId(req.params.id)) return res.status(404).json({ error: "Reminder not found." });
            const r = await reminders[fn](req.rootUser._id, req.params.id);
            if (r.error) return res.status(r.status || 400).json({ error: r.error });
            res.json(out(r.reminder));
        } catch (e) { res.status(500).json({ error: "Could not change the reminder." }); }
    });
}

router.delete("/:id", authenticate, writeLimiter, async (req, res) => {
    try {
        if (!validId(req.params.id)) return res.status(404).json({ error: "Reminder not found." });
        const r = await reminders.cancelReminder(req.rootUser._id, req.params.id);
        if (r.error) return res.status(r.status || 400).json({ error: r.error });
        res.json(out(r.reminder));
    } catch (e) { res.status(500).json({ error: "Could not cancel the reminder." }); }
});

module.exports = router;
module.exports.out = out;

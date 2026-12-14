/**
 * The Leads app (/leads-app on the website, installable on a phone).
 *   /leads-app/*      the app itself: mobile + MPIN sign-in, a session that stays signed in (refresh token), the leads of the lists
 *                     the user may see, status / category / notes updates.
 *   /api/leads-app/*  Stashr admin: who uses the app, which lists each one sees, approving people who registered in the app.
 */
const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const registry = require("./registry");
const Lead = require("../models/Lead");
const LeadAppUser = require("../models/LeadAppUser");

const router = express.Router();
const REUSE_MS = 60 * 60 * 1000;
const ACCESS_TTL = "30m";
const REFRESH_DAYS = 60;
const STATUSES = ["New", "Called — no answer", "Interested", "Site visit planned", "Follow-up", "Quotation sent", "Not interested", "Converted"];
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: "Too many tries. Wait a few minutes." });
const appLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: "Too many requests. Slow down." });
const adminLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many changes. Slow down." });

const secret = () => String(process.env.SECRET_KEY || "") + ":leads-app";
const sha = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const mobileOf = (v) => { const d = String(v || "").replace(/\D/g, "").slice(-10); return /^[6-9]\d{9}$/.test(d) ? d : null; };
const mpinOk = (v) => /^\d{4,6}$/.test(String(v || ""));
const clean = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The digits of a typed number without +91 / 0091 / a leading 0, so "098111 11111" finds "+919811111111". "" if under 3 digits. */
const phoneDigits = (t) => {
    let d = String(t || "").replace(/\D/g, "");
    if (d.length > 10) d = d.replace(/^(0091|091|91|0)/, "");
    return d.length >= 3 ? d.slice(0, 10) : "";
};
const fail = (res, e, fallback) => res.status(Number.isInteger(e.status) ? e.status : 500).json({ error: Number.isInteger(e.status) ? e.message : fallback });

const publicUser = (u) => ({ id: String(u._id), name: u.name, mobileNumber: u.mobileNumber, isAdmin: !!u.isAdmin, origins: u.isAdmin ? ["*"] : u.origins || [] });
const LeadBanner = require("../models/LeadBanner");
const bannerLabel = (b) => b.name || [b.segment, b.adName].filter(Boolean).join(" · ");
const bannerNames = async () => new Map((await LeadBanner.find({}).select("key name segment adName").lean()).map((b) => [b.key, bannerLabel(b)]));
const leadOut = (l, banners) => ({
    banner: (l.banner && banners && banners.get(l.banner)) || "",
    id: String(l._id), name: l.name || "", phone: l.phone || "", alternatePhones: l.alternatePhones || [], category: l.category || "",
    status: l.status || "", requirement: l.requirement || "", address: l.address || "", budget: l.budget || "", notes: l.notes || "",
    origin: l.origin || "", sourceType: require("../utils/leadSourceType").leadSourceType(l.origin), plot: l.plotInFarukhNagar || "", email: l.email || "", info: l.info || "",
    followUpAt: l.followUpAt || null, followUpNote: l.followUpNote || "",
    updatedByName: l.updatedByName || "", statusUpdatedAt: l.statusUpdatedAt || null, whatsappSentAt: l.whatsappSentAt || null,
    createdAt: l.createdAt, updatedAt: l.updatedAt
});

/** A new session: a short access token and a long refresh token kept (hashed) on the user, one per device. */
async function session(user, device = "") {
    const refresh = crypto.randomBytes(32).toString("base64url");
    // A used token stays good for an hour: the phone app and the page inside it share one, and an update can stop either
    // before it saved the new one. Without this the second to arrive was signed out.
    const kept = (user.refreshTokens || []).filter((t) => !t.usedAt || Date.now() - new Date(t.usedAt).getTime() < REUSE_MS);
    const live = [...kept.filter((t) => !t.usedAt), { hash: sha(refresh), at: new Date(), device: clean(device, 80) }].slice(-5);
    const list = [...kept.filter((t) => t.usedAt).slice(-10), ...live];
    await LeadAppUser.updateOne({ _id: user._id }, { $set: { refreshTokens: list, lastLoginAt: new Date(), failedLoginAttempts: 0, lockUntil: null } });
    const access = jwt.sign({ sub: String(user._id), kind: "leads-app" }, secret(), { expiresIn: ACCESS_TTL });
    return { accessToken: access, refreshToken: String(user._id) + "." + refresh, user: publicUser(user) };
}

/** The signed-in app user (Authorization: Bearer <access token>). */
async function appAuth(req, res, next) {
    try {
        const h = String(req.headers.authorization || "");
        const token = h.startsWith("Bearer ") ? h.slice(7) : "";
        const p = jwt.verify(token, secret());
        if (p.kind !== "leads-app") throw new Error("kind");
        const u = await LeadAppUser.findById(p.sub).lean();
        if (!u || u.blocked || !u.approved) return res.status(403).json({ error: "This account cannot use the Leads app.", code: "blocked" });
        req.appUser = u;
        next();
    } catch { return res.status(401).json({ error: "Please sign in again.", code: "expired" }); }
}

/** The leads this user may see: their lists only (an admin sees every list); never archived ones. */
const scope = (u) => (u.isAdmin ? { archived: { $ne: true } } : { archived: { $ne: true }, origin: { $in: u.origins || [] } });

/* ---------------- the app ---------------- */

router.post("/leads-app/login", loginLimiter, async (req, res) => {
    try {
        const b = req.body || {};
        const mobile = mobileOf(b.mobileNumber);
        if (!mobile || !mpinOk(b.mpin)) return res.status(400).json({ error: "Enter your 10-digit mobile number and MPIN." });
        const u = await LeadAppUser.findOne({ mobileNumber: mobile });
        if (!u) return res.status(401).json({ error: "Wrong mobile number or MPIN." });
        if (u.lockUntil && u.lockUntil > new Date()) return res.status(429).json({ error: "Too many wrong tries. Try again in 15 minutes." });
        if (!(await bcrypt.compare(String(b.mpin), u.mpinHash))) {
            const n = (u.failedLoginAttempts || 0) + 1;
            await LeadAppUser.updateOne({ _id: u._id }, { $set: { failedLoginAttempts: n, ...(n >= 5 ? { lockUntil: new Date(Date.now() + 15 * 60 * 1000), failedLoginAttempts: 0 } : {}) } });
            return res.status(401).json({ error: "Wrong mobile number or MPIN." });
        }
        if (u.blocked) return res.status(403).json({ error: "This account is blocked." });
        if (!u.approved) return res.status(403).json({ error: "Your account is waiting for approval.", code: "pending" });
        res.json(await session(u, b.device));
    } catch (e) { fail(res, e, "Could not sign in."); }
});

router.post("/leads-app/register", loginLimiter, (_req, res) => {
    return res.status(403).json({
        error: "Registration is disabled. Contact the ShineOne Estate administrator for access.",
        code: "registration_disabled"
    });
});

router.post("/leads-app/refresh", appLimiter, async (req, res) => {
    try {
        const [id, raw] = String((req.body || {}).refreshToken || "").split(".");
        if (!mongoose.isValidObjectId(id) || !raw) return res.status(401).json({ error: "Please sign in again.", code: "expired" });
        const u = await LeadAppUser.findById(id);
        const cutoff = Date.now() - REFRESH_DAYS * 86400 * 1000;
        const hit = u && (u.refreshTokens || []).find((t) => t.hash === sha(raw) && new Date(t.at).getTime() > cutoff && (!t.usedAt || Date.now() - new Date(t.usedAt).getTime() < REUSE_MS));
        if (!hit) return res.status(401).json({ error: "Please sign in again.", code: "expired" });
        if (u.blocked || !u.approved) return res.status(403).json({ error: "This account cannot use the Leads app.", code: "blocked" });
        // The used refresh token is replaced by a new one (rotation); it retires after REUSE_MS.
        if (!hit.usedAt) hit.usedAt = new Date();
        res.json(await session(u, hit.device));
    } catch (e) { fail(res, e, "Could not refresh the session."); }
});

router.post("/leads-app/logout", appLimiter, async (req, res) => {
    const [id, raw] = String((req.body || {}).refreshToken || "").split(".");
    if (mongoose.isValidObjectId(id) && raw) {
        const u = await LeadAppUser.findById(id).select("refreshTokens").lean().catch(() => null);
        const mine = u && (u.refreshTokens || []).find((t) => t.hash === sha(raw));
        // Signing out also ends this device's just-used tokens.
        if (mine) await LeadAppUser.updateOne({ _id: id }, { $set: { refreshTokens: u.refreshTokens.filter((t) => t.hash !== mine.hash && !(t.usedAt && t.device === mine.device)) } }).catch(() => {});
    }
    res.json({ ok: true });
});

router.get("/leads-app/me", appLimiter, appAuth, async (req, res) => {
    try {
        const u = req.appUser;
        const lists = await Lead.aggregate([{ $match: scope(u) }, { $group: { _id: "$origin", n: { $sum: 1 } } }, { $sort: { n: -1 } }]);
        // "New" and no status are the same thing: one chip, always first.
        const statuses = await Lead.aggregate([{ $match: scope(u) }, { $group: { _id: { $cond: [{ $in: [{ $ifNull: ["$status", ""] }, ["", "New"]] }, "", "$status"] }, n: { $sum: 1 } } }, { $sort: { n: -1 } }]);
        statuses.sort((a, b) => (a._id === "" ? -1 : b._id === "" ? 1 : 0));
        const categories = await Lead.aggregate([{ $match: { ...scope(u), category: { $nin: ["", null] } } }, { $group: { _id: "$category", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 40 }]);
        res.json({ user: publicUser(u), lists: lists.map((x) => ({ name: x._id || "(no list)", count: x.n })),
            statuses: statuses.map((x) => ({ name: x._id || "", count: x.n })), categories: categories.map((x) => ({ name: x._id, count: x.n })), statusSuggestions: STATUSES });
    } catch (e) { fail(res, e, "Could not load your lists."); }
});

router.get("/leads-app/leads", appLimiter, appAuth, async (req, res) => {
    try {
        const q = req.query || {};
        const and = [scope(req.appUser)];
        if (q.list) and.push({ origin: String(q.list) === "(no list)" ? { $in: ["", null] } : String(q.list) });
        if (q.status !== undefined && q.status !== "all") and.push({ status: ["", "New"].includes(String(q.status)) ? { $in: ["", null, "New"] } : String(q.status) });
        if (q.category) and.push({ category: String(q.category) });
        const text = clean(q.q, 80);
        if (text) {
            const re = new RegExp(escapeRe(text), "i");
            const num = phoneDigits(text);
            const byPhone = num ? [{ phone: new RegExp(num) }, { alternatePhones: new RegExp(num) }] : [];
            // A number typed with spaces, dashes, +91 or a leading 0 still finds the lead (main or other numbers).
            and.push({ $or: /^[\d\s()+-]+$/.test(text) && num ? byPhone : [{ name: re }, { notes: re }, { requirement: re }, { address: re }, { category: re }, { email: re }, ...byPhone] });
        }
        const page = Math.max(1, Math.floor(Number(q.page) || 1)), size = Math.min(100, Math.max(10, Math.floor(Number(q.size) || 30)));
        const filter = { $and: and };
        const [total, rows] = await Promise.all([Lead.countDocuments(filter), Lead.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * size).limit(size).lean()]);
        const banners = await bannerNames();
        res.json({ total, page, size, leads: rows.map((l) => leadOut(l, banners)) });
    } catch (e) { fail(res, e, "Could not load the leads."); }
});

router.patch("/leads-app/leads/:id", appLimiter, appAuth, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: "Lead not found." });
        const lead = await Lead.findOne({ _id: req.params.id, ...scope(req.appUser) });
        if (!lead) return res.status(404).json({ error: "Lead not found." });
        const b = req.body || {};
        for (const [k, max] of Object.entries({ category: 80, notes: 4000, requirement: 2000, budget: 100, name: 120 })) if (Object.prototype.hasOwnProperty.call(b, k)) lead[k] = clean(b[k], max);
        if (Object.prototype.hasOwnProperty.call(b, "status")) {
            const next = clean(b.status, 200);
            if (next !== lead.status) {
                lead.status = next;
                lead.statusUpdatedAt = new Date();
                lead.notInterestedAt = /not\s*int[e]?rest/i.test(next) ? (lead.notInterestedAt || new Date()) : null;
            }
        }
        // Follow-up (the app sends it only when it changed): "dd/mm/yyyy hh:mm" or "" to clear. A reminder goes to ShineOne's WhatsApp then.
        if (Object.prototype.hasOwnProperty.call(b, "followUp")) {
            const fu = await require("../utils/leadFollowUps").setFollowUp(await leadWa.senderOwner(), lead, clean(b.followUp, 40), clean(b.followUpNote, 300), req.appUser.name || req.appUser.mobileNumber);
            if (fu.error) return res.status(400).json({ error: fu.error });
        }
        if (b.whatsappSent === true) { lead.whatsappSentAt = new Date(); lead.whatsappHistory.push({ at: new Date(), templateName: "", byName: req.appUser.name || "" }); }
        lead.updatedByName = req.appUser.name || req.appUser.mobileNumber;
        lead.editedAt = new Date();
        await lead.save();
        res.json({ lead: leadOut(lead, await bannerNames()) });
    } catch (e) { fail(res, e, "Could not save the lead."); }
});

// Reminders on a lead (utils/reminders.js): sent from Stashr's normal WhatsApp on the home tablet (the chat is never
// archived), to the app user ("me", their own mobile number) or to the lead, once or again every N days.
const remindersUtil = require("../utils/reminders");
const reminderOut = (r) => require("./reminders").out(r);
async function leadInScope(req) {
    if (!mongoose.isValidObjectId(req.params.id)) return null;
    return Lead.findOne({ _id: req.params.id, ...scope(req.appUser) }).select("_id name phone").lean();
}
router.get("/leads-app/leads/:id/reminders", appLimiter, appAuth, async (req, res) => {
    try {
        const lead = await leadInScope(req);
        if (!lead) return res.status(404).json({ error: "Lead not found." });
        const Reminder = require("../models/reminder");
        const rows = await Reminder.find({ $or: [{ leadId: lead._id }, { "leads.id": lead._id }], status: { $ne: "draft" } }).sort({ dueAt: -1 }).limit(50).lean();
        res.json({ reminders: rows.map(reminderOut) });
    } catch (e) { fail(res, e, "Could not load the reminders."); }
});
router.post("/leads-app/leads/:id/reminders", adminLimiter, appAuth, async (req, res) => {
    try {
        const lead = await leadInScope(req);
        if (!lead) return res.status(404).json({ error: "Lead not found." });
        const b = req.body || {};
        const toLead = b.to === "lead";
        const fields = {
            leadId: String(lead._id), title: clean(b.title, 120), text: clean(b.text, 900), when: clean(b.when, 40), repeatDays: b.repeatDays,
            kind: b.kind === "task" ? "task" : "reminder", withLead: !toLead,
            ...(toLead ? { contact: "lead" } : { contact: "custom", phone: req.appUser.mobileNumber, name: req.appUser.name || req.appUser.mobileNumber })
        };
        const owner = await leadWa.senderOwner();
        const r = await remindersUtil.createScheduled(owner, fields, `${req.appUser.name || req.appUser.mobileNumber} (Leads app)`, "leads-app");
        if (r.error) return res.status(400).json({ error: r.error });
        res.status(201).json(reminderOut(r.reminder));
    } catch (e) { fail(res, e, "Could not save the reminder."); }
});
router.delete("/leads-app/reminders/:rid", adminLimiter, appAuth, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.rid)) return res.status(404).json({ error: "Reminder not found." });
        const Reminder = require("../models/reminder");
        const r = await Reminder.findById(req.params.rid).lean();
        const ids = r ? remindersUtil.storedLeads(r).map((l) => l._id) : [];
        const lead = ids.length ? await Lead.findOne({ _id: { $in: ids }, ...scope(req.appUser) }).select("_id").lean() : null;
        if (!r || !lead) return res.status(404).json({ error: "Reminder not found." });
        const done = await remindersUtil.cancelReminder(r.owner, r._id);
        if (done.error) return res.status(done.status || 400).json({ error: done.error });
        res.json(reminderOut(done.reminder));
    } catch (e) { fail(res, e, "Could not cancel the reminder."); }
});

// Website only (Stashr's Leads page): the home tablet sends a lead's details to a saved person, e.g. Papa, who calls the lead.
const leadWa = require("../utils/leadWhatsApp");

/* ---------------- Stashr admin ---------------- */

const admin = [authenticate, (req, res, next) => (registry.isAdminUser(req.rootUser) ? next() : res.status(403).json({ error: "Not allowed." }))];
const adminUser = (u) => ({ ...publicUser(u), origins: u.origins || [], blocked: !!u.blocked, approved: u.approved !== false, devices: (u.refreshTokens || []).filter((t) => !t.usedAt).length, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt });

// Sync contacts: the phone contacts saved with "lead" in the name (the app picks them, from the phone or a .vcf file) go into
// the "My contacts" list. A number Stashr already has is not added again: only an empty name / email and the other numbers are filled in.
router.post("/leads-app/contacts/sync", adminLimiter, appAuth, async (req, res) => {
    try {
        const contacts = Array.isArray(req.body && req.body.contacts) ? req.body.contacts.slice(0, 3000) : [];
        if (!contacts.length) return res.status(400).json({ error: "No contacts to sync." });
        const { normalizePhone } = require("../utils/leadSheetSync");
        const LeadSource = require("../models/LeadSource");
        const owner = await leadWa.senderOwner();
        let source = await LeadSource.findOne({ kind: "manual" }).sort({ createdAt: 1, _id: 1 });
        if (!source) source = await LeadSource.findOneAndUpdate({ ownerId: owner, sheetId: "manual", gid: "0" },
            { $setOnInsert: { ownerId: owner, sheetId: "manual", gid: "0", kind: "manual", label: "My contacts", url: "" } }, { upsert: true, new: true, setDefaultsOnInsert: true });
        const by = req.appUser.name || req.appUser.mobileNumber;
        let added = 0, updated = 0, existing = 0, invalid = 0;
        const seen = new Set();
        for (const c of contacts) {
            const phones = [...new Set((Array.isArray(c && c.phones) ? c.phones : [c && c.phone]).slice(0, 8).map(normalizePhone).filter(Boolean))].slice(0, 5);
            if (!phones.length) { invalid++; continue; }
            if (phones.some((p) => seen.has(p))) continue;
            phones.forEach((p) => seen.add(p));
            const name = clean(c.name, 120), email = clean(c.email, 200);
            const found = await Lead.findOne({ $or: [{ phone: { $in: phones } }, { alternatePhones: { $in: phones } }] });
            if (found) {
                let changed = false;
                if (!found.name && name) { found.name = name; changed = true; }
                if (!found.email && email) { found.email = email; changed = true; }
                const more = phones.filter((p) => p !== found.phone && !(found.alternatePhones || []).includes(p));
                if (more.length && (found.alternatePhones || []).length < 5) { found.alternatePhones = [...(found.alternatePhones || []), ...more].slice(0, 5); changed = true; }
                if (changed) { found.updatedByName = by; found.editedAt = new Date(); await found.save(); updated++; } else existing++;
                continue;
            }
            try {
                await Lead.create({ ownerId: owner, phone: phones[0], alternatePhones: phones.slice(1), name, email, status: "",
                    info: `From ${by}'s phone contacts`, updatedByName: by, sourceIds: [source._id], origin: "My contacts", originId: source._id, sheetDate: new Date() });
                added++;
            } catch (e) { if (e && e.code === 11000) existing++; else throw e; }
        }
        res.json({ added, updated, existing, invalid, list: "My contacts" });
    } catch (e) { fail(res, e, "Could not sync the contacts."); }
});

// Follow-ups from the Leads portal: one lead or many at once, at a date and time ("dd/mm/yyyy hh:mm", India time; "" clears).
// Each lead's reminder goes to ShineOne Estate's WhatsApp then, and the month's list on the 1st (utils/leadFollowUps.js).
router.post("/api/shine/leads/follow-up", adminLimiter, ...admin, async (req, res) => {
    try {
        const b = req.body || {};
        const ids = (Array.isArray(b.leadIds) ? b.leadIds : []).filter((x) => mongoose.isValidObjectId(x)).slice(0, 100);
        if (!ids.length) return res.status(400).json({ error: "Pick at least one lead." });
        const fu = require("../utils/leadFollowUps");
        const owner = await leadWa.senderOwner();
        const by = req.rootUser.name || req.rootUser.email || "Stashr";
        const leads = await Lead.find({ _id: { $in: ids } });
        const done = [], failed = [];
        const notesByLead = b.notesByLead && typeof b.notesByLead === "object" && !Array.isArray(b.notesByLead) ? b.notesByLead : {};
        for (const lead of leads) {
            const id = String(lead._id);
            const note = Object.prototype.hasOwnProperty.call(notesByLead, id) ? clean(notesByLead[id], 300) : clean(b.note, 300);
            const r = await fu.setFollowUp(owner, lead, clean(b.at, 40), note, by);
            if (r.error) { failed.push({ id: String(lead._id), error: r.error }); if (failed.length === 1 && leads.length === 1) break; continue; }
            lead.editedAt = new Date();
            await lead.save();
            done.push({ id: String(lead._id), followUpAt: lead.followUpAt, followUpNote: lead.followUpNote });
        }
        if (!done.length && failed.length) return res.status(400).json({ error: failed[0].error });
        res.json({ done, failed });
    } catch (e) { fail(res, e, "Could not set the follow-up."); }
});

router.get("/api/shine/share-contacts", ...admin, async (_req, res) => {
    try { res.json({ contacts: await leadWa.contacts() }); } catch (e) { fail(res, e, "Could not load the saved numbers."); }
});
router.delete("/api/shine/share-contacts/:id", adminLimiter, ...admin, async (req, res) => {
    try { await leadWa.removeContact(req.params.id); res.json({ ok: true }); } catch (e) { fail(res, e, "Could not remove the number."); }
});
router.post("/api/shine/leads/share-batch", adminLimiter, ...admin, async (req, res) => {
    try {
        const b = req.body || {};
        res.json({ ok: true, batch: await leadWa.scheduleBatch({ ids: b.ids, phone: b.phone, toName: clean(b.name, 80), note: clean(b.note, 300), at: b.at || null, delayMin: b.delayMin, gapMin: b.gapMin, byName: req.rootUser.name || "Stashr" }) });
    } catch (e) { fail(res, e, "Could not schedule the leads."); }
});
router.get("/api/shine/leads/share-batch", ...admin, async (_req, res) => {
    try { res.json({ batches: await leadWa.listBatches() }); } catch (e) { fail(res, e, "Could not load the schedules."); }
});
router.delete("/api/shine/leads/share-batch/:id", adminLimiter, ...admin, async (req, res) => {
    try { await leadWa.cancelBatch(req.params.id); res.json({ ok: true }); } catch (e) { fail(res, e, "Could not cancel it."); }
});
router.post("/api/shine/leads/:id/share", adminLimiter, ...admin, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: "Lead not found." });
        const b = req.body || {};
        res.json({ ok: true, ...await leadWa.shareLead(req.params.id, { phone: b.phone, toName: clean(b.name, 80), note: clean(b.note, 300), byName: req.rootUser.name || "Stashr" }) });
    } catch (e) { fail(res, e, "Could not send the lead on WhatsApp."); }
});

// Google Sheets as lead lists: a new sheet becomes a LeadSource (every tab read, gid "all"); the server's sheet sync
// (utils/leadSheetSync.js) adds its new phone numbers as leads with the sheet's name as their list, which users can then be given.
const LeadSource = require("../models/LeadSource");
const sheetIdOf = (u) => (/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(String(u || "")) || [])[1] || (/^[a-zA-Z0-9_-]{30,}$/.test(String(u || "").trim()) ? String(u).trim() : "");
const sheetOut = (x) => ({ id: String(x._id), label: x.label || "", url: x.url || `https://docs.google.com/spreadsheets/d/${x.sheetId}`, enabled: x.enabled !== false, allTabs: x.gid === "all", lastSyncedAt: x.lastSyncedAt || null, lastCheckedAt: x.lastCheckedAt || null, lastError: x.lastError || "" });
router.get("/api/leads-app/sheets", ...admin, async (_req, res) => {
    try { res.json({ sheets: (await LeadSource.find({ kind: "sheet", sheetId: { $nin: ["", "manual"] } }).sort({ createdAt: -1 }).lean()).map(sheetOut) }); }
    catch (e) { fail(res, e, "Could not load the sheets."); }
});
router.post("/api/leads-app/sheets", adminLimiter, ...admin, async (req, res) => {
    try {
        const b = req.body || {};
        const sheetId = sheetIdOf(b.url);
        const label = clean(b.label, 80);
        if (!sheetId) return res.status(400).json({ error: "Paste a Google Sheets link (…/spreadsheets/d/…)." });
        if (!label) return res.status(400).json({ error: "Give the list a name (what users get access to)." });
        if (await LeadSource.exists({ kind: "sheet", sheetId })) return res.status(409).json({ error: "This sheet is already added." });
        const src = await LeadSource.create({ ownerId: req.rootUser._id, kind: "sheet", url: String(b.url).trim().slice(0, 500), label, sheetId, gid: "all", enabled: true });
        // Read it now so its leads show at once (the 5-minute sync would pick it up anyway). The sheet must be shared "Anyone with the link".
        let synced = null;
        try { synced = await require("../utils/leadSheetSync").syncSource(src.toObject()); } catch (e) { await LeadSource.updateOne({ _id: src._id }, { $set: { lastError: String(e.message || e).slice(0, 300) } }); }
        res.status(201).json({ sheet: sheetOut(await LeadSource.findById(src._id).lean()), synced });
    } catch (e) { fail(res, e, "Could not add the sheet."); }
});
router.patch("/api/leads-app/sheets/:id", adminLimiter, ...admin, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: "Sheet not found." });
        const b = req.body || {}, set = {};
        if (typeof b.enabled === "boolean") set.enabled = b.enabled;
        if (typeof b.label === "string" && clean(b.label, 80)) set.label = clean(b.label, 80);
        const x = await LeadSource.findOneAndUpdate({ _id: req.params.id, kind: "sheet" }, { $set: set }, { returnDocument: "after" }).lean();
        if (!x) return res.status(404).json({ error: "Sheet not found." });
        res.json({ sheet: sheetOut(x) });
    } catch (e) { fail(res, e, "Could not update the sheet."); }
});

/* Ad banners: how many leads each brought, what you call it, and the leads themselves. */
router.get("/api/leads-app/banners", ...admin, async (_req, res) => {
    try {
        const [banners, counts] = await Promise.all([
            LeadBanner.find({}).lean(),
            Lead.aggregate([{ $match: { banner: { $nin: ["", null] }, archived: { $ne: true } } }, { $group: { _id: "$banner", n: { $sum: 1 }, last: { $max: "$sheetDate" } } }])
        ]);
        const by = new Map(counts.map((c) => [c._id, c]));
        res.json({ banners: banners.map((b) => ({ id: String(b._id), segment: b.segment || "Other", adName: b.adName, name: b.name || "", label: bannerLabel(b), count: by.get(b.key)?.n || 0, lastLeadAt: by.get(b.key)?.last || null }))
            .sort((a, b) => a.segment.localeCompare(b.segment) || b.count - a.count) });
    } catch (e) { fail(res, e, "Could not load the banners."); }
});
router.patch("/api/leads-app/banners/:id", adminLimiter, ...admin, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id) || typeof (req.body || {}).name !== "string") return res.status(400).json({ error: "Give the banner a name." });
        const b = await LeadBanner.findByIdAndUpdate(req.params.id, { $set: { name: clean(req.body.name, 80) } }, { returnDocument: "after" }).lean();
        if (!b) return res.status(404).json({ error: "Banner not found." });
        res.json({ id: String(b._id), name: b.name, label: bannerLabel(b) });
    } catch (e) { fail(res, e, "Could not rename the banner."); }
});
router.get("/api/leads-app/banners/:id/leads", ...admin, async (req, res) => {
    try {
        const b = mongoose.isValidObjectId(req.params.id) && await LeadBanner.findById(req.params.id).lean();
        if (!b) return res.status(404).json({ error: "Banner not found." });
        const page = Math.max(1, Math.floor(Number(req.query.page) || 1)), size = 20, filter = { banner: b.key, archived: { $ne: true } };
        const [total, rows] = await Promise.all([Lead.countDocuments(filter), Lead.find(filter).sort({ sheetDate: -1, _id: -1 }).skip((page - 1) * size).limit(size).select("name phone status origin sheetDate createdAt").lean()]);
        res.json({ total, page, size, leads: rows.map((l) => ({ id: String(l._id), name: l.name || "", phone: l.phone, status: l.status || "New", origin: l.origin || "", at: l.sheetDate || l.createdAt })) });
    } catch (e) { fail(res, e, "Could not load the leads."); }
});

router.get("/api/leads-app/users", ...admin, async (_req, res) => {
    try {
        const [users, lists] = await Promise.all([
            LeadAppUser.find({}).sort({ approved: 1, name: 1 }).lean(),
            Lead.aggregate([{ $match: { archived: { $ne: true } } }, { $group: { _id: "$origin", n: { $sum: 1 } } }, { $sort: { n: -1 } }])
        ]);
        res.json({ users: users.map(adminUser), lists: lists.map((x) => ({ name: x._id || "", count: x.n })).filter((x) => x.name) });
    } catch (e) { fail(res, e, "Could not load the Leads app users."); }
});

router.post("/api/leads-app/users", adminLimiter, ...admin, async (req, res) => {
    try {
        const b = req.body || {};
        const mobile = mobileOf(b.mobileNumber);
        const name = clean(b.name, 80);
        if (!name || !mobile || !mpinOk(b.mpin)) return res.status(400).json({ error: "Name, 10-digit mobile number and a 4–6 digit MPIN are needed." });
        if (await LeadAppUser.exists({ mobileNumber: mobile })) return res.status(409).json({ error: "This number already has an account." });
        const u = await LeadAppUser.create({ name, mobileNumber: mobile, mpinHash: await bcrypt.hash(String(b.mpin), 10), approved: true,
            isAdmin: b.isAdmin === true, origins: Array.isArray(b.origins) ? b.origins.map((x) => clean(x, 120)).filter(Boolean).slice(0, 50) : [] });
        res.status(201).json({ user: adminUser(u.toObject()) });
    } catch (e) { fail(res, e, "Could not add the user."); }
});

router.patch("/api/leads-app/users/:id", adminLimiter, ...admin, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: "User not found." });
        const b = req.body || {};
        const set = {};
        if (Array.isArray(b.origins)) set.origins = b.origins.map((x) => clean(x, 120)).filter(Boolean).slice(0, 50);
        for (const k of ["blocked", "approved", "isAdmin"]) if (typeof b[k] === "boolean") set[k] = b[k];
        if (typeof b.name === "string" && clean(b.name, 80)) set.name = clean(b.name, 80);
        if (b.mpin !== undefined) { if (!mpinOk(b.mpin)) return res.status(400).json({ error: "The MPIN must be 4–6 digits." }); set.mpinHash = await bcrypt.hash(String(b.mpin), 10); set.refreshTokens = []; }
        if (set.blocked === true) set.refreshTokens = [];      // blocking signs them out everywhere
        const u = await LeadAppUser.findByIdAndUpdate(req.params.id, { $set: set }, { returnDocument: "after" }).lean();
        if (!u) return res.status(404).json({ error: "User not found." });
        res.json({ user: adminUser(u) });
    } catch (e) { fail(res, e, "Could not update the user."); }
});

router.delete("/api/leads-app/users/:id", adminLimiter, ...admin, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: "User not found." });
        await LeadAppUser.deleteOne({ _id: req.params.id });
        res.json({ ok: true });
    } catch (e) { fail(res, e, "Could not remove the user."); }
});

module.exports = router;
module.exports.phoneDigits = phoneDigits;
module.exports.STATUSES = STATUSES;

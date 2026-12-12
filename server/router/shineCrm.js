/**
 * ShineOne Estate CRM + shared document library migrated from Tasks.
 * Model names and collections intentionally match Tasks; keep source BSON ObjectIds unchanged.
 * Existing Tasks behavior is a global/shared lead pool, so this admin-only surface uses that same pool.
 */
const express = require("express");
const { listPublicFolder } = require("../utils/driveFolder");
const { ZipWriter } = require("../utils/zipStream");
const mongoose = require("mongoose");
const authenticate = require("../middlewares/authenticate");
const rateLimit = require("../middlewares/rateLimit");
const registry = require("./registry");
const Lead = require("../models/Lead");
const LeadBanner = require("../models/LeadBanner");
const LeadList = require("../models/LeadList");
const LeadSource = require("../models/LeadSource");
const LeadTombstone = require("../models/LeadTombstone");
const WhatsAppTemplate = require("../models/WhatsAppTemplate");
const SharedDocument = require("../models/SharedDocument");
const ShineIdConfig = require("../models/ShineIdConfig");
const ShineIdDelivery = require("../models/ShineIdDelivery");

const router = express.Router();
const STATUS_SUGGESTIONS = [
    "New", "Called — no answer", "Interested", "Site visit planned",
    "Follow-up", "Quotation sent", "Not interested", "Converted"
];
const TTL_DAYS = 30;
const NEW_STATUS = /^\s*(new)?\s*$/i;
const limiter = rateLimit({ windowMs: 60 * 1000, max: 90, message: "Too many changes. Slow down." });
const requireAdmin = (req, res, next) =>
    registry.isAdminUser(req.rootUser) ? next() : res.status(403).json({ error: "Not allowed." });
const clean = (v, max = 4000) => typeof v === "string" ? v.trim().slice(0, max) : "";
const asId = (v) => v == null ? "" : String(v);
const escapeRegex = (value) => String(value).split("").map((c) => "\\\\^$.*+?()[]{}|".includes(c) ? "\\" + c : c).join("");
const pageNumber = (v, fallback, max) => Math.min(max, Math.max(1, Math.floor(Number(v) || fallback)));
const normalizePhone = (raw) => {
    let digits = String(raw || "").replace(/\D/g, "");
    if (digits.length === 14 && digits.startsWith("0091")) digits = digits.slice(4);
    if (digits.length === 13 && digits.startsWith("091")) digits = digits.slice(3);
    if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    if (!/^[6-9]\d{9}$/.test(digits) || /^(\d)\1{9}$/.test(digits)) return null;
    return "+91" + digits;
};

/** The ad a lead came from, by your name for it. banners: Map of key -> banner. */
const adName = (b) => (b ? b.name || [b.segment, b.adName].filter(Boolean).join(" · ") : "");
const bannerMap = async () => new Map((await LeadBanner.find({}).select("key name segment adName").lean()).map((b) => [b.key, b]));
function serializeLead(lead, banners) {
    const banner = lead.banner && banners ? banners.get(lead.banner) : null;
    return {
        ad: adName(banner), adBanner: banner && banner.name ? banner.adName || "" : "",
        id: asId(lead._id), name: lead.name || "", phone: lead.phone || "",
        plotInFarukhNagar: lead.plotInFarukhNagar || "", plotManual: !!lead.plotManual,
        category: lead.category || "", status: lead.status || "", requirement: lead.requirement || "",
        address: lead.address || "", budget: lead.budget || "", notes: lead.notes || "",
        sourceIds: (lead.sourceIds || []).map(asId), origin: lead.origin || "", originId: asId(lead.originId) || null,
        sheetDate: lead.sheetDate || null, archived: !!lead.archived,
        alternatePhones: lead.alternatePhones || [], email: lead.email || "", info: lead.info || "",
        updatedByName: lead.updatedByName || "", statusUpdatedAt: lead.statusUpdatedAt || null,
        editedAt: lead.editedAt || null, notInterestedAt: lead.notInterestedAt || null,
        followUpAt: lead.followUpAt || null, followUpNote: lead.followUpNote || "",
        whatsappSentAt: lead.whatsappSentAt || null, whatsappTemplateId: asId(lead.whatsappTemplateId) || null,
        whatsappHistory: lead.whatsappHistory || [], smsState: lead.smsState || "",
        smsAttempts: lead.smsAttempts || 0, smsSentAt: lead.smsSentAt || null,
        smsError: lead.smsError || "", smsHistory: lead.smsHistory || [],
        createdAt: lead.createdAt, updatedAt: lead.updatedAt
    };
}
const serializeDocument = (doc) => ({
    id: asId(doc._id), title: doc.title, kind: doc.kind, url: doc.url,
    fileName: doc.fileName || "", createdBy: asId(doc.createdBy),
    createdByName: doc.createdByName || "", createdAt: doc.createdAt, updatedAt: doc.updatedAt
});
const serializeTemplate = (doc) => ({
    id: asId(doc._id), name: doc.name, text: doc.text || "", imageUrl: doc.imageUrl || "",
    sheets: doc.sheets || [], createdAt: doc.createdAt, updatedAt: doc.updatedAt
});

router.use(authenticate, requireAdmin);


function parseDriveFolderUrl(value) {
    const raw = clean(value, 2000);
    try {
        const url = new URL(raw);
        if (!["drive.google.com", "www.drive.google.com"].includes(url.hostname)) return null;
        const match = url.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/);
        if (!match) return null;
        return { folderId: match[1], resourceKey: clean(url.searchParams.get("resourcekey"), 300) };
    } catch { return null; }
}

router.put("/shine/crm/ids/config", limiter, async (req, res) => {
    const folderUrl = clean(req.body && req.body.folderUrl, 2000);
    const parsed = parseDriveFolderUrl(folderUrl);
    if (!parsed) return res.status(400).json({ error: "Paste a valid Google Drive folder URL (drive.google.com/drive/folders/…)."});
    const config = await ShineIdConfig.findOneAndUpdate(
        { key: "shineone-ids" },
        { $set: { folderId: parsed.folderId, resourceKey: parsed.resourceKey, folderUrl, updatedBy: req.rootUser._id } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    return res.json({ configured: true, folderUrl: config.folderUrl });
});

router.get("/shine/crm/ids", async (req, res) => {
    const config = await ShineIdConfig.findOne({ key: "shineone-ids" }).lean();
    if (!config || !config.folderId) return res.json({ configured: false, folderUrl: "", files: [], nextPageToken: null });
    const apiKey = String(process.env.GOOGLE_DRIVE_API_KEY || "").trim();
    // Without an API key (or when the Drive API refuses it) the list comes from Drive's own embedded view of the public folder.
    const withoutKey = async (why) => {
        try {
            const items = await listPublicFolder(config.folderId, config.resourceKey);
            const rows = items.map((f) => ({
                id: f.id, name: f.name, mimeType: f.isFolder ? "application/vnd.google-apps.folder" : (f.typeLabel || ""),
                modifiedTime: null, modifiedText: f.modifiedText || "", size: null, webViewLink: f.webViewLink, isFolder: f.isFolder
            }));
            res.set("Cache-Control", "private, no-store");
            return res.json({ configured: true, folderUrl: config.folderUrl, files: rows, nextPageToken: null, source: "embedded" });
        } catch (error) {
            const status = error.status === 404 || error.status === 403 ? 404 : 502;
            return res.status(status).json({ error: error.message || why || "Could not read the public Google Drive folder." });
        }
    };
    if (!apiKey) return withoutKey();

    const query = new URLSearchParams({
        key: apiKey,
        q: "'" + config.folderId + "' in parents and trashed = false",
        pageSize: "1000",
        orderBy: "name",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        fields: "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink,size)"
    });
    const pageToken = clean(req.query.pageToken, 2000);
    if (pageToken) query.set("pageToken", pageToken);
    const headers = {};
    if (config.resourceKey) headers["X-Goog-Drive-Resource-Keys"] = config.folderId + "/" + config.resourceKey;

    try {
        const response = await fetch("https://www.googleapis.com/drive/v3/files?" + query.toString(), { headers });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            const reason = payload && payload.error && payload.error.message;
            const message = response.status === 403
                ? "Drive API denied the request. Check that the folder is public and the API key has the Drive API enabled."
                : response.status === 404
                    ? "The public Drive folder could not be found."
                    : "Google Drive returned an error" + (reason ? ": " + reason : ".");
            if (!pageToken) return withoutKey(message);
            return res.status(502).json({ error: message });
        }
        const rows = (payload.files || []).map((file) => ({
            id: file.id, name: file.name || "Untitled", mimeType: file.mimeType || "",
            modifiedTime: file.modifiedTime || null, size: file.size || null,
            webViewLink: file.webViewLink || ("https://drive.google.com/open?id=" + encodeURIComponent(file.id)),
            isFolder: file.mimeType === "application/vnd.google-apps.folder"
        }));
        res.set("Cache-Control", "private, no-store");
        return res.json({ configured: true, folderUrl: config.folderUrl, files: rows, nextPageToken: payload.nextPageToken || null });
    } catch (error) {
        if (!pageToken) return withoutKey("Could not read the public Google Drive folder. Please refresh and try again.");
        return res.status(502).json({ error: "Could not read the public Google Drive folder. Please refresh and try again." });
    }
});

/**
 * POST /shine/crm/ids/download { ids: [...] }: the chosen files of the configured public folder as one ZIP, streamed from Drive.
 * Only files of that folder are fetched (the server is never a general Drive downloader). Folders and Google Docs/Sheets (which
 * have no file to download) are listed in "_not-downloaded.txt" inside the ZIP instead.
 */
const MAX_ZIP_FILES = 100, MAX_ZIP_BYTES = 1024 * 1024 * 1024;
router.post("/shine/crm/ids/download", limiter, async (req, res) => {
    const ids = [...new Set((Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map((x) => String(x)).filter((x) => /^[a-zA-Z0-9_-]{10,100}$/.test(x)))];
    if (!ids.length) return res.status(400).json({ error: "Select at least one file." });
    if (ids.length > MAX_ZIP_FILES) return res.status(400).json({ error: `Select at most ${MAX_ZIP_FILES} files at a time.` });
    const config = await ShineIdConfig.findOne({ key: "shineone-ids" }).lean();
    if (!config || !config.folderId) return res.status(400).json({ error: "Set the Drive folder first." });
    let items;
    try { items = await listPublicFolder(config.folderId, config.resourceKey); }
    catch (e) { return res.status(502).json({ error: e.message || "Could not read the Drive folder." }); }
    const inFolder = new Map(items.map((f) => [f.id, f]));
    const chosen = ids.map((id) => inFolder.get(id)).filter(Boolean);
    if (!chosen.length) return res.status(404).json({ error: "Those files are not in the Drive folder any more. Refresh the list." });

    const stamp = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 16).replace(/[-:T]/g, "");
    res.status(200).set({ "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="shineone-ids-${stamp}.zip"`, "Cache-Control": "private, no-store", "X-Accel-Buffering": "no" });
    let closed = false;
    req.on("close", () => { closed = true; });
    const zip = new ZipWriter((b) => new Promise((resolve, reject) => {
        if (closed) return reject(new Error("client went away"));
        if (res.write(b)) resolve(); else res.once("drain", resolve);
    }));
    const skipped = [];
    let total = 0;
    try {
        for (const f of chosen) {
            if (f.isFolder) { skipped.push(`${f.name}: a folder (open it in Drive)`); continue; }
            if (total >= MAX_ZIP_BYTES) { skipped.push(`${f.name}: the ZIP reached 1 GB; download it separately`); continue; }
            const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 180000);
            try {
                const r = await fetch("https://drive.usercontent.google.com/download?" + new URLSearchParams({ id: f.id, export: "download", confirm: "t" }), { signal: ctl.signal, redirect: "follow" });
                const type = r.headers.get("content-type") || "";
                if (!r.ok || !r.body || /text\/html/i.test(type)) { skipped.push(`${f.name}: Drive did not give a file (Google Docs/Sheets, or not public)`); try { await r.body?.cancel(); } catch { /* ignore */ } continue; }
                total += await zip.add(f.name, r.body);
            } finally { clearTimeout(timer); }
        }
        if (skipped.length) await zip.add("_not-downloaded.txt", [Buffer.from("These were not downloaded:\r\n" + skipped.join("\r\n") + "\r\n")]);
        await zip.finish();
        res.end();
    } catch (e) {
        if (!closed) console.log("[shine] ids zip failed:", e && e.message);
        res.destroy();
    }
});


const MAX_ID_SEND_FILES = 10, MAX_ID_SEND_PEOPLE = 10, MAX_ID_SEND_BYTES = 20 * 1024 * 1024;
const ID_MIME_BY_EXT = {
    pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
    doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    txt: "text/plain", rtf: "application/rtf", zip: "application/zip", csv: "text/csv"
};
function idFileMime(file) {
    if (!file || file.isFolder || file.mimeType === "application/vnd.google-apps.folder") {
        const e = new Error("Folders cannot be sent as WhatsApp documents."); e.status = 400; throw e;
    }
    const raw = String(file.mimeType || "").trim();
    if (raw.startsWith("application/vnd.google-apps.") || /google docs|google sheets|google slides|google drawings/i.test(raw)) {
        const e = new Error((file.name || "This item") + " is a Google Workspace document. Download or export it as PDF first, then select the PDF."); e.status = 415; throw e;
    }
    if (raw.includes("/")) return raw;
    const ext = (String(file.name || "").match(/\\.([a-z0-9]{1,10})$/i) || [])[1];
    if (!ext) { const e = new Error((file.name || "This item") + " has no file extension and cannot be sent as a document."); e.status = 415; throw e; }
    return ID_MIME_BY_EXT[ext.toLowerCase()] || "application/octet-stream";
}

/** Send selected files to saved Stashr people. Each file/person pair is a separate, sequential tablet task. */
router.post("/shine/crm/ids/send", limiter, async (req, res) => {
    try {
        const fileIds = [...new Set((Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map(String))];
        const contactIds = [...new Set((Array.isArray(req.body && req.body.contactIds) ? req.body.contactIds : []).map(String))];
        if (!fileIds.length || fileIds.length > MAX_ID_SEND_FILES || fileIds.some((x) => !/^[a-zA-Z0-9_-]{10,100}$/.test(x))) {
            return res.status(400).json({ error: "Select between 1 and " + MAX_ID_SEND_FILES + " valid files." });
        }
        if (!contactIds.length || contactIds.length > MAX_ID_SEND_PEOPLE || contactIds.some((x) => !mongoose.isValidObjectId(x))) {
            return res.status(400).json({ error: "Choose between 1 and " + MAX_ID_SEND_PEOPLE + " saved Stashr people." });
        }
        if (fileIds.length * contactIds.length > 50) return res.status(400).json({ error: "A send can contain at most 50 file/person deliveries. Reduce the selection." });

        const config = await ShineIdConfig.findOne({ key: "shineone-ids" }).lean();
        if (!config || !config.folderId) return res.status(400).json({ error: "Set the Drive folder first." });
        const [driveItems, ShareContact] = await Promise.all([
            listPublicFolder(config.folderId, config.resourceKey),
            Promise.resolve(require("../utils/leadWhatsApp").ShareContact)
        ]);
        const inFolder = new Map(driveItems.map((file) => [file.id, file]));
        const chosen = fileIds.map((fileId) => inFolder.get(fileId));
        if (chosen.some((file) => !file)) return res.status(404).json({ error: "One or more selected files are no longer inside the configured Drive folder. Refresh the IDs list." });

        const contactRows = await ShareContact.find({ _id: { $in: contactIds } }).lean();
        const byId = new Map(contactRows.map((contact) => [String(contact._id), contact]));
        const contacts = contactIds.map((contactId) => byId.get(contactId));
        if (contacts.some((contact) => !contact)) return res.status(400).json({ error: "One or more saved recipients no longer exist. Refresh the recipient list." });

        const items = [];
        for (const file of chosen) {
            const mimeType = idFileMime(file);
            const size = Number(file.size) > 0 ? Number(file.size) : null;
            if (size !== null && size > MAX_ID_SEND_BYTES) return res.status(413).json({ error: file.name + " is over the 20 MB WhatsApp document limit." });
            for (const contact of contacts) {
                const phone = require("../utils/waSender").normalizePhone(contact.phone);
                if (!phone) return res.status(400).json({ error: (contact.name || contact.phone) + " does not have a valid saved mobile number." });
                items.push({
                    key: new mongoose.Types.ObjectId().toString(),
                    driveFileId: file.id,
                    fileName: String(file.name || "document").slice(0, 180),
                    mimeType, size, contactId: contact._id,
                    contactName: String(contact.name || "").slice(0, 80),
                    phone, status: "pending"
                });
            }
        }
        const batch = await ShineIdDelivery.create({ owner: req.rootUser._id, items, status: "queued" });
        await require("../utils/shineIdDelivery").tickOwner(req.rootUser._id).catch((error) => console.warn("[shine-ids] initial queue failed:", error.message));
        const delivery = await require("../utils/shineIdDelivery").get(req.rootUser._id, String(batch._id));
        return res.status(202).json({ delivery });
    } catch (error) {
        const status = Number.isInteger(error.status) ? error.status : 502;
        return res.status(status).json({ error: error.message || "Could not queue the selected documents." });
    }
});

router.get("/shine/crm/ids/deliveries", async (req, res) => {
    try {
        const deliveries = await require("../utils/shineIdDelivery").recent(req.rootUser._id, 5);
        res.set("Cache-Control", "private, no-store");
        return res.json({ deliveries });
    } catch (error) {
        return res.status(500).json({ error: "Could not load recent document deliveries." });
    }
});

router.get("/shine/crm/ids/deliveries/:id", async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: "Delivery not found." });
        const delivery = await require("../utils/shineIdDelivery").get(req.rootUser._id, req.params.id);
        if (!delivery) return res.status(404).json({ error: "Delivery not found." });
        res.set("Cache-Control", "private, no-store");
        return res.json({ delivery });
    } catch (error) {
        return res.status(500).json({ error: "Could not load delivery status." });
    }
});

router.get("/shine/crm/meta", (_req, res) => res.json({
    statusSuggestions: STATUS_SUGGESTIONS,
    notInterestedTtlDays: TTL_DAYS,
    isAdmin: true
}));

router.get("/shine/crm/summary", async (_req, res) => {
    const [total, active, archived, documents, templates, stages] = await Promise.all([
        Lead.countDocuments({}),
        Lead.countDocuments({ archived: { $ne: true } }),
        Lead.countDocuments({ archived: true }),
        SharedDocument.countDocuments({}),
        WhatsAppTemplate.countDocuments({}),
        Lead.aggregate([
            { $match: { archived: { $ne: true } } },
            { $group: { _id: { $ifNull: ["$status", "New"] }, count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } }
        ])
    ]);
    res.set("Cache-Control", "private, no-store");
    res.json({ total, active, archived, documents, templates, stages: stages.map((x) => ({ status: x._id || "New", count: x.count })) });
});

router.get("/shine/crm/origins", async (_req, res) => {
    const [rows, lists] = await Promise.all([
        Lead.aggregate([
            { $match: { archived: { $ne: true }, origin: { $nin: ["", null] } } },
            { $group: { _id: "$origin", count: { $sum: 1 }, sent: { $sum: { $cond: [{ $ne: [{ $ifNull: ["$whatsappSentAt", null] }, null] }, 1, 0] } } } },
            { $sort: { _id: 1 } }
        ]),
        LeadList.find({}).sort({ name: 1 }).lean()
    ]);
    const byName = new Map(rows.map((x) => [x._id, { name: x._id, count: x.count, sent: x.sent }]));
    for (const list of lists) if (!byName.has(list.name)) byName.set(list.name, { name: list.name, count: 0, sent: 0 });
    res.json({ origins: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)) });
});

router.get("/shine/crm/sources", async (_req, res) => {
    const sources = await LeadSource.find({}).sort({ createdAt: 1, _id: 1 }).lean();
    res.json({ sources: sources.map((s) => ({
        id: asId(s._id), kind: s.kind || "sheet", label: s.label || "", sheetId: s.sheetId,
        gid: s.gid || "0", url: s.url || "", enabled: s.enabled !== false,
        lastSyncedAt: s.lastSyncedAt || null, lastCheckedAt: s.lastCheckedAt || null,
        lastError: s.lastError || "", createdAt: s.createdAt
    })) });
});

router.get("/shine/crm/leads", async (req, res) => {
    const page = pageNumber(req.query.page, 1, 1000000);
    const limit = pageNumber(req.query.limit, 10, 100);
    const archived = req.query.archived === "true";
    const clauses = [archived ? { archived: true } : { archived: { $ne: true } }];
    const status = clean(req.query.status, 200);
    const origin = clean(req.query.origin, 120);
    const sourceId = clean(req.query.sourceId, 40);
    const search = clean(req.query.search, 120);
    const ad = clean(req.query.ad, 120);
    const banners = await bannerMap();
    // "ads": from any ad; "none": from no ad (imported lists); otherwise your name for one ad (several banners may share it).
    if (ad === "ads") clauses.push({ banner: { $nin: ["", null] } });
    else if (ad === "none") clauses.push({ banner: { $in: ["", null] } });
    else if (ad && ad !== "all") clauses.push({ banner: { $in: [...banners.values()].filter((b) => adName(b) === ad).map((b) => b.key) } });
    if (status && status.toLowerCase() !== "all") clauses.push(NEW_STATUS.test(status) ? { status: { $regex: NEW_STATUS } } : { status });
    if (origin && origin.toLowerCase() !== "all") clauses.push({ origin });
    if (sourceId && sourceId.toLowerCase() !== "all") {
        if (!mongoose.Types.ObjectId.isValid(sourceId)) return res.status(400).json({ error: "Unknown lead list." });
        clauses.push({ sourceIds: new mongoose.Types.ObjectId(sourceId) });
    }
    if (search) {
        const re = new RegExp(escapeRegex(search), "i");
        const digits = search.replace(/\D/g, "");
        const or = [{ name: re }, { status: re }, { notes: re }, { info: re }, { requirement: re }, { email: re }, { address: re }];
        if (digits.length >= 3) or.push({ phone: new RegExp(escapeRegex(digits)) });
        clauses.push({ $or: or });
    }
    const filter = { $and: clauses };
    const [total, leads, grouped, whatsappSent, adRows] = await Promise.all([
        Lead.countDocuments(filter),
        Lead.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        Lead.aggregate([
            { $match: archived ? { archived: true } : { archived: { $ne: true } } },
            { $group: { _id: { $ifNull: ["$status", "New"] }, count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } }
        ]),
        Lead.countDocuments({ ...(archived ? { archived: true } : { archived: { $ne: true } }), whatsappSentAt: { $ne: null } }),
        Lead.aggregate([{ $match: { ...(archived ? { archived: true } : { archived: { $ne: true } }), ...(origin && origin.toLowerCase() !== "all" ? { origin } : {}), banner: { $nin: ["", null] } } }, { $group: { _id: "$banner", count: { $sum: 1 } } }])
    ]);
    const ads = new Map();
    for (const row of adRows) { const label = adName(banners.get(row._id)); if (label) ads.set(label, (ads.get(label) || 0) + row.count); }
    res.set("Cache-Control", "private, no-store");
    res.json({
        ads: [...ads].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
        leads: leads.map((l) => serializeLead(l, banners)), page, limit, total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        stageCounts: grouped.map((x) => ({ stage: x._id || "New", count: x.count })),
        whatsappSent
    });
});

async function manualSourceFor(userId) {
    let source = await LeadSource.findOne({ kind: "manual" }).sort({ createdAt: 1, _id: 1 });
    if (!source) source = await LeadSource.findOneAndUpdate(
        { ownerId: userId, sheetId: "manual", gid: "0" },
        { $setOnInsert: { ownerId: userId, sheetId: "manual", gid: "0", kind: "manual", label: "My contacts", url: "" } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    return source;
}
async function ensureList(name, userId) {
    const label = clean(name, 80).replace(/\s+/g, " ");
    if (!label) return "";
    const key = label.toLowerCase();
    const list = await LeadList.findOneAndUpdate({ key }, { $setOnInsert: { name: label, key, createdBy: userId } }, { upsert: true, new: true, setDefaultsOnInsert: true });
    return list.name;
}

router.post("/shine/crm/leads", limiter, async (req, res) => {
    const body = req.body || {};
    const phone = normalizePhone(body.phone);
    if (!phone) return res.status(400).json({ error: "Enter a valid 10-digit Indian mobile number." });
    if (await Lead.exists({ phone })) return res.status(409).json({ error: "A lead with this mobile number already exists." });
    const source = await manualSourceFor(req.rootUser._id);
    const origin = clean(body.origin, 80) ? await ensureList(body.origin, req.rootUser._id) : "My contacts";
    const status = clean(body.status, 200) || "New";
    const lead = await Lead.create({
        ownerId: req.rootUser._id, phone, name: clean(body.name, 120),
        alternatePhones: Array.isArray(body.alternatePhones) ? body.alternatePhones.map(normalizePhone).filter(Boolean).slice(0, 5) : [],
        email: clean(body.email, 200), category: clean(body.category, 80), status,
        requirement: clean(body.requirement, 2000), address: clean(body.address, 500),
        budget: clean(body.budget, 100), notes: clean(body.notes, 4000), info: clean(body.info, 2000),
        plotInFarukhNagar: clean(body.plotInFarukhNagar, 120),
        sourceIds: [source._id], origin, originId: source._id, sheetDate: new Date(),
        ...(/not\s*int[e]?rest/i.test(status) ? { notInterestedAt: new Date() } : {})
    });
    res.status(201).json({ lead: serializeLead(lead, await bannerMap()) });
});

router.post("/shine/crm/leads/import", limiter, async (req, res) => {
    const contacts = Array.isArray(req.body && req.body.contacts) ? req.body.contacts.slice(0, 2000) : [];
    if (!contacts.length) return res.status(400).json({ error: "Add at least one contact to import." });
    const origin = await ensureList(clean(req.body && req.body.list, 80) || "Imported leads", req.rootUser._id);
    const sheetId = "import:" + origin.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    const source = await LeadSource.findOneAndUpdate(
        { ownerId: req.rootUser._id, sheetId, gid: "0" },
        { $setOnInsert: { ownerId: req.rootUser._id, kind: "import", label: origin, url: "", enabled: true } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    let added = 0, existing = 0, invalid = 0;
    const ops = [];
    for (const contact of contacts) {
        const phone = normalizePhone(contact && contact.phone);
        if (!phone) { invalid++; continue; }
        if (await Lead.exists({ phone })) { existing++; continue; }
        const status = clean(contact.status, 200);
        ops.push({ insertOne: { document: {
            ownerId: req.rootUser._id, phone, name: clean(contact.name, 120),
            category: clean(contact.category, 80), status, notes: clean(contact.notes, 4000),
            requirement: clean(contact.requirement, 2000), address: clean(contact.address, 500),
            budget: clean(contact.budget, 100), email: clean(contact.email, 200),
            sourceIds: [source._id], origin, originId: source._id, sheetDate: new Date(),
            ...(/not\s*int[e]?rest/i.test(status) ? { notInterestedAt: new Date() } : {})
        } } });
    }
    for (let i = 0; i < ops.length; i += 500) {
        const result = await Lead.bulkWrite(ops.slice(i, i + 500), { ordered: false });
        added += result.insertedCount || 0;
    }
    res.status(201).json({ added, existing, invalid, origin });
});

router.patch("/shine/crm/leads/:id", limiter, async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: "Lead not found." });
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ error: "Lead not found." });
    const body = req.body || {};
    const limits = { name: 120, category: 80, requirement: 2000, address: 500, budget: 100, notes: 4000, email: 200, info: 2000, plotInFarukhNagar: 120 };
    for (const [key, max] of Object.entries(limits)) if (Object.prototype.hasOwnProperty.call(body, key)) lead[key] = clean(body[key], max);
    if (Object.prototype.hasOwnProperty.call(body, "phone")) {
        const phone = normalizePhone(body.phone);
        if (!phone) return res.status(400).json({ error: "Enter a valid 10-digit Indian mobile number." });
        if (phone !== lead.phone) {
            if (await Lead.exists({ _id: { $ne: lead._id }, phone })) return res.status(409).json({ error: "Another lead already has this number." });
            if (lead.phone && !lead.alternatePhones.includes(lead.phone)) lead.alternatePhones.push(lead.phone);
            lead.alternatePhones = lead.alternatePhones.filter((x) => x !== phone);
            lead.phone = phone;
        }
    }
    if (Object.prototype.hasOwnProperty.call(body, "status")) {
        const next = clean(body.status, 200);
        if (next !== lead.status) {
            lead.status = next;
            lead.statusUpdatedAt = new Date();
            lead.notInterestedAt = /not\s*int[e]?rest/i.test(next) ? (lead.notInterestedAt || new Date()) : null;
        }
    }
    if (Object.prototype.hasOwnProperty.call(body, "archived")) {
        if (typeof body.archived !== "boolean") return res.status(400).json({ error: "archived must be true or false." });
        lead.archived = body.archived;
    }
    if (Object.prototype.hasOwnProperty.call(body, "plotInFarukhNagar")) lead.plotManual = body.plotInFarukhNagar !== null;
    if (Object.prototype.hasOwnProperty.call(body, "whatsappSent")) {
        if (typeof body.whatsappSent !== "boolean") return res.status(400).json({ error: "whatsappSent must be true or false." });
        if (body.whatsappSent) {
            lead.whatsappSentAt = new Date();
            const tid = mongoose.Types.ObjectId.isValid(body.whatsappTemplateId) ? body.whatsappTemplateId : null;
            lead.whatsappTemplateId = tid;
            const template = tid ? await WhatsAppTemplate.findById(tid).select("name").lean() : null;
            lead.whatsappHistory.push({
                at: lead.whatsappSentAt, templateName: template ? template.name : clean(body.whatsappTemplateName, 80),
                byName: clean(req.rootUser.name || req.rootUser.email, 80)
            });
            if (lead.whatsappHistory.length > 50) lead.whatsappHistory.splice(0, lead.whatsappHistory.length - 50);
        } else {
            lead.whatsappSentAt = null;
            lead.whatsappTemplateId = null;
            if (lead.whatsappHistory.length) lead.whatsappHistory.pop();
        }
    }
    lead.updatedById = mongoose.Types.ObjectId.isValid(req.rootUser._id) ? req.rootUser._id : null;
    lead.updatedByName = clean(req.rootUser.name || req.rootUser.email, 80);
    lead.editedAt = new Date();
    try { await lead.save(); }
    catch (error) {
        if (error && error.code === 11000) return res.status(409).json({ error: "Another lead already has this number." });
        throw error;
    }
    res.json({ lead: serializeLead(lead, await bannerMap()) });
});

router.delete("/shine/crm/leads/:id", limiter, async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: "Lead not found." });
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ error: "Lead not found." });
    await LeadTombstone.updateOne({ ownerId: lead.ownerId, phone: lead.phone }, { $set: { deletedAt: new Date() } }, { upsert: true });
    await Lead.deleteOne({ _id: lead._id });
    res.status(204).send();
});

router.post("/shine/crm/lists", limiter, async (req, res) => {
    const name = clean(req.body && req.body.name, 80).replace(/\s+/g, " ");
    if (!name) return res.status(400).json({ error: "Enter a list name." });
    const key = name.toLowerCase();
    const list = await LeadList.findOneAndUpdate({ key }, { $setOnInsert: { name, key, createdBy: req.rootUser._id } }, { upsert: true, new: true, setDefaultsOnInsert: true });
    res.status(201).json({ name: list.name });
});

router.post("/shine/crm/origins/rename", limiter, async (req, res) => {
    const from = clean(req.body && req.body.from, 120);
    const to = clean(req.body && req.body.to, 80);
    if (!from || !to) return res.status(400).json({ error: "Enter both the old and new list names." });
    if (from.toLowerCase() === to.toLowerCase()) return res.json({ renamed: 0, from, to });
    const result = await Lead.updateMany({ origin: from }, { $set: { origin: to } });
    await LeadSource.updateMany({ label: from }, { $set: { label: to } });
    const oldList = await LeadList.findOne({ key: from.toLowerCase() });
    if (oldList) {
        if (await LeadList.exists({ key: to.toLowerCase() })) await LeadList.deleteOne({ _id: oldList._id });
        else await LeadList.updateOne({ _id: oldList._id }, { $set: { name: to, key: to.toLowerCase() } });
    }
    res.json({ renamed: result.modifiedCount || 0, from, to });
});

router.patch("/shine/crm/sources/:id", limiter, async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: "Source not found." });
    const source = await LeadSource.findById(req.params.id);
    if (!source) return res.status(404).json({ error: "Source not found." });
    if (typeof req.body.enabled === "boolean") source.enabled = req.body.enabled;
    if (typeof req.body.label === "string") {
        const old = source.label;
        source.label = clean(req.body.label, 80);
        if (old && source.label && old !== source.label) await Lead.updateMany({ originId: source._id }, { $set: { origin: source.label } });
    }
    await source.save();
    res.json({ source: { id: asId(source._id), kind: source.kind, label: source.label, enabled: source.enabled, lastSyncedAt: source.lastSyncedAt || null, lastError: source.lastError || "" } });
});
router.delete("/shine/crm/sources/:id", limiter, async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: "Source not found." });
    const source = await LeadSource.findById(req.params.id);
    if (!source || source.kind === "manual") return res.status(404).json({ error: "Source not found." });
    await Lead.updateMany({ sourceIds: source._id }, { $pull: { sourceIds: source._id } });
    await source.deleteOne();
    res.status(204).send();
});

router.get("/shine/crm/templates", async (_req, res) => {
    const rows = await WhatsAppTemplate.find({}).sort({ createdAt: 1, _id: 1 }).lean();
    res.json({ templates: rows.map(serializeTemplate) });
});
router.post("/shine/crm/templates", limiter, async (req, res) => {
    const name = clean(req.body && req.body.name, 80);
    const text = clean(req.body && req.body.text, 2000);
    const imageUrl = clean(req.body && req.body.imageUrl, 2000);
    const sheets = Array.isArray(req.body && req.body.sheets) ? req.body.sheets.map((x) => clean(x, 80)).filter(Boolean) : [];
    if (!name || (!text && !imageUrl)) return res.status(400).json({ error: "Add a template name and a message or image URL." });
    if (imageUrl && !/^https:\/\//i.test(imageUrl)) return res.status(400).json({ error: "Use an HTTPS image URL." });
    const doc = await WhatsAppTemplate.create({ name, text, imageUrl, sheets, createdBy: req.rootUser._id });
    res.status(201).json({ template: serializeTemplate(doc) });
});
router.patch("/shine/crm/templates/:id", limiter, async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: "Template not found." });
    const doc = await WhatsAppTemplate.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: "Template not found." });
    if (typeof req.body.name === "string") doc.name = clean(req.body.name, 80);
    if (typeof req.body.text === "string") doc.text = clean(req.body.text, 2000);
    if (typeof req.body.imageUrl === "string") {
        const imageUrl = clean(req.body.imageUrl, 2000);
        if (imageUrl && !/^https:\/\//i.test(imageUrl)) return res.status(400).json({ error: "Use an HTTPS image URL." });
        doc.imageUrl = imageUrl;
    }
    if (Array.isArray(req.body.sheets)) doc.sheets = req.body.sheets.map((x) => clean(x, 80)).filter(Boolean);
    if (!doc.name || (!doc.text && !doc.imageUrl)) return res.status(400).json({ error: "A template needs a name and message or image." });
    await doc.save();
    res.json({ template: serializeTemplate(doc) });
});
router.delete("/shine/crm/templates/:id", limiter, async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: "Template not found." });
    await WhatsAppTemplate.deleteOne({ _id: req.params.id });
    res.status(204).send();
});

router.get("/shine/crm/documents", async (req, res) => {
    const page = pageNumber(req.query.page, 1, 1000000);
    const limit = pageNumber(req.query.limit, 50, 100);
    const search = clean(req.query.search, 120);
    const filter = {};
    if (search) {
        const re = new RegExp(escapeRegex(search), "i");
        filter.$or = [{ title: re }, { fileName: re }, { createdByName: re }];
    }
    const [total, docs] = await Promise.all([
        SharedDocument.countDocuments(filter),
        SharedDocument.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean()
    ]);
    res.set("Cache-Control", "private, no-store");
    res.json({ documents: docs.map(serializeDocument), page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) });
});
router.post("/shine/crm/documents", limiter, async (req, res) => {
    const title = clean(req.body && req.body.title, 120);
    const url = clean(req.body && req.body.url, 2000);
    if (!title || !/^https:\/\//i.test(url)) return res.status(400).json({ error: "Add a title and a valid HTTPS document link." });
    const kind = /drive\.google\.com|docs\.google\.com/i.test(url) ? "link" : "file";
    const doc = await SharedDocument.create({
        title, kind, url, fileName: clean(req.body && req.body.fileName, 240),
        createdBy: req.rootUser._id, createdByName: clean(req.rootUser.name || req.rootUser.email, 80)
    });
    res.status(201).json({ document: serializeDocument(doc) });
});
router.delete("/shine/crm/documents/:id", limiter, async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: "Document not found." });
    // Delete only the shared-library database row, never the external Cloudinary/Drive asset.
    const result = await SharedDocument.deleteOne({ _id: req.params.id });
    if (!result.deletedCount) return res.status(404).json({ error: "Document not found." });
    res.status(204).send();
});

router.get("/shine/crm/sms-summary", async (_req, res) => {
    const rows = await Lead.aggregate([
        { $group: {
            _id: "$origin",
            sent: { $sum: { $cond: [{ $in: ["$smsState", ["sent", "delivered"]] }, 1, 0] } },
            failed: { $sum: { $cond: [{ $eq: ["$smsState", "failed"] }, 1, 0] } },
            left: { $sum: { $cond: [{ $in: [{ $ifNull: ["$smsState", ""] }, ["", "pending", "queued"]] }, 1, 0] } }
        } },
        { $sort: { _id: 1 } }
    ]);
    res.json({ sheets: rows.map((x) => ({ name: x._id || "Unassigned", sent: x.sent, failed: x.failed, left: x.left })) });
});

module.exports = router;

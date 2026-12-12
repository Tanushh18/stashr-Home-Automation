/**
 * Connected Google Sheets (LeadSource kind "sheet", e.g. the Meta lead-form sheet) -> ShineOne leads, in Stashr's own database.
 * Every SYNC_MS one server reads each sheet: every tab when the source's gid is "all", else that one tab. Only new phone numbers
 * become leads: a number that is already a lead (in any list) or that was deleted (a tombstone) is left alone, so a lead that sits in
 * two tabs, or in the sheet and another list, is added once. Nothing is ever changed or removed here.
 */
const Lead = require("../models/Lead");
const LeadSource = require("../models/LeadSource");
const LeadTombstone = require("../models/LeadTombstone");
const LeadBanner = require("../models/LeadBanner");

const SYNC_MS = 5 * 60 * 1000;

function normalizePhone(raw) {
    let d = String(raw || "").replace(/\D/g, "");
    if (d.length === 14 && d.startsWith("0091")) d = d.slice(4);
    if (d.length === 13 && d.startsWith("091")) d = d.slice(3);
    if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
    if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    if (!/^[6-9]\d{9}$/.test(d) || /^(\d)\1{9}$/.test(d)) return null;
    return "+91" + d;
}

/** RFC-4180 CSV (quoted fields, commas and new lines inside quotes). -> rows of cells */
function parseCsv(text) {
    const rows = []; let row = []; let cell = ""; let q = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (q) {
            if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
            else cell += ch;
        } else if (ch === '"') q = true;
        else if (ch === ",") { row.push(cell); cell = ""; }
        else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
        else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim()));
}

/** The first column matching the most specific pattern (patterns in order: "full_name" before any "…name" like "ad_name"). */
const col = (header, ...res) => { for (const re of res) { const i = header.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };

const tidy = (v) => String(v || "").replace(/\s+/g, " ").replace(/[\s\-–—_]+$/, "").trim();
/** The ad banner a row came from: "Banner-01" under Sale is not "Banner-01" under Construction. null without an ad name. */
function bannerOf(adName, adset, form, adId) {
    const name = tidy(adName).slice(0, 80);
    if (!name) return null;
    const segment = tidy(tidy(adset || form).replace(/[\s\-–—_]*\d+$/, "")).slice(0, 60);
    return { key: `${segment}|${name}`.toLowerCase(), segment, adName: name, adId: String(adId || "").trim().slice(0, 60) };
}

/** One tab's rows -> leads: { phone, name, plot, category, sheetDate, banner } (rows without a valid phone are skipped). */
function leadsFromCsv(csv) {
    const rows = parseCsv(csv);
    if (rows.length < 2) return [];
    const header = rows[0].map((h) => String(h).trim().toLowerCase());
    const phone = col(header, /^phone(_number)?$/, /phone|mobile|contact|whatsapp/);
    if (phone < 0) return [];
    const name = col(header, /^full_?name$/, /^name$/, /^(first|customer|lead|your)_?name$/, /(?<!ad|adset|campaign|form)_?name$/);
    const plot = col(header, /plot/);
    const form = col(header, /^form_name$/, /^adset_name$/, /^category$/);
    const ad = col(header, /^ad_name$/, /^banner(_name)?$/), adset = col(header, /^adset_name$/), formName = col(header, /^form_name$/), adId = col(header, /^ad_id$/);
    const created = col(header, /^created_time$/, /created|date|timestamp/);
    const out = [];
    for (const r of rows.slice(1)) {
        const p = normalizePhone(r[phone]);
        if (!p) continue;
        const when = created >= 0 ? new Date(r[created]) : null;
        out.push({
            phone: p,
            name: name >= 0 ? String(r[name] || "").normalize("NFKC").trim().slice(0, 120) : "",
            plot: plot >= 0 ? String(r[plot] || "").trim().slice(0, 120) : "",
            category: form >= 0 ? String(r[form] || "").replace(/[-_ ]*\d+$/, "").trim().slice(0, 60) : "",
            sheetDate: when && !isNaN(when) ? when : new Date(),
            banner: ad >= 0 ? bannerOf(r[ad], adset >= 0 ? r[adset] : "", formName >= 0 ? r[formName] : "", adId >= 0 ? r[adId] : "") : null
        });
    }
    return out;
}

async function sheetTabs(sheetId) {
    const res = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/htmlview`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`Google Sheet returned HTTP ${res.status} (is it shared as "Anyone with the link"?)`);
    const html = await res.text();
    const tabs = [];
    const re = /\{name:\s*"((?:[^"\\]|\\.)*)",\s*pageUrl:\s*"[^"]*?gid(?:=|\\x3d)(\d+)/g;
    let m;
    while ((m = re.exec(html))) if (!tabs.includes(m[2])) tabs.push(m[2]);
    return tabs.length ? tabs : ["0"];
}

async function tabCsv(sheetId, gid) {
    const res = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${encodeURIComponent(gid)}`, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`Tab ${gid}: HTTP ${res.status}`);
    return res.text();
}

/** One source: every tab read, new numbers added. -> { added, seen } */
async function syncSource(source) {
    const gids = source.gid === "all" ? await sheetTabs(source.sheetId) : [source.gid || "0"];
    const rows = [];
    for (const g of gids) rows.push(...leadsFromCsv(await tabCsv(source.sheetId, g)));
    // The list name these leads already carry (e.g. "Meta Sheet"), so new ones land in the same list.
    const prior = await Lead.findOne({ $or: [{ originId: source._id }, { sourceIds: source._id }], origin: { $ne: "" } }).select("origin").lean();
    const origin = (prior && prior.origin) || source.label || "Google Sheet";
    const phones = [...new Set(rows.map((r) => r.phone))];
    const known = new Set((await Lead.find({ phone: { $in: phones } }).select("phone").lean()).map((x) => x.phone));
    const gone = new Set((await LeadTombstone.find({ phone: { $in: phones } }).select("phone").lean()).map((x) => x.phone));
    let added = 0;
    const seen = new Set();
    for (const r of rows) {
        if (known.has(r.phone) || gone.has(r.phone) || seen.has(r.phone)) continue;
        seen.add(r.phone);
        const res = await Lead.updateOne({ ownerId: source.ownerId, phone: r.phone }, {
            $setOnInsert: { ownerId: source.ownerId, phone: r.phone, name: r.name, plotInFarukhNagar: r.plot, category: r.category, status: "",
                sourceIds: [source._id], origin, originId: source._id, sheetDate: r.sheetDate, archived: false, banner: r.banner ? r.banner.key : "" }
        }, { upsert: true });
        added += res.upsertedCount || 0;
    }
    await noteBanners(rows);
    await LeadSource.updateOne({ _id: source._id }, { $set: { lastCheckedAt: new Date(), lastError: "", ...(added ? { lastSyncedAt: new Date() } : {}) } });
    return { added, seen: rows.length };
}

/** Every banner seen is listed (a new one by itself), and leads that have none yet get the one they first came from. */
async function noteBanners(rows) {
    const banners = new Map(), first = new Map();
    for (const r of rows) {
        if (!r.banner) continue;
        const b = banners.get(r.banner.key) || { ...r.banner, ids: new Set() };
        if (r.banner.adId) b.ids.add(r.banner.adId);
        banners.set(r.banner.key, b);
        const had = first.get(r.phone);
        if (!had || r.sheetDate < had.at) first.set(r.phone, { key: r.banner.key, at: r.sheetDate });
    }
    for (const b of banners.values()) {
        await LeadBanner.updateOne({ key: b.key }, { $setOnInsert: { key: b.key, segment: b.segment, adName: b.adName }, $set: { lastSeenAt: new Date() }, $addToSet: { adIds: { $each: [...b.ids] } } }, { upsert: true });
    }
    if (first.size) await Lead.bulkWrite([...first].map(([phone, v]) => ({ updateMany: { filter: { phone, banner: { $in: [null, ""] } }, update: { $set: { banner: v.key } }, timestamps: false } })), { ordered: false });
}

async function syncAll() {
    const sources = await LeadSource.find({ kind: "sheet", enabled: { $ne: false }, sheetId: { $nin: ["", "manual"] } }).lean();
    const out = [];
    for (const s of sources) {
        try {
            const r = await syncSource(s);
            if (r.added) console.log(`[leads] sheet ${s.sheetId}: ${r.added} new lead(s) of ${r.seen} rows`);
            out.push(r);
        } catch (e) {
            await LeadSource.updateOne({ _id: s._id }, { $set: { lastCheckedAt: new Date(), lastError: String(e.message || e).slice(0, 300) } }).catch(() => {});
        }
    }
    return out;
}

let timer = null;
function start() {
    if (timer || process.env.LEAD_SHEET_SYNC === "off") return;
    const tick = async () => {
        try {
            // One server per 5-minute slot does the work (they share the database).
            if (!await require("./homeAutomation").claim(`lead-sheets:${Math.floor(Date.now() / SYNC_MS)}`)) return;
            await syncAll();
        } catch (e) { console.log("[leads] sheet sync failed:", e.message); }
    };
    timer = setInterval(tick, SYNC_MS);
    setTimeout(tick, 20000);
}

module.exports = { bannerOf, start, syncAll, syncSource, leadsFromCsv, parseCsv, normalizePhone };

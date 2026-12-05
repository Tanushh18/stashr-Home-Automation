/**
 * Vehicles: checking the fields, the state of each paper (expired / expiring soon / fine) and the once-a-day Telegram note of
 * papers that are about to run out. Nothing here logs a registration, chassis, engine or policy number.
 */
const Vehicle = require("../models/vehicle");
const { sealJSONWithKey, unsealJSONWithKey } = require("../models/EncDecManager");
const { ist, isDay, daysBetween, minutesIST } = require("./bills");

const NOTIFY_FROM_MINUTE = 9 * 60;                    // from 09:00 India time, like the bills note
const SOON_DAYS = 30;                                 // a paper is "expiring soon" this many days ahead
const STEPS = [30, 15, 7, 3, 1, 0];                   // Telegram reminds once at each of these days before the expiry, and once when it ran out
const KINDS = ["car", "bike", "scooter", "ev", "truck", "other"];
const FUELS = ["petrol", "diesel", "cng", "electric", "hybrid", "other", ""];
const DOC_TYPES = {
    insurance: "Insurance", puc: "PUC (pollution)", rc: "RC (registration)", fitness: "Fitness certificate", permit: "Permit",
    road_tax: "Road tax", service: "Next service", licence: "Driving licence", fastag: "FASTag", warranty: "Warranty", other: "Other"
};

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const has = (b, k) => Object.prototype.hasOwnProperty.call(b, k);

/** A vehicle's fields for create (full) or update (partial). Sensitive ones come back under `secret`. */
function cleanVehicle(b, { partial = false } = {}) {
    b = b || {};
    const out = {}, secret = {};
    if (!partial || has(b, "name")) { out.name = clean(b.name, 60); if (!out.name) throw err("Give the vehicle a name."); }
    if (has(b, "kind")) { if (!KINDS.includes(b.kind)) throw err("Pick the kind of vehicle."); out.kind = b.kind; }
    if (has(b, "fuel")) { if (!FUELS.includes(b.fuel || "")) throw err("Pick the fuel."); out.fuel = b.fuel || ""; }
    if (has(b, "year")) {
        if (b.year === "" || b.year === null) out.year = null;
        else { const y = Number(b.year); if (!Number.isInteger(y) || y < 1950 || y > 2100) throw err("Enter the year as 4 digits."); out.year = y; }
    }
    if (has(b, "regNo")) secret.regNo = clean(b.regNo, 20).toUpperCase();
    for (const [k, n] of [["makeModel", 60], ["chassis", 40], ["engine", 40], ["notes", 300]]) if (has(b, k)) secret[k] = clean(b[k], n);
    return { out, secret };
}

/** A paper's fields for create (full) or update (partial). */
function cleanDoc(b, { partial = false } = {}) {
    b = b || {};
    const out = {}, secret = {};
    if (!partial || has(b, "type")) { if (!DOC_TYPES[b.type]) throw err("Pick which paper it is."); out.type = b.type; }
    if (has(b, "label")) out.label = clean(b.label, 60);
    for (const k of ["issuedOn", "expiresOn"]) if (has(b, k)) { if (b[k] && !isDay(b[k])) throw err(k === "issuedOn" ? "The issue date is not a valid date." : "The expiry date is not a valid date."); out[k] = b[k] || ""; }
    if (out.issuedOn && out.expiresOn && out.issuedOn > out.expiresOn) throw err("The expiry date cannot be before the issue date.");
    for (const [k, n] of [["number", 60], ["provider", 60], ["notes", 300]]) if (has(b, k)) secret[k] = clean(b[k], n);
    return { out, secret };
}

const open = (key, enc) => { if (!enc) return {}; try { return unsealJSONWithKey(key, enc) || {}; } catch (e) { return { broken: true }; } };
const seal = (key, obj) => sealJSONWithKey(key, obj);
/** The sealed blob with `changes` merged in. */
const reseal = (key, enc, changes) => seal(key, { ...open(key, enc), ...changes });

/** expired | today | soon (within SOON_DAYS) | ok | none (no expiry), and how many days are left. */
function docState(doc, today, soon = SOON_DAYS) {
    if (!doc.expiresOn) return { state: "none", days: null };
    const d = daysBetween(today, doc.expiresOn);
    return { state: d < 0 ? "expired" : d === 0 ? "today" : d <= soon ? "soon" : "ok", days: d };
}

const RANK = { expired: 0, today: 1, soon: 2, ok: 3, none: 4 };
const docName = (d) => d.label || DOC_TYPES[d.type] || "Paper";

function publicDoc(d, key, today) {
    const s = open(key, d.enc), st = docState(d, today);
    return { id: String(d._id), type: d.type, typeName: DOC_TYPES[d.type], label: d.label || "", name: docName(d), issuedOn: d.issuedOn || "", expiresOn: d.expiresOn || "",
        number: s.number || "", provider: s.provider || "", notes: s.notes || "", state: st.state, daysLeft: st.days };
}

/** What the website gets. Papers come soonest-to-run-out first; the vehicle carries its worst state. */
function publicVehicle(v, key, today) {
    const s = open(key, v.enc);
    const docs = (v.docs || []).map((d) => publicDoc(d, key, today))
        .sort((a, b) => RANK[a.state] - RANK[b.state] || (a.expiresOn || "9999").localeCompare(b.expiresOn || "9999") || a.name.localeCompare(b.name));
    const worst = docs.length ? docs[0].state : "none";
    return { id: String(v._id), name: v.name, kind: v.kind, fuel: v.fuel || "", year: v.year ?? null, regNo: s.regNo || "", makeModel: s.makeModel || "",
        chassis: s.chassis || "", engine: s.engine || "", notes: s.notes || "", docs, state: worst,
        attention: docs.filter((d) => d.state === "expired" || d.state === "today" || d.state === "soon").length };
}

/** The reminder step a paper is at today ("30", "7", "0", "over"), or "" when no reminder is due. */
function stepOf(doc, today) {
    if (!doc.expiresOn) return "";
    const d = daysBetween(today, doc.expiresOn);
    if (d < 0) return "over";
    const step = STEPS.find((s) => d <= s && (STEPS[STEPS.indexOf(s) + 1] === undefined || d > STEPS[STEPS.indexOf(s) + 1]));
    return step === undefined ? "" : String(step);
}

const esc = (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** One line per paper for the Telegram note. Never has a registration or policy number. */
function noteText(items, today) {
    const lines = items.map(({ vehicle, doc }) => {
        const d = daysBetween(today, doc.expiresOn);
        const when = d < 0 ? `expired ${-d} day${d === -1 ? "" : "s"} ago` : d === 0 ? "expires today" : d === 1 ? "expires tomorrow" : `expires in ${d} days`;
        return `• ${esc(vehicle.name)}: ${esc(docName(doc))} ${when} (${doc.expiresOn})`;
    });
    return `🚗 <b>STASHR VEHICLES</b>\n${lines.join("\n")}`;
}

/**
 * Once a day (from 09:00 India time) sends each owner one Telegram note of the papers that reached a new reminder step
 * (30/15/7/3/1/0 days before, and once when expired). `send(owner, text)` is injected. Returns how many owners were told.
 */
async function dailyNote({ now = Date.now(), send } = {}) {
    if (minutesIST(now) < NOTIFY_FROM_MINUTE) return 0;
    const today = ist(now);
    const horizon = ist(Date.parse(`${today}T00:00:00Z`) + (STEPS[0] + 1) * 86400000);
    const vehicles = await Vehicle.find({ docs: { $elemMatch: { expiresOn: { $ne: "", $lte: horizon } } } }).lean();
    const byOwner = new Map();
    for (const v of vehicles) for (const d of v.docs || []) {
        const step = stepOf(d, today);
        if (!step || (d.notified || []).includes(step)) continue;
        // claim first (a second server or a second minute cannot repeat it), then send
        const r = await Vehicle.updateOne({ _id: v._id, docs: { $elemMatch: { _id: d._id, notified: { $ne: step } } } }, { $addToSet: { "docs.$.notified": step } });
        if (!r.modifiedCount) continue;
        const k = String(v.owner);
        if (!byOwner.has(k)) byOwner.set(k, { owner: v.owner, items: [] });
        byOwner.get(k).items.push({ vehicle: v, doc: d, step });
    }
    let told = 0;
    for (const { owner, items } of byOwner.values()) {
        items.sort((a, b) => a.doc.expiresOn.localeCompare(b.doc.expiresOn));
        let ok = false;
        try { ok = await send(owner, noteText(items, today)); } catch (e) { console.log("[vehicles] telegram note failed:", e && e.message); }
        if (ok) told++;
        else for (const it of items) await Vehicle.updateOne({ _id: it.vehicle._id, "docs._id": it.doc._id }, { $pull: { "docs.$.notified": it.step } });
    }
    return told;
}

module.exports = { DOC_TYPES, KINDS, FUELS, STEPS, SOON_DAYS, cleanVehicle, cleanDoc, open, seal, reseal, docState, publicDoc, publicVehicle, stepOf, noteText, dailyNote };

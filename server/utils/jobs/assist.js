/*
 * Help from you for a step only you may do: an emailed code or a CAPTCHA on a company form. The tablet sends a picture of its form,
 * you tap and type on that picture on the Jobs page, and the tablet does the same taps. Nothing is solved or guessed here; what you
 * type is handed to the tablet once and not kept or logged.
 */
const JobAssist = require("../../models/jobAssist");
const JobAutopilotSettings = require("../../models/jobAutopilotSettings");

const TYPES = ["tap", "type", "key", "scroll", "done", "skip"];
const KEYS = ["enter", "delete"];
const unit = (v) => Math.min(1, Math.max(0, Number(v) || 0));

/** One thing you did on the page, checked. -> the action, or null. */
function action(a) {
    const type = String((a && a.type) || "");
    if (!TYPES.includes(type)) return null;
    if (type === "tap") return { type, x: unit(a.x), y: unit(a.y) };
    if (type === "type") { const text = String(a.text || "").slice(0, 200); return text ? { type, text } : null; }
    if (type === "key") return KEYS.includes(a.key) ? { type, key: a.key } : null;
    if (type === "scroll") return { type, y: a.y < 0 ? -1 : 1 };
    return { type };
}

/** The tablet's latest picture. -> what you have done since the last one (each handed over once), and whether this is a new request. */
async function fromTablet(owner, app, { kind = "", text = "", image = "", w = 0, h = 0 } = {}) {
    // You are not there: the tablet goes on to the next job at once, and this one waits for the button on the Jobs page.
    const s = await JobAutopilotSettings.findOne({ owner }).select("assistUntil").lean();
    if (!(s && s.assistUntil && new Date(s.assistUntil).getTime() > Date.now())) return { actions: [{ type: "skip" }], fresh: false };
    const set = { application: app._id, company: app.company || "", title: app.title || "", kind: String(kind).slice(0, 40), text: String(text).slice(0, 400), image: String(image).length <= 900000 ? String(image) : "", w: Number(w) || 0, h: Number(h) || 0, updatedAt: new Date() };
    const before = await JobAssist.findOneAndUpdate({ owner }, { $set: { ...set, actions: [] } }, { upsert: true, returnDocument: "before" }).lean();
    const same = before && String(before.application) === String(app._id);
    return { actions: same ? before.actions : [], fresh: !same };
}
const end = (owner, application) => JobAssist.deleteOne({ owner, application });

/** For the Jobs page. -> the waiting step, or null. */
async function current(owner) {
    const s = await JobAssist.findOne({ owner, updatedAt: { $gte: new Date(Date.now() - 60000) } }).lean();
    return s ? { id: String(s.application), company: s.company, title: s.title, kind: s.kind, text: s.text, image: s.image ? `data:image/jpeg;base64,${s.image}` : "", w: s.w, h: s.h } : null;
}
async function fromYou(owner, application, raw) {
    const a = action(raw);
    if (!a) return false;
    const r = await JobAssist.updateOne({ owner, application }, { $push: { actions: { $each: [a], $slice: -40 } } });
    if (r.matchedCount) await JobAutopilotSettings.updateOne({ owner }, { $set: { assistUntil: new Date(Date.now() + 30 * 60000) } });
    return Boolean(r.matchedCount);
}

module.exports = { action, fromTablet, end, current, fromYou };

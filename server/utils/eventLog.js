const mongoose = require("mongoose");
const EventLog = require("../models/EventLog");

// Everyday outcomes, not faults: a job taken out of the line, or one LinkedIn no longer lists.
const QUIET = /^removed:|not_found|not in LinkedIn's search|Removed because|\/draft (→|->) 503/i;
const BAD = /→ failed|\bfail|could not|unsupported|captcha|unreachable|error|HTTP [45]\d\d|no_submit/i;
/** Contact details, tokens and long numbers never go into the log. */
const clean = (s) => String(s || "").replace(/\S+@\S+/g, "(email)").replace(/[A-Za-z0-9_\-]{32,}/g, "(id)").replace(/\d{8,}/g, "(number)").slice(0, 500);

/** Saves one line. Never throws and never waits: logging cannot break or slow what is being logged. */
function record(area, msg, level) {
    if (mongoose.connection.readyState !== 1) return;
    const text = clean(msg);
    EventLog.create({ area, msg: text, level: QUIET.test(text) ? "info" : level && level !== "info" ? level : BAD.test(text) ? "error" : "info" }).catch(() => {});
}

/** Errors and warnings: today, 7 days, 30 days, and which part they came from. */
async function summary(now = Date.now()) {
    const since = (days) => new Date(now - days * 86400000);
    const count = (days) => EventLog.countDocuments({ level: { $in: ["error", "warn"] }, at: { $gte: since(days) } });
    const [day, week, month, areas] = await Promise.all([count(1), count(7), count(30),
        EventLog.aggregate([{ $match: { level: { $in: ["error", "warn"] }, at: { $gte: since(7) } } }, { $group: { _id: "$area", n: { $sum: 1 } } }, { $sort: { n: -1 } }])]);
    return { day, week, month, areas: areas.map((a) => ({ area: a._id, count: a.n })) };
}
/** Real errors and warnings since India's midnight. The tablet's own lines repeat a job's result, so one failure counts once. */
async function today(now = Date.now(), from = null) {
    // After "Reset counts", everything since then is counted (not only today's).
    const since = from ? new Date(from) : new Date(`${new Date(now + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);
    return EventLog.countDocuments({ level: { $in: ["error", "warn"] }, at: { $gte: since }, area: { $ne: "tablet" }, msg: { $not: QUIET } });
}
module.exports = { record, summary, today, clean };

/*
 * Is a model really used? Every place where a learned model's answer decides something counts it here:
 *
 *   place_arrive / place_leave   the place model recognised an arrival or a departure
 *   auto_fired                   one of YOUR place automations (a circle you set, with a WhatsApp message or a scene) fired
 *   auto_agree / auto_disagree   ... and the place model, which works it out independently, agreed / did not agree at that moment
 *   plan_resting / plan_stretch  a phone resting at a known place was told to sleep longer (plan_added_sec: seconds added by the routine)
 *   dest_confirmed / dest_blocked  the destination model confirmed a trip home / stopped a false "coming home" (a trip to somewhere else)
 *   eta_estimate                 an arrival time was worked out by the ETA model
 *   habit_late                   a "late today" reminder came from the habits model
 *
 * Counting is in memory (cheap enough to do on every phone report) and written to the database once a minute (flush, from the place sweep).
 */
const pending = new Map();                        // "owner|day" -> { owner, day, counts }
const dayOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

function bump(owner, key, n = 1) {
    try {
        const day = dayOf(), k = `${owner}|${day}`;
        const e = pending.get(k) || { owner, day, counts: {} };
        e.counts[key] = (e.counts[key] || 0) + n;
        pending.set(k, e);
    } catch { /* counting never breaks a decision */ }
}

/** Writes what was counted since the last flush. Never throws. */
async function flush() {
    const ModelUse = require("../models/modelUse");
    const batch = [...pending.values()];
    pending.clear();
    for (const e of batch) {
        try {
            const inc = {};
            for (const [k, v] of Object.entries(e.counts)) inc["counts." + k] = v;
            await ModelUse.updateOne({ owner: e.owner, day: e.day }, { $inc: inc, $setOnInsert: { expireAt: new Date(Date.now() + 120 * 86400000) } }, { upsert: true });
        } catch { for (const [k, v] of Object.entries(e.counts)) bump(e.owner, k, v); }   // put it back: tried again next minute
    }
}

/** The totals of the last `days` days, today's counts included. -> { days, totals: { key: n } }. */
async function summary(owner, days = 7, now = Date.now()) {
    const ModelUse = require("../models/modelUse");
    await flush();
    const from = dayOf(now - (days - 1) * 86400000);
    const rows = await ModelUse.find({ owner, day: { $gte: from } }).lean();
    const totals = {};
    for (const r of rows) for (const [k, v] of Object.entries(r.counts || {})) totals[k] = (totals[k] || 0) + Number(v || 0);
    return { days, totals };
}

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null);

/** Pure. totals -> the lines of the "is it really working?" block (Telegram HTML), and whether anything was used at all. */
function usageLines(totals, days = 7) {
    const t = totals || {};
    const n = (k) => Number(t[k] || 0);
    const lines = [];
    const events = n("place_arrive") + n("place_leave");
    if (events || n("auto_fired")) {
        const known = n("auto_agree") + n("auto_disagree");
        const agree = pct(n("auto_agree"), known);
        lines.push(`📍 <b>Place model:</b> recognised ${events} arrival${events === 1 ? "" : "s"} and departure${events === 1 ? "" : "s"}.` +
            (n("auto_fired") ? ` Your place automations fired ${n("auto_fired")} time${n("auto_fired") === 1 ? "" : "s"}; the model, working it out on its own, ${known ? `agreed ${n("auto_agree")} of ${known} (${agree}%)` : "had no opinion yet"}.` : ""));
    }
    if (n("plan_resting")) {
        // The routine added `plan_added_sec` seconds of sleep over the old 30-minute rest: each 30 minutes is one location check the phone did not have to make.
        const saved = Math.round(n("plan_added_sec") / 1800);
        lines.push(`🔋 <b>Battery plan:</b> told resting phones to sleep ${n("plan_resting")} time${n("plan_resting") === 1 ? "" : "s"}` + (n("plan_stretch") ? `, ${n("plan_stretch")} of them longer because of a routine (about ${saved} location check${saved === 1 ? "" : "s"} saved, an estimate)` : ""));
    }
    if (n("dest_confirmed") + n("dest_blocked")) {
        lines.push(`🚗 <b>Destination model:</b> looked at ${n("dest_confirmed") + n("dest_blocked")} trip${n("dest_confirmed") + n("dest_blocked") === 1 ? "" : "s"} that looked like heading home; ${n("dest_confirmed")} confirmed, ${n("dest_blocked")} stopped as a false “coming home”`);
    }
    if (n("eta_estimate")) lines.push(`⏱ <b>ETA model:</b> worked out ${n("eta_estimate")} arrival time${n("eta_estimate") === 1 ? "" : "s"}`);
    if (n("habit_late")) lines.push(`⏰ <b>Habits:</b> sent ${n("habit_late")} “late today” reminder${n("habit_late") === 1 ? "" : "s"}`);
    return { used: lines.length > 0, lines, days };
}

module.exports = { bump, flush, summary, usageLines, dayOf, _pending: pending };

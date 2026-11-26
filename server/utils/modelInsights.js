/*
 * "What did the model tell me, and how good is it?" — the morning report on Telegram, written from what the nightly training changed.
 * Pure code (tests/modelInsights.test.js). Only things that CHANGED are listed (a new place, a name found, a routine that became firm
 * or moved, accuracy that moved), so a message means something happened; a night with no change sends nothing. /insights shows the
 * last report any time.
 */
const routine = require("./placeRoutine");
const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const pct = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100));
const FIRM = routine.REST_MIN_DAYS;

const label = (p) => (p.name ? esc(p.name) + (p.address ? ` <i>(${esc(p.address)})</i>` : "") : p.address ? esc(p.address) : `${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}`);

/** "92% (was 88%, up)" / "92% (same)" / "92%". */
function trend(now, before) {
    const a = pct(now), b = pct(before);
    if (a == null) return null;
    if (b == null) return `${a}%`;
    return a > b + 1 ? `${a}% (was ${b}%, up)` : a < b - 1 ? `${a}% (was ${b}%, down)` : `${a}% (same)`;
}

/**
 * before, after: { places, routines, accuracy } (the LearnedPlace document before and after the training). people: { <phone id>: "Name" }.
 * -> { changed, lines: [html], text: html }.
 */
function nightly({ before, after, people = {}, now = Date.now() }) {
    const lines = [];
    const had = new Map(((before && before.places) || []).map((p) => [p.id, p]));
    const places = (after && after.places) || [];
    const placeById = new Map(places.map((p) => [p.id, p]));
    let moved = false;

    if (!had.size && places.length) lines.push(`🧠 First model ready: ${places.length} place${places.length === 1 ? "" : "s"} found (${places.slice(0, 4).map((p) => label(p).replace(/ <i>.*<\/i>/, "")).join(", ")}${places.length > 4 ? ", …" : ""})`);
    for (const p of places) if (!had.has(p.id) && had.size) lines.push(`🆕 New place found: <b>${label(p)}</b> · ${p.visits} visit${p.visits === 1 ? "" : "s"} on ${p.days} day${p.days === 1 ? "" : "s"}`);
    for (const p of places) {
        const b = had.get(p.id);
        if (b && !b.name && p.name) lines.push(`🏷 Named a place: <b>${label(p)}</b>${p.nameSource === "osm" ? " · from OpenStreetMap" : p.nameSource === "google" ? " · from Google" : ""}`);
    }

    const oldR = (before && before.routines) || {}, newR = (after && after.routines) || {};
    let saved = 0;
    for (const [phone, perPlace] of Object.entries(newR)) {
        const who = esc(people[phone] || "A phone");
        let best = 0;
        for (const [placeId, r] of Object.entries(perPlace || {})) {
            const p = placeById.get(placeId);
            if (!p) continue;
            for (const kind of ["weekday", "weekend"]) {
                const cur = r[kind], was = oldR[phone] && oldR[phone][placeId] && oldR[phone][placeId][kind];
                if (!cur) continue;
                if (cur.days >= FIRM) best = Math.max(best, cur.stayMin || 0);
                const where = esc(p.name || p.address || "a place");
                const plural = kind === "weekday" ? "weekdays" : "weekends";
                if (cur.days >= FIRM && !(was && was.days >= FIRM)) lines.push(`🗓 <b>${who}</b> now has a firm routine at <b>${where}</b>: ${plural} ${routine.hhmm(cur.arrive.at)} to ${routine.hhmm(cur.leave.at)} (${cur.days} days)`);
                else if (was && was.days >= FIRM && cur.days >= FIRM && Math.abs(cur.leave.at - was.leave.at) >= 20) lines.push(`🔄 <b>${who}</b> now usually leaves <b>${where}</b> at ${routine.hhmm(cur.leave.at)} on ${plural} (was ${routine.hhmm(was.leave.at)})`);
            }
        }
        saved += best / 60;           // a firm stay of N minutes is N/60 fewer checks when the phone may sleep an hour instead of 30 minutes
    }

    const a = (after && after.accuracy) || {}, b = (before && before.accuracy) || {};
    const found = trend(a.overall && a.overall.recall, b.overall && b.overall.recall), right = trend(a.overall && a.overall.precision, b.overall && b.overall.precision);
    const next = trend(a.nextPlace && a.nextPlace.n ? a.nextPlace.top1 : null, b.nextPlace && b.nextPlace.n ? b.nextPlace.top1 : null);
    const dv = (x, y) => (pct(x) != null && pct(y) != null ? Math.abs(pct(x) - pct(y)) : 0);
    if (dv(a.overall && a.overall.recall, b.overall && b.overall.recall) >= 3 || dv(a.overall && a.overall.precision, b.overall && b.overall.precision) >= 3) moved = true;
    const score = [];
    if (found) score.push(`arrivals found ${found}`);
    if (right) score.push(`correct ${right}`);
    if (next) score.push(`next place guessed ${next}`);

    const changed = lines.length > 0 || moved;
    const out = ["🌙 <b>What I learned last night</b>"];
    if (lines.length) out.push("", ...lines);
    if (score.length) out.push("", `🎯 <b>How good I am:</b> ${score.join(" · ")}`);
    if (saved >= 1) out.push(`🔋 Because of these routines, resting phones can sleep up to an hour: about ${Math.round(saved)} fewer location checks a day (an estimate).`);
    if (lines.some((l) => l.startsWith("🏷") || l.startsWith("🆕"))) out.push("", "Wrong name? Rename it on the website → Smart Home → Places.");
    return { changed, lines, text: out.join("\n") };
}

module.exports = { nightly, trend, label };

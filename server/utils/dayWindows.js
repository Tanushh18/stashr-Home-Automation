/*
 * Easy Apply, company forms and WhatsApp each have their own hours on the one tablet: they never overlap (your rule, 16 Dec 2026).
 * A save that would make two of them overlap is refused. A window may end where the next begins.
 */
const minutes = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
/** A window as parts of one day (one that runs past midnight is two). */
function parts(w) {
    const a = minutes(w.from), b = minutes(w.to);
    if (a === null || b === null || a === b) return [];
    return a < b ? [[a, b]] : [[a, 24 * 60], [0, b]];
}
/** The first two windows that overlap, as a sentence; "" when none do. Pure. */
function clash(windows) {
    for (let i = 0; i < windows.length; i++) for (let j = i + 1; j < windows.length; j++) {
        const x = windows[i], y = windows[j];
        if (parts(x).some(([a, b]) => parts(y).some(([c, d]) => a < d && c < b))) return `${x.name} (${x.from}–${x.to}) would overlap ${y.name} (${y.from}–${y.to}). Pick times that do not overlap.`;
    }
    return "";
}
/** The saved hours, with `change` ({ easy | company | whatsapp: { from?, to? } }) laid over them: the clash they would make, or "". */
async function clashAfter(owner, change) {
    const [li, co, wa] = await Promise.all([
        require("../models/liSettings").findOne({ owner }).select("from to").lean(),
        require("../models/jobAutopilotSettings").findOne({ owner }).select("companyFrom companyTo").lean(),
        require("./waSender").settingsOf(owner)
    ]);
    const given = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v));
    return clash([
        { name: "Easy Apply", from: (li || {}).from || "09:30", to: (li || {}).to || "21:30", ...given(change.easy) },
        { name: "Company forms", from: (co || {}).companyFrom || "", to: (co || {}).companyTo || "", ...given(change.company) },
        { name: "WhatsApp", from: wa.from, to: wa.to, ...given(change.whatsapp) }
    ]);
}
module.exports = { clash, clashAfter };

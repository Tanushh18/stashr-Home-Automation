/*
 * What the family's /galat and /sahi taps say about the alerts Stashr sent. Each tap is a HomeTrainLog row of kind "feedback" with
 * data { label: "wrong" | "right", about: <alert kind> }. This model turns those rows into a rate per alert kind, so /models can show
 * how often each kind of alert was wrong, and so an alert kind that is mostly wrong can be asked about before it is sent.
 * Pure (no database): tests/feedbackModel.test.js.
 */
const MIN_TAPS = 4;          // taps on one kind of alert before its rate means anything
const ASK_WRONG = 0.5;       // wrong at least this often: ask before saying it

/** rows: HomeTrainLog rows (or { data }). -> { total, right, wrong, byKind: { [about]: { n, wrong, wrongRate } } } */
function summarize(rows) {
    const byKind = {};
    let right = 0, wrong = 0;
    for (const r of rows || []) {
        const d = (r && r.data) || {};
        if (d.label !== "wrong" && d.label !== "right") continue;
        const k = String(d.about || "alert");
        const b = byKind[k] || (byKind[k] = { n: 0, wrong: 0, wrongRate: null });
        b.n++;
        if (d.label === "wrong") { b.wrong++; wrong++; } else right++;
    }
    for (const b of Object.values(byKind)) b.wrongRate = b.n ? Math.round((b.wrong / b.n) * 100) / 100 : null;
    return { total: right + wrong, right, wrong, byKind };
}

/** Should this kind of alert be asked about before it is said? Only with enough taps, and mostly wrong. */
function askFirst(summary, kind) {
    const b = summary && summary.byKind && summary.byKind[kind];
    return Boolean(b && b.n >= MIN_TAPS && b.wrongRate >= ASK_WRONG);
}

/** One line per kind for /models: "left home: 3 of 5 wrong". */
function lines(summary) {
    return Object.entries((summary && summary.byKind) || {})
        .sort((a, b) => b[1].n - a[1].n)
        .map(([k, b]) => `${k}: ${b.wrong} of ${b.n} marked wrong${askFirst(summary, k) ? " (asked first)" : ""}`);
}

module.exports = { summarize, askFirst, lines, MIN_TAPS, ASK_WRONG };

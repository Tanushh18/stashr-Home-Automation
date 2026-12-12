/*
 * Matching an answer to the options a form offers, without inventing anything (the laptop worker uses the same rules:
 * jobs-autopilot/src/field-mapping/options.ts):
 *   exact text → "starts with" (whole word) → a number inside a range option ("1" → "0-1 years", "6" → "5+ years")
 *   → a degree written another way ("B.Tech" → "Bachelor's Degree") → "Other (School Not Listed)" for a school the list lacks
 *   → a whole-word match.
 * matchOption returns the option's own text, or null when no option means the same as the answer (the question then goes to you).
 */
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function rangeOf(option) {
    const o = norm(option);
    let m = /(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/.exec(o);
    if (m) return { lo: Number(m[1]), hi: Number(m[2]), hiOpen: false };
    m = /(\d+(?:\.\d+)?)\s*\+|(?:more than|over|above|at least|greater than)\s*(\d+(?:\.\d+)?)/.exec(o);
    if (m) return { lo: Number(m[1] ?? m[2]), hi: Infinity, hiOpen: false };
    m = /(?:less than|under|below|fewer than|<)\s*(\d+(?:\.\d+)?)/.exec(o);
    if (m) return { lo: 0, hi: Number(m[1]), hiOpen: true };
    return null;
}

const NOTICE_LABEL = /notice period|\bnp\b|how soon|(can|will|able to) (you )?(join|start)|join.{0,20}\bdays\b|availab(le|ility) to (start|join)/i;
/** The days an option of a notice-period list stands for: [from, to], or null when it says nothing about days. */
function noticeSpan(option) {
    const o = norm(option);
    if (/select|choose|serving/.test(o) && !/\d/.test(o)) return null;
    if (/immediate/.test(o) && !/\d/.test(o)) return [0, 0];
    const unit = /month/.test(o) ? 30 : /week/.test(o) ? 7 : 1;
    let m = /(\d+)\s*(?:-|–|to)\s*(\d+)/.exec(o);
    if (m) return [Number(m[1]) * unit, Number(m[2]) * unit];
    m = /(\d+)/.exec(o);
    if (!m) return null;
    const n = Number(m[1]) * unit;
    if (/more than|over|above|or more|\+/.test(o)) return [n + (/or more|\+/.test(o) ? 0 : 1), Infinity];
    if (/less than|under|below|within|or less|up ?to|maximum|max\b|</.test(o)) return [0, n];
    return [n - 1, n + 1];
}

/** The option that is true for a notice of `days`: the narrowest range holding it, else the next longer one. null if none. */
function noticeOption(days, options) {
    const d = Number(days);
    const spans = (options || []).filter((o) => !/select an option|^select|^choose/i.test(String(o).trim())).map((o) => ({ o: String(o), r: noticeSpan(o) })).filter((x) => x.r);
    const holds = spans.filter((x) => d >= x.r[0] && d <= x.r[1]).sort((a, b) => (a.r[1] - a.r[0]) - (b.r[1] - b.r[0]));
    if (holds.length) return holds[0].o;
    const longer = spans.filter((x) => x.r[0] > d && x.r[1] !== Infinity).sort((a, b) => a.r[1] - b.r[1]);
    return longer.length ? longer[0].o : null;
}

const DEGREES = [
    { re: /^(mba|m\.?\s?b\.?\s?a\.?|pgdm|master of business)/, want: [/m\.?b\.?a|business administration/, /master/] },
    { re: /^(ph\.?\s?d|doctor(ate)? of philosophy|doctorate)/, want: [/ph\.?\s?d|doctor of philosophy|doctorate/] },
    { re: /^(b\.?\s?(tech|e|sc|s|a|com|ca|ba|arch|des|pharm|eng)\b\.?|btech|bsc|bca|bba|bcom|bachelor|undergraduate|graduate degree in)/, want: [/^bachelor'?s( degree)?$/, /bachelor/] },
    { re: /^(m\.?\s?(tech|e|sc|s|a|com|ca|phil|eng)\b\.?|mtech|msc|mca|master|postgraduate|post graduate)/, want: [/^master'?s( degree)?$/, /master/] },
    { re: /^(diploma|polytechnic)/, want: [/diploma/] },
    { re: /^(high school|12th|hsc|higher secondary|senior secondary|class xii)/, want: [/high school|secondary/] }
];

function matchOption(value, options, label = "") {
    const v = norm(value);
    if (!v || !options || !options.length) return null;
    const opts = options.map((o) => ({ raw: String(o), n: norm(o) })).filter((o) => o.n);
    const exact = opts.find((o) => o.n === v);
    if (exact) return exact.raw;
    const word = new RegExp(`(^|[^a-z0-9])${esc(v)}([^a-z0-9]|$)`);
    const starts = opts.find((o) => o.n.startsWith(v) && word.test(o.n) && !/^\d/.test(v)) || opts.find((o) => v.startsWith(o.n) && new RegExp(`^${esc(o.n)}([^a-z0-9]|$)`).test(v));
    if (starts) return starts.raw;
    if (NOTICE_LABEL.test(label) && /^\d+( days?)?$/.test(v)) return noticeOption(parseInt(v, 10), opts.map((o) => o.raw));
    if (/^\d+(\.\d+)?$/.test(v)) {
        const n = Number(v);
        const ranged = opts.map((o) => ({ ...o, r: rangeOf(o.n) })).filter((o) => o.r);
        if (ranged.length >= 2) {
            const inside = ranged.filter((o) => n >= o.r.lo && (o.r.hiOpen ? n < o.r.hi : n <= o.r.hi));
            return inside.length ? inside.sort((a, b) => b.r.lo - a.r.lo)[0].raw : null;
        }
    }
    if (/degree|qualification|education level|highest (level of )?education/i.test(label) || DEGREES.some((d) => d.re.test(v))) {
        const d = DEGREES.find((x) => x.re.test(v));
        if (d) for (const w of d.want) { const o = opts.find((x) => w.test(x.n)); if (o) return o.raw; }
    }
    if (/school|university|college|institut|alma mater/i.test(label)) {
        const close = v.length >= 6 ? opts.find((o) => word.test(o.n)) : null;
        if (close) return close.raw;
        const other = opts.find((o) => /^other\b/.test(o.n));
        return other ? other.raw : null;
    }
    // A consent asked as a one-option choice ("I agree"): a yes means that option.
    if (opts.length === 1 && /consent|agree|accept|acknowledge|confirm|understand|certify/.test(opts[0].n) && /^(yes|y|true|ok|agree|i agree|accept|i accept|consent|confirm)$/.test(v)) return opts[0].raw;
    const contains = v.length >= 2 && !/^\d+$/.test(v) ? opts.find((o) => word.test(o.n)) : null;
    return contains ? contains.raw : null;
}

const CHOICE_KINDS = new Set(["select", "radio", "combobox", "buttons"]);
const MULTI_KINDS = new Set(["checkboxes", "multiselect"]);
/** Long searchable lists are sent cut short (60 options): there the worker searches and proves the pick instead. */
const COMPLETE_LIST_MAX = 59;

/**
 * An answer as the field's own option text. { ok, value } — ok false when the field offers options and none means the answer.
 * Free-text fields, and searchable lists sent cut short, pass the answer through unchanged.
 */
function fitOptions(value, f) {
    const options = f.options || [];
    if (!options.length || options.length > COMPLETE_LIST_MAX) return { ok: true, value };
    if (CHOICE_KINDS.has(f.kind)) {
        const o = matchOption(value, options, f.label || "");
        return o ? { ok: true, value: o } : { ok: false, value };
    }
    if (MULTI_KINDS.has(f.kind)) {
        const whole = options.filter((o) => new RegExp(`(^|[,;]\\s*)${esc(norm(o))}(\\s*[,;]|$)`).test(norm(value)));
        const parts = whole.length ? whole : String(value).split(/\s*[,;]\s*/).filter(Boolean);
        const picked = parts.map((p) => matchOption(p, options, f.label || ""));
        return picked.every(Boolean) ? { ok: true, value: [...new Set(picked)].join(", ") } : { ok: false, value };
    }
    return { ok: true, value };
}

module.exports = { noticeOption, NOTICE_LABEL, matchOption, fitOptions, rangeOf, CHOICE_KINDS, MULTI_KINDS, COMPLETE_LIST_MAX };

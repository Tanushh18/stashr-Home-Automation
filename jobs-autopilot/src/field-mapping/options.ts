/*
 * Matching an answer to the options a form offers, without inventing anything:
 *   exact text → "starts with" (whole word) → a number inside a range option ("1" → "0-1 years", "6" → "5+ years")
 *   → a degree written another way ("B.Tech" → "Bachelor's Degree") → "Other (School Not Listed)" for a school the list lacks
 *   → a whole-word match.
 * Returns the option's own text, or null when no option means the same as the answer (the caller then asks you, never guesses).
 */
const norm = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "0-1 years" → [0, 1]; "5+ years" / "more than 5" → [5, ∞]; "less than 1 year" → [0, 1). Null when the option is no range. */
export function rangeOf(option: string): { lo: number; hi: number; hiOpen: boolean } | null {
    const o = norm(option);
    let m = /(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/.exec(o);
    if (m) return { lo: Number(m[1]), hi: Number(m[2]), hiOpen: false };
    m = /(\d+(?:\.\d+)?)\s*\+|(?:more than|over|above|at least|greater than)\s*(\d+(?:\.\d+)?)/.exec(o);
    if (m) return { lo: Number(m[1] ?? m[2]), hi: Infinity, hiOpen: false };
    m = /(?:less than|under|below|fewer than|<)\s*(\d+(?:\.\d+)?)/.exec(o);
    if (m) return { lo: 0, hi: Number(m[1]), hiOpen: true };
    return null;
}

const DEGREES: { re: RegExp; want: RegExp[] }[] = [
    { re: /^(mba|m\.?\s?b\.?\s?a\.?|pgdm|master of business)/, want: [/m\.?b\.?a|business administration/, /master/] },
    { re: /^(ph\.?\s?d|doctor(ate)? of philosophy|doctorate)/, want: [/ph\.?\s?d|doctor of philosophy|doctorate/] },
    { re: /^(b\.?\s?(tech|e|sc|s|a|com|ca|ba|arch|des|pharm|eng)\b\.?|btech|bsc|bca|bba|bcom|bachelor|undergraduate|graduate degree in)/, want: [/^bachelor'?s( degree)?$/, /bachelor/] },
    { re: /^(m\.?\s?(tech|e|sc|s|a|com|ca|phil|eng)\b\.?|mtech|msc|mca|master|postgraduate|post graduate)/, want: [/^master'?s( degree)?$/, /master/] },
    { re: /^(diploma|polytechnic)/, want: [/diploma/] },
    { re: /^(high school|12th|hsc|higher secondary|senior secondary|class xii)/, want: [/high school|secondary/] }
];

export function matchOption(value: string, options: string[], label = ""): string | null {
    const v = norm(value);
    if (!v || !options.length) return null;
    const opts = options.map((o) => ({ raw: o, n: norm(o) })).filter((o) => o.n);
    const exact = opts.find((o) => o.n === v);
    if (exact) return exact.raw;
    const word = new RegExp(`(^|[^a-z0-9])${esc(v)}([^a-z0-9]|$)`);
    const starts = opts.find((o) => o.n.startsWith(v) && word.test(o.n) && !/^\d/.test(v)) ?? opts.find((o) => v.startsWith(o.n) && new RegExp(`^${esc(o.n)}([^a-z0-9]|$)`).test(v));
    if (starts) return starts.raw;
    // A number of years for range options: the range that holds it (lo ≤ n < hi; the top of one range and the bottom of the next → the next).
    if (/^\d+(\.\d+)?$/.test(v)) {
        const n = Number(v);
        const ranged = opts.map((o) => ({ ...o, r: rangeOf(o.n) })).filter((o) => o.r);
        if (ranged.length >= 2) {
            const inside = ranged.filter((o) => n >= o.r!.lo && (o.r!.hiOpen ? n < o.r!.hi : n <= o.r!.hi));
            if (inside.length) return inside.sort((a, b) => b.r!.lo - a.r!.lo)[0].raw;
            return null;
        }
    }
    if (/degree|qualification|education level|highest (level of )?education/i.test(label) || DEGREES.some((d) => d.re.test(v))) {
        const d = DEGREES.find((x) => x.re.test(v));
        if (d) for (const w of d.want) { const o = opts.find((x) => w.test(x.n)); if (o) return o.raw; }
    }
    if (/school|university|college|institut|alma mater/i.test(label)) {
        const other = opts.find((o) => /^other\b/.test(o.n));
        const close = opts.find((o) => word.test(o.n) && v.length >= 6);
        if (close) return close.raw;
        if (other) return other.raw;                          // the honest choice for a school the list does not have
        return null;
    }
    const contains = v.length >= 2 && !/^\d+$/.test(v) ? opts.find((o) => word.test(o.n)) : null;
    return contains ? contains.raw : null;
}

/** What to type into a searchable list when the answer itself finds nothing: the same answer written the way lists write it. */
export function searchAlternatives(value: string, label = ""): string[] {
    const v = norm(value);
    const out: string[] = [];
    const d = DEGREES.find((x) => x.re.test(v));
    if (d) {
        if (d.want[0].source.includes("bachelor")) out.push("Bachelor");
        else if (d.want[0].source.includes("master")) out.push("Master");
        else if (d.want[0].source.includes("m\\.?b")) out.push("Master of Business", "MBA", "Master");
        else if (d.want[0].source.includes("ph")) out.push("Doctor of Philosophy", "PhD");
        else if (d.want[0].source.includes("diploma")) out.push("Diploma");
        else out.push("High School");
    }
    if (/school|university|college|institut|alma mater/i.test(label)) out.push("Other");
    if (/nationality|citizen/i.test(label) && value.trim().toLowerCase() === "indian") out.push("India");
    return out;
}

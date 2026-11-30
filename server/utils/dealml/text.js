/*
 * Text helpers for the deal-post model (docs: server/ml/dealparse/README.md). Pure functions, no I/O.
 *
 * A Telegram deal post looks like
 *     🔥 boAt Rockerz 450 Headphone
 *     💰 Deal Price : ₹1,299   ❌ MRP : ₹2,990
 *     🛒 https://amzn.to/xyz
 * The model reads it as lines (one is the product name), number mentions (one is the price, one the MRP) and the
 * tokens of the name line (which of them belong to the name, which to "at ₹199" / "LOOT:" noise).
 */
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}‍️​-‏‪-‮⁠﻿]+/gu;

/** One display line: urls, emoji, markdown, @handles and #tags removed (what the person reads as the title candidate). */
function cleanLine(raw) {
    return String(raw || "")
        .replace(URL_RE, " ")
        .replace(EMOJI_RE, " ")
        .replace(/<\/?[a-z][a-z0-9]*\s*\/?>/gi, "")
        .replace(/(?:^|\s)[@#][A-Za-z_][A-Za-z0-9_]{2,}\b/g, " ")
        .replace(/[*_`~]+/g, "")
        .replace(/\s{2,}/g, " ")
        .replace(/^[\s\-–—•·>»|]+/, "")
        .replace(/[\s\-–—•·|]+$/, "")
        .trim();
}

/** The post as lines: { i, raw, clean, hasUrl }. Empty lines are kept (their position is a feature) but never candidates. */
function splitLines(text) {
    return String(text || "").replace(/\r/g, "").split("\n").map((raw, i) => ({ i, raw, clean: cleanLine(raw), hasUrl: /https?:\/\//i.test(raw) }));
}

/** Words and symbols of a line with their character spans: "Triggr TWS at ₹630" -> Triggr, TWS, at, ₹, 630. */
function tokenize(line) {
    const out = [];
    const re = /₹|\brs\b\.?|\binr\b\.?|[A-Za-z]+(?:['’][A-Za-z]+)?|\d[\d,]*(?:\.\d+)?|\S/gi;
    let m;
    while ((m = re.exec(line))) out.push({ t: m[0], s: m.index, e: m.index + m[0].length });
    return out;
}

const norm = (t) => String(t || "").toLowerCase().replace(/\d/g, "0");

/** "47.990" is 47,990 (dot thousands); "24.9k" is 24,900. */
function parseAmount(raw, k) {
    let s = String(raw).trim();
    if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
    const v = Number(s.replace(/,/g, ""));
    if (!Number.isFinite(v)) return null;
    const out = k ? v * 1000 : v;
    return out > 0 && out <= 5000000 ? out : null;
}

/**
 * Every amount-like number in the post (urls removed): { value, raw, line, start, end, before, after, marker, ... }.
 * Years, percentages and sizes are mentions too; the model learns they are "other". At least 2 digits, or a ₹/Rs marker.
 */
function numberMentions(text) {
    const src = String(text || "").replace(URL_RE, (u) => " ".repeat(u.length));
    const out = [];
    const re = /(₹|\brs\b\.?|\binr\b\.?|@|\bat\b)?[ \t]*(\d[\d,]*(?:\.\d{1,3})?)([ \t]*(?:k\b|₹|\/-|\brs\b|%))?/gi;
    let m;
    while ((m = re.exec(src))) {
        const digits = m[2].replace(/\D/g, "");
        const markerRaw = (m[1] || "").replace(/[.\s]/g, "");
        const marker = markerRaw.toLowerCase();
        if (digits.length < 2 && !["₹", "rs", "inr"].includes(marker)) continue;
        const suffix = (m[3] || "").trim().toLowerCase();
        const value = parseAmount(m[2], suffix === "k");
        if (value === null) continue;
        const start = m.index + (m[0].length - (m[0].trimStart().length)); // skip leading spaces
        const lineIdx = src.slice(0, m.index).split("\n").length - 1;
        out.push({ value, raw: m[2], start, end: m.index + m[0].length, line: lineIdx, marker, markerCaps: markerRaw.length > 1 && markerRaw === markerRaw.toUpperCase(), suffix, idx: out.length });
    }
    // Context words around each mention (lowercased, digits -> 0), from the plain text.
    for (const n of out) {
        const plain = (x) => x.replace(EMOJI_RE, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
        const left = plain(src.slice(Math.max(0, n.start - 60), n.start));
        const right = plain(src.slice(n.end, n.end + 60));
        n.before = left.slice(-3).map(norm);
        n.after = right.slice(0, 3).map(norm);
        const lineText = src.split("\n")[n.line] || "";
        n.lineWords = lineText.trim().split(/\s+/).filter(Boolean).length;
        n.sameLineNumbers = 0;
    }
    for (const n of out) n.sameLineNumbers = out.filter((o) => o.line === n.line).length;
    return out;
}

/** Word-level F1 between two titles (case-insensitive); the model's title score. */
function titleF1(a, b) {
    const ta = tokenize(norm0(a)).map((x) => x.t), tb = tokenize(norm0(b)).map((x) => x.t);
    if (!ta.length || !tb.length) return 0;
    const counts = new Map();
    for (const t of tb) counts.set(t, (counts.get(t) || 0) + 1);
    let hit = 0;
    for (const t of ta) if ((counts.get(t) || 0) > 0) { hit++; counts.set(t, counts.get(t) - 1); }
    if (!hit) return 0;
    const p = hit / ta.length, r = hit / tb.length;
    return (2 * p * r) / (p + r);
}
const norm0 = (s) => String(s || "").toLowerCase();

/** The title written the way scoring compares it: case, spacing and trailing punctuation do not count. */
const titleKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9₹]+/g, " ").trim();

/**
 * Which tokens of `lineTokens` belong to `goldTitle`: the longest common subsequence of lowercase tokens. Returns a boolean per token.
 * Used to turn a clean title (from the labeler) into keep/drop labels for the line it came from.
 */
function keepMask(lineTokens, goldTitle) {
    const a = lineTokens.map((x) => x.t.toLowerCase());
    const b = tokenize(String(goldTitle || "")).map((x) => x.t.toLowerCase());
    const n = a.length, m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const keep = new Array(n).fill(false);
    let i = 0, j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) { keep[i] = true; i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
        else j++;
    }
    return { keep, matched: dp[0][0], gold: m };
}

/** Rebuild a title from the kept tokens of a line (original spacing between neighbours that are both kept). */
function joinKept(line, tokens, keep) {
    let out = "";
    let prevEnd = -1;
    tokens.forEach((tok, i) => {
        if (!keep[i]) return;
        out += (prevEnd >= 0 ? line.slice(prevEnd, tok.s).replace(/\s+/g, " ") : "") + tok.t;
        prevEnd = tok.e;
    });
    return out.replace(/^[\s\-–—|:,.;]+/, "").replace(/[\s\-–—|:,;]+$/, "").replace(/\s{2,}/g, " ").trim();
}

const LAYOUT_WORDS = new Set(["loot", "deal", "price", "mrp", "apply", "grab", "myntra", "amazon", "ajio", "flipkart", "min", "buy", "use", "coupon", "code", "upto", "under", "get", "free", "link"]);

/** Layout signature: posts written from the same template share it (used to sample variety and to spot new formats). */
function templateOf(text) {
    const lines = splitLines(text).filter((l) => l.raw.trim());
    const sig = lines.slice(0, 8).map((l) => {
        const words = l.clean.split(/\s+/).filter(Boolean);
        const first = (words[0] || "").toLowerCase().replace(/[^a-z]/g, "");
        return [l.hasUrl ? "U" : "", /₹|\brs\b/i.test(l.raw) ? "R" : "", /@\s*\d/.test(l.raw) ? "@" : "", /%/.test(l.raw) ? "%" : "",
            /^\s*[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(l.raw) ? "E" : "", /:\s*$/.test(l.clean) ? "C" : "",
            LAYOUT_WORDS.has(first) ? first : "", `w${Math.min(words.length, 9)}`].join("");
    });
    return `${Math.min(lines.length, 9)}|${sig.join("/")}`.slice(0, 160);
}

module.exports = { templateOf, URL_RE, cleanLine, splitLines, tokenize, norm, parseAmount, numberMentions, titleF1, titleKey, keepMask, joinKept };

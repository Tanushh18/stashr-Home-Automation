/*
 * The deal-post model: reads a Telegram deal post and returns the product title, the price and the MRP.
 * Small enough to train and run inside this Node server (no Python, no GPU): hashed features + logistic regression
 * trained online with AdaGrad. Five heads share one design:
 *
 *   line   which line of the post is the product name              (one example per candidate line)
 *   price  is this number the selling price                        (one example per number in the post)
 *   mrp    is this number the MRP / old price
 *   keep   does this token of the name line belong to the name     (drops "at ₹199", "LOOT :", "60% Off :")
 *   deal   is the post ONE product deal (not a round-up / ad)      (one example per post)
 *
 * Labels come from the Groq labeler (labeler.js) or, for the seed model, from the rule parser; both give
 * { isDeal, title, price, mrp } and `examplesFor` turns that into head examples.
 */
const T = require("./text");

const DIM = 1 << 17;
const HEADS = ["line", "price", "mrp", "keep", "deal"];
const G0 = 0.5;                                   // AdaGrad starting accumulator (a small first step)

// 32-bit FNV-1a: feature string -> weight slot
function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0) % DIM;
}
const bucket = (v, cuts) => { let i = 0; while (i < cuts.length && v >= cuts[i]) i++; return i; };
const logBucket = (v) => Math.min(8, Math.floor(Math.log10(Math.max(1, v)) * 2));
const shape = (t) => t.replace(/[A-Z]+/g, "A").replace(/[a-z]+/g, "a").replace(/\d+/g, "0").slice(0, 6);

// ---------------------------------------------------------------- features

/** Feature strings for "is line `i` the product name". */
function lineFeatures(lines, i, post) {
    const l = lines[i], c = l.clean, f = ["b"];
    const words = c.split(/\s+/).filter(Boolean);
    const letters = (c.match(/[A-Za-z]/g) || []).length, digits = (c.match(/\d/g) || []).length;
    f.push(`pos:${Math.min(i, 7)}`, `cpos:${Math.min(post.cand.indexOf(i), 5)}`, `ncand:${Math.min(post.cand.length, 6)}`);
    if (post.cand[post.cand.length - 1] === i) f.push("lastcand");
    f.push(`len:${bucket(c.length, [8, 14, 22, 35, 60, 100])}`, `wc:${bucket(words.length, [2, 3, 5, 8, 12])}`);
    f.push(`dig:${bucket(digits / Math.max(1, c.length), [0.05, 0.15, 0.3, 0.5])}`, `let:${bucket(letters, [4, 8, 15])}`);
    f.push(`up:${bucket((c.match(/[A-Z]/g) || []).length / Math.max(1, letters), [0.2, 0.5, 0.8])}`);
    if (l.hasUrl) f.push("url");
    if (/[₹]|\brs\b\.?|\binr\b/i.test(c)) f.push("cur");
    if (/@\s*\d|\bat\s+(?:₹|rs)?\s*\d/i.test(c)) f.push("atprice");
    if (/%/.test(c)) f.push("pct");
    if (/:$/.test(c)) f.push("colon_end");
    if (/^[^\w]*(?:https?)/i.test(l.raw)) f.push("raw_url_start");
    if (/^\s*[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(l.raw)) f.push("emoji_start");
    words.slice(0, 12).forEach((w) => f.push(`w:${T.norm(w).replace(/[^a-z0-9₹%@]/g, "")}`));
    if (words[0]) f.push(`w0:${T.norm(words[0])}`, `s0:${shape(words[0])}`);
    if (words[0] && words[1]) f.push(`w01:${T.norm(words[0])}_${T.norm(words[1])}`);
    if (words.length) f.push(`wl:${T.norm(words[words.length - 1])}`);
    // neighbours
    const prev = lines[i - 1], next = lines[i + 1];
    f.push(`prevEmpty:${!prev || !prev.clean ? 1 : 0}`, `nextUrl:${next && next.hasUrl ? 1 : 0}`, `nextEmpty:${!next || !next.clean ? 1 : 0}`);
    if (prev && prev.clean) f.push(`pw:${T.norm((prev.clean.split(/\s+/)[0] || ""))}`);
    if (next && next.clean) f.push(`nw:${T.norm((next.clean.split(/\s+/)[0] || ""))}`, `nextNum:${/[₹\d]/.test(next.clean) ? 1 : 0}`);
    f.push(`nurls:${Math.min(post.urls, 4)}`, `nnum:${Math.min(post.numbers, 6)}`);
    if (i === post.firstUrlLine - 1) f.push("justBeforeUrl");
    if (post.firstNumLine === i) f.push("hasFirstNumber");
    return f;
}

/** Feature strings for one number mention. `all` is every mention of the post (rank among them matters a lot). */
function numberFeatures(n, all, post) {
    const f = ["b"];
    const sorted = [...all].sort((a, b) => a.value - b.value);
    const rank = sorted.findIndex((x) => x.idx === n.idx);
    f.push(`mag:${logBucket(n.value)}`, `dec:${/[.]/.test(n.raw) ? 1 : 0}`, `rank:${Math.min(rank, 3)}`, `rrank:${Math.min(sorted.length - 1 - rank, 3)}`);
    f.push(`order:${Math.min(n.idx, 4)}`, `rorder:${Math.min(all.length - 1 - n.idx, 3)}`, `nm:${Math.min(all.length, 6)}`);
    f.push(`mk:${n.marker || "none"}`, `mkc:${n.markerCaps ? 1 : 0}`, `sfx:${n.suffix || "none"}`);
    f.push(`line:${Math.min(n.line, 6)}`, `lw:${bucket(n.lineWords, [2, 3, 5, 8])}`, `snl:${Math.min(n.sameLineNumbers, 4)}`);
    n.before.forEach((w, j) => f.push(`b${n.before.length - j}:${w}`));
    n.after.forEach((w, j) => f.push(`a${j + 1}:${w}`));
    const b1 = n.before[n.before.length - 1] || "", a1 = n.after[0] || "";
    f.push(`b1a1:${b1}_${a1}`, `mk_b1:${n.marker}_${b1}`, `mk_a1:${n.marker}_${a1}`);
    if (n.before.length > 1) f.push(`b21:${n.before[n.before.length - 2]}_${b1}`);
    if (rank === 0 && all.length > 1) f.push("smallest");
    if (rank === sorted.length - 1 && all.length > 1) f.push("largest");
    if (post.titleLine === n.line) f.push("onTitleLine");
    f.push(`urls:${Math.min(post.urls, 3)}`);
    return f;
}

/** Feature strings for the tokens of the name line. */
function tokenFeatures(tokens, i, lineLen) {
    const t = tokens[i], tn = T.norm(t.t), f = ["b", `t:${tn}`, `sh:${shape(t.t)}`];
    const p1 = tokens[i - 1], p2 = tokens[i - 2], n1 = tokens[i + 1], n2 = tokens[i + 2];
    f.push(`p1:${p1 ? T.norm(p1.t) : "^"}`, `n1:${n1 ? T.norm(n1.t) : "$"}`, `p1t:${p1 ? T.norm(p1.t) : "^"}_${tn}`, `tn1:${tn}_${n1 ? T.norm(n1.t) : "$"}`);
    if (p2) f.push(`p2:${T.norm(p2.t)}_${p1 ? T.norm(p1.t) : ""}`);
    if (n2) f.push(`n2:${n1 ? T.norm(n1.t) : ""}_${T.norm(n2.t)}`);
    f.push(`pos:${i < 3 ? i : i >= tokens.length - 3 ? `e${tokens.length - 1 - i}` : "mid"}`, `rel:${Math.floor((i / Math.max(1, tokens.length)) * 5)}`);
    f.push(`isnum:${/^\d/.test(t.t) ? 1 : 0}`, `iscur:${/^(₹|rs\.?|inr\.?)$/i.test(t.t) ? 1 : 0}`);
    // everything from an "at"/"@"/₹ onwards, up to the end, is the price phrase
    let afterMark = 0;
    for (let k = 0; k < i; k++) if (/^(@|at|₹|rs\.?|inr\.?|only|just|for)$/i.test(tokens[k].t)) afterMark = 1;
    f.push(`afterMark:${afterMark}`, `tail:${tokens.length - i <= 3 ? tokens.length - i : 0}`);
    f.push(`len:${bucket(lineLen, [15, 30, 60])}`);
    return f;
}

/** Feature strings for the whole post (one product deal or not). */
function dealFeatures(lines, post, mentions) {
    const f = ["b", `nl:${Math.min(post.cand.length, 8)}`, `nu:${Math.min(post.urls, 6)}`, `nm:${Math.min(mentions.length, 8)}`];
    const text = lines.map((l) => l.clean).join(" ").toLowerCase();
    for (const w of ["upto", "up to", "under", "min", "flat", "starting", "starts", "from", "sale", "coupon", "loan", "offer", "loot", "mrp", "deal price", "free", "join"]) if (text.includes(w)) f.push(`kw:${w}`);
    f.push(`pct:${Math.min((text.match(/%/g) || []).length, 4)}`, `cur:${Math.min((text.match(/₹|\brs\b/g) || []).length, 4)}`);
    const first = lines[post.cand[0]];
    if (first) first.clean.split(/\s+/).slice(0, 8).forEach((w) => f.push(`fw:${T.norm(w).replace(/[^a-z0-9%]/g, "")}`));
    f.push(`titlecur:${first && /[₹@]/.test(first.clean) ? 1 : 0}`);
    return f;
}

/** Everything the heads need about one post, computed once. */
function analyze(text) {
    const lines = T.splitLines(text);
    const cand = lines.filter((l) => l.clean.length >= 4 && /[A-Za-z]{3}/.test(l.clean)).map((l) => l.i);
    const mentions = T.numberMentions(text);
    const urlLines = lines.filter((l) => l.hasUrl).map((l) => l.i);
    const post = {
        cand, urls: (String(text).match(/https?:\/\//gi) || []).length, numbers: mentions.length,
        firstUrlLine: urlLines.length ? urlLines[0] : -1,
        firstNumLine: mentions.length ? mentions[0].line : -1,
        titleLine: -1
    };
    return { lines, mentions, post };
}

const toIdx = (feats) => { const s = new Set(feats.map(hash)); return Int32Array.from(s); };

// ---------------------------------------------------------------- the model

class Head {
    constructor() { this.w = new Float32Array(DIM); this.g = new Float32Array(DIM).fill(G0); this.b = 0; this.gb = G0; }
    score(idx) { let z = this.b; for (let k = 0; k < idx.length; k++) z += this.w[idx[k]]; return z; }
    prob(idx) { const z = this.score(idx); return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))); }
    update(idx, y, lr, l2, weight = 1) {
        const err = (this.prob(idx) - y) * weight;
        this.gb += err * err; this.b -= (lr * err) / Math.sqrt(this.gb);
        for (let k = 0; k < idx.length; k++) {
            const i = idx[k];
            this.g[i] += err * err;
            this.w[i] -= (lr * err) / Math.sqrt(this.g[i]) + lr * l2 * this.w[i];
        }
    }
}

class DealModel {
    constructor() {
        this.heads = Object.fromEntries(HEADS.map((h) => [h, new Head()]));
        this.meta = { version: 0, trainedAt: null, examples: 0, source: "empty" };
    }

    /** Head examples ({ head, idx, y, weight }) for one labelled post. `label` = { isDeal, title, price, mrp }. */
    examplesFor(text, label) {
        const out = [];
        const { lines, mentions, post } = analyze(text);
        out.push({ head: "deal", idx: toIdx(dealFeatures(lines, post, mentions)), y: label.isDeal ? 1 : 0 });
        if (!label.isDeal) return out;                    // only real deals teach what a title / price looks like
        // line head: the line whose words best match the gold title
        let best = -1, bestF = 0;
        for (const i of post.cand) { const f1 = T.titleF1(lines[i].clean, label.title); if (f1 > bestF) { bestF = f1; best = i; } }
        if (best >= 0 && bestF >= 0.5) {
            for (const i of post.cand) out.push({ head: "line", idx: toIdx(lineFeatures(lines, i, post)), y: i === best ? 1 : 0 });
            post.titleLine = best;
            const tokens = T.tokenize(lines[best].clean);
            const { keep, matched, gold } = T.keepMask(tokens, label.title);
            if (gold && matched / gold >= 0.8) tokens.forEach((_, k) => out.push({ head: "keep", idx: toIdx(tokenFeatures(tokens, k, lines[best].clean.length)), y: keep[k] ? 1 : 0 }));
        }
        for (const n of mentions) {
            const idx = toIdx(numberFeatures(n, mentions, post));
            if (label.price != null) out.push({ head: "price", idx, y: n.value === label.price ? 1 : 0 });
            out.push({ head: "mrp", idx, y: label.mrp != null && n.value === label.mrp ? 1 : 0 });
        }
        return out;
    }

    /** One pass of online training over featurized examples (already shuffled by the caller). */
    fit(examples, { lr = 0.4, l2 = 1e-6 } = {}) {
        for (const e of examples) this.heads[e.head].update(e.idx, e.y, lr, l2, e.weight || 1);
    }

    /** { isDeal, title, price, mrp, confidence: {title, price, mrp, deal}, line } */
    predict(text) {
        const { lines, mentions, post } = analyze(text);
        const out = { isDeal: false, title: "", price: null, mrp: null, line: -1, confidence: { title: 0, price: 0, mrp: 0, deal: 0 } };
        out.confidence.deal = this.heads.deal.prob(toIdx(dealFeatures(lines, post, mentions)));
        out.isDeal = out.confidence.deal >= 0.5;
        if (!post.cand.length) return out;
        let best = post.cand[0], bestP = -1;
        for (const i of post.cand) { const p = this.heads.line.prob(toIdx(lineFeatures(lines, i, post))); if (p > bestP) { bestP = p; best = i; } }
        post.titleLine = best;
        const clean = lines[best].clean, tokens = T.tokenize(clean);
        const kp = tokens.map((_, k) => this.heads.keep.prob(toIdx(tokenFeatures(tokens, k, clean.length))));
        const keep = kp.map((p) => p >= 0.5);
        let title = T.joinKept(clean, tokens, keep);
        if ((title.match(/[A-Za-z]/g) || []).length < 3) title = clean;           // never return an empty name
        const kept = kp.filter((p) => p >= 0.5);
        const keepConf = kp.length ? kp.reduce((s, p) => s + Math.max(p, 1 - p), 0) / kp.length : 0;
        out.title = title; out.line = best; out.confidence.title = bestP * keepConf;
        // numbers: after the title line is known (the model also looks at "is on the title line")
        let bp = null, bpp = 0, bm = null, bmp = 0;
        for (const n of mentions) {
            const idx = toIdx(numberFeatures(n, mentions, post));
            const pp = this.heads.price.prob(idx), pm = this.heads.mrp.prob(idx);
            if (pp > bpp) { bpp = pp; bp = n; }
            if (pm > bmp) { bmp = pm; bm = n; }
        }
        if (bp && bpp >= 0.5) { out.price = bp.value; out.confidence.price = bpp; } else out.confidence.price = 1 - bpp;
        if (bm && bmp >= 0.5 && (out.price == null || bm.value > out.price) && bm.value !== out.price) { out.mrp = bm.value; out.confidence.mrp = bmp; } else out.confidence.mrp = 1 - bmp;
        void kept;
        return out;
    }

    // ------------------------------------------------------------ persistence (sparse JSON: only weights that are not zero)
    toJSON({ state = false } = {}) {
        const heads = {};
        for (const name of HEADS) {
            const h = this.heads[name], idx = [], w = [], g = [];
            for (let i = 0; i < DIM; i++) {
                if (Math.abs(h.w[i]) < 0.005 && (!state || h.g[i] === G0)) continue;
                idx.push(i); w.push(Math.round(h.w[i] * 1e4) / 1e4);
                if (state) g.push(Math.round(h.g[i] * 1e3) / 1e3);
            }
            heads[name] = { b: Math.round(h.b * 1e4) / 1e4, gb: h.gb, idx, w, ...(state ? { g } : {}) };
        }
        return { format: 1, dim: DIM, meta: this.meta, heads };
    }

    static fromJSON(obj) {
        const m = new DealModel();
        if (!obj || obj.dim !== DIM) return m;
        for (const name of HEADS) {
            const src = obj.heads && obj.heads[name];
            if (!src) continue;
            const h = m.heads[name];
            h.b = src.b || 0; h.gb = src.gb || G0;
            for (let k = 0; k < src.idx.length; k++) { h.w[src.idx[k]] = src.w[k]; if (src.g) h.g[src.idx[k]] = src.g[k]; }
        }
        m.meta = { ...m.meta, ...(obj.meta || {}) };
        return m;
    }
}

module.exports = { DealModel, DIM, HEADS, analyze, hash };

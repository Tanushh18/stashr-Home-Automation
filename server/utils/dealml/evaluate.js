/*
 * Scores a reader (model, baseline or the rule parser) against labelled posts: { text, label: { isDeal, title, price, mrp } }.
 * "Right" means the same as the label: titles compare without case and punctuation, prices exactly.
 */
const T = require("./text");

function scorePair(pred, label) {
    const out = { deal: pred.isDeal === Boolean(label.isDeal) };
    if (!label.isDeal) return out;
    out.titleExact = T.titleKey(pred.title) === T.titleKey(label.title);
    out.titleF1 = T.titleF1(pred.title, label.title);
    out.price = (pred.price == null ? null : Number(pred.price)) === (label.price == null ? null : Number(label.price));
    out.mrp = (pred.mrp == null ? null : Number(pred.mrp)) === (label.mrp == null ? null : Number(label.mrp));
    out.all = out.titleExact && out.price && out.mrp;
    return out;
}

/** `read(text)` -> { isDeal, title, price, mrp }. Returns rates (0..1) and counts. */
function evaluate(items, read) {
    const sums = { deal: 0, titleExact: 0, titleF1: 0, price: 0, mrp: 0, all: 0 };
    let n = 0, nd = 0;
    for (const it of items) {
        const s = scorePair(read(it.text), it.label);
        n++; sums.deal += s.deal ? 1 : 0;
        if (!it.label.isDeal) continue;
        nd++;
        sums.titleExact += s.titleExact ? 1 : 0; sums.titleF1 += s.titleF1; sums.price += s.price ? 1 : 0; sums.mrp += s.mrp ? 1 : 0; sums.all += s.all ? 1 : 0;
    }
    const r = (x, d) => (d ? Math.round((x / d) * 10000) / 10000 : 0);
    return { n, deals: nd, deal: r(sums.deal, n), titleExact: r(sums.titleExact, nd), titleF1: r(sums.titleF1, nd), price: r(sums.price, nd), mrp: r(sums.mrp, nd), all: r(sums.all, nd) };
}

module.exports = { evaluate, scorePair };

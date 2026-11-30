/*
 * The naive reader the model is compared against ("what you get without learning"): the first line with some letters is
 * the title, the number after ₹/Rs/@ is the price, the number after "MRP" is the MRP. No cleaning of the title.
 */
const T = require("./text");

function predict(text) {
    const lines = T.splitLines(text).filter((l) => l.clean.length >= 4 && /[A-Za-z]{3}/.test(l.clean));
    const mentions = T.numberMentions(text);
    const title = lines.length ? lines[0].clean : "";
    const marked = mentions.find((n) => ["₹", "rs", "inr", "@", "at"].includes(n.marker) && !n.markerCaps);
    const price = marked ? marked.value : (mentions.length ? Math.min(...mentions.map((n) => n.value)) : null);
    const mrpHit = /\b(?:mrp|m\.r\.p|was)\b\D{0,12}?(\d[\d,]*)/i.exec(String(text || "").replace(T.URL_RE, " "));
    const mrp = mrpHit ? T.parseAmount(mrpHit[1]) : null;
    return { isDeal: Boolean(lines.length && (price != null)), title, price, mrp: mrp != null && mrp !== price ? mrp : null };
}

module.exports = { predict };

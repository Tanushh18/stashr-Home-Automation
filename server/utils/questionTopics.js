/*
 * Questions that ask the same thing in different words share a "topic": one answer of yours settles them all, and only one of them
 * is put to you. Pure. "" = no topic (matched by wording only).
 */
const low = (s) => String(s || "").replace(/\*/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
const FILLER = new Set("how many much years year yrs months month of work working experience experiences exp do does did you your have has had got in with the as at total overall relevant professional hands on full time please enter mention indicate select are is using a an".split(" "));
const words = (s) => s.replace(/\(.*?\)/g, " ").replace(/[^a-z0-9+#. ]+/g, " ").split(" ").map((w) => w.replace(/\.+$/, "")).filter((w) => w && !FILLER.has(w)).sort().join(" ");
const CITY = /(gurugram|gurgaon|noida|delhi|ncr|bengaluru|bangalore|hyderabad|pune|mumbai|chennai|kolkata|ahmedabad|jaipur|indore|kochi|chandigarh|jammu)/g;
const cities = (q) => [...new Set((q.match(CITY) || []).map((c) => c.replace("gurgaon", "gurugram").replace("bangalore", "bengaluru")))].sort().join(",");

function topicOf(text) {
    const q = low(text);
    if (!q) return "";
    // A declaration, a description or a typed name is its own question.
    if (/^(i |by )|\bi (hereby )?(certify|declare|confirm|agree|consent|acknowledge)|describe|tell us|explain|why |type your|your name|signature/.test(q)) return "";
    const money = /salary|ctc|compensation|package|pay\b|stipend/.test(q);
    const unit = /usd|dollar|\$/.test(q) ? ":usd" : /month/.test(q) ? ":month" : /lpa|lakh|lac/.test(q) ? ":lpa" : "";
    if (money && /expect|desired|ectc|minimum acceptable/.test(q)) return `ctc-expected${unit}`;
    if (money && /current|present|cctc|last drawn/.test(q)) return `ctc-current${unit}`;
    if (money) return "";
    if (/notice period|\bnp\b|how (soon|early) can you (join|start)|when (can|will) you (be able to )?(join|start)|earliest (joining|start)/.test(q)) return /serving/.test(q) ? "serving-notice" : "notice";
    if (/last working day|\blwd\b/.test(q)) return "last-working-day";
    const skill = /(?:years?|yrs|months?|how (?:many|much)|exp(?:erience)?).{0,60}\b(?:in|with|using|on|as)\b\s+(.+?)\??$/.exec(q);
    if (skill && /(years?|yrs|months?|how (many|much)).*exp|exp.*(years?|yrs|months?)/.test(q)) { const k = words(skill[1]); if (k) return `years:${k}`; }
    if (/relocat/.test(q)) return `relocate:${cities(q)}`;
    if (/shift/.test(q) && /comfortable|willing|open|able|available|work/.test(q)) return `shift:${(q.match(/night|rotational|uk|us\b|general|flexible/g) || []).sort().join(",")}`;
    if (/(comfortable|willing|open|able|ok|okay|fine).*(work(ing)? (from|in|at)|on-?site|office|commut|hybrid|location|relocat)/.test(q)) return `onsite:${/hybrid/.test(q) ? "hybrid:" : ""}${/6 days|six days/.test(q) ? "6days:" : ""}${cities(q)}`;
    if (/face[- ]to[- ]face|\bf2f\b|in[- ]person (interview|round)|walk[- ]?in/.test(q)) return `interview-in-person:${cities(q)}`;
    if (/non[- ]?compete|restrictive covenant|non[- ]?solicit|employment agreements?|post[- ]employment|contractual (obligation|restriction)/.test(q)) return "non-compete";
    if (/sanction|export control|embargo|\bofac\b/.test(q)) return "sanctions";
    if (/relative|related to|know (anyone|someone)/.test(q)) return "relatives";
    if (/holding any offer|offer in hand|any (other )?offers?\b/.test(q)) return "offer-in-hand";
    if (/passport/.test(q)) return "passport";
    return "";
}

module.exports = { topicOf };

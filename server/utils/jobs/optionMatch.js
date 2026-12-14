/*
 * A dropdown the written rules cannot match ("Indian" in a list of countries, "B.Tech" in a list of degree names): the model reads
 * the list the way a person would and says which option means the same as the answer already known. It only ever chooses one of the
 * page's own options or none, never changes the answer, and is not asked about personal self-identification questions.
 */
const ai = require("./aiOrchestrator");

const SENSITIVE = /gender|sex\b|race|ethnic|disab|veteran|caste|religio|sexual|orientation|pronoun|marital|salary|ctc|compensation|criminal|convict/i;
const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
/** A choice that turns a yes into a no (or back) is never taken. */
const flips = (value, option) => (/^yes\b/i.test(value) && /^no\b/i.test(option)) || (/^no\b/i.test(value) && /^yes\b/i.test(option));

/** -> { option } one of the page's options, or "". */
async function pickOption({ label = "", value = "", options = [] } = {}, opts = {}) {
    const q = clean(label).slice(0, 300), v = clean(value).slice(0, 200);
    const list = [...new Set((Array.isArray(options) ? options : []).map(clean).filter(Boolean))].slice(0, 260);
    if (!v || !list.length || SENSITIVE.test(q)) return { option: "" };
    const r = await ai.run("pick_option", {
        system: "A job form dropdown needs the option that means the same as the applicant's answer. Choose an option only if it says the same thing (a different spelling, a longer form, the country of a nationality, the range a number falls in). If none means the same, answer -1. Never choose just the closest one. Reply {\"choice\": <number>}.",
        input: `Applicant's answer: ${v}`,
        untrusted: `Question: ${q}\nOptions:\n${list.map((o, n) => `${n}. ${o.slice(0, 120)}`).join("\n")}`,
        validate: (d) => (Number.isInteger(d.choice) && d.choice >= -1 && d.choice < list.length ? true : "choice out of range"),
        ...opts
    });
    const picked = r.ok ? list[r.data.choice] : "";
    return { option: picked && !flips(v, picked) ? picked : "" };
}

module.exports = { pickOption };

/* Which form questions fail, how often and why (models/formFailure.js). Never throws: it must not break what it watches. */
const FormFailure = require("../models/formFailure");
const { clean } = require("./eventLog");

const LINKEDIN = /^could not fill [“"](.+?)[”"] \(\w+\): ([^;]+?)(?:;|$)/i;                 // one tablet log line
const COMPANY = /Could not fill: (.+?) \((no option[^;)]*|[^)]*)\)/i;                        // a company form's failure

/** -> { label, reason } or null. Pure. */
function parse(where, message) {
    const m = (where === "linkedin" ? LINKEDIN : COMPANY).exec(String(message || ""));
    return m ? { label: clean(m[1]).slice(0, 200), reason: clean(m[2]).slice(0, 200) } : null;
}
async function record(owner, where, message) {
    const hit = parse(where, message);
    if (!hit) return;
    await FormFailure.updateOne({ owner, where, label: hit.label }, { $set: { reason: hit.reason, at: new Date() }, $inc: { count: 1 } }, { upsert: true }).catch(() => {});
}
module.exports = { record, parse };

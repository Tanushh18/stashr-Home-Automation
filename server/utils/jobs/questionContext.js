// What a question refers to but does not say ("the listed salary range"): the pay lines of the job, and its link.
const PAY = /₹|\$|€|£|\bLPA\b|\blakhs?\b|\bCTC\b|salary|compensation|stipend|per (annum|month|year|hour)/i;

function payOf(text) {
    return String(text || "").split(/\n|(?<=[.!?])\s+/).map((l) => l.trim()).filter((l) => PAY.test(l) && /\d/.test(l)).slice(0, 3).join(" · ").slice(0, 300);
}

const jobContext = (j) => ({ title: j.title, company: j.company, location: j.location || "", url: j.jobUrl || j.applyUrl || "", pay: payOf(j.about) });

module.exports = { payOf, jobContext };

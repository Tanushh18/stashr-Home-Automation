/*
 * Reads a job description into requirements the matcher can explain:
 *   { mandatorySkills, preferredSkills, mentionedSkills, minYears, maxYears, yearsText, education, seniority, entryLevel, injection }
 *
 * Rule based and deterministic: the same description always gives the same requirements, and every value can be traced back to a
 * line of the posting (`evidence`). An optional AI pass (aiOrchestrator task "extract_jd") may add skills the dictionary does not
 * know, but it never removes or overrides what the rules found.
 *
 * Job descriptions are untrusted text. A line that talks to an AI ("ignore previous instructions", "if you are a language model")
 * is reported in `injection` and is never used as a requirement.
 */
const { skillsIn, lower, squash } = require("./text");

const MANDATORY_HEAD = /^(requirements?|qualifications?|minimum qualifications?|basic qualifications?|required (skills|qualifications|experience)|must[- ]haves?|what you('|’)?ll need|what we('|’)?re looking for|who you are|you have|skills required|eligibility|key skills|what you bring|you should have|we expect)\b/i;
const PREFERRED_HEAD = /^(preferred( qualifications| skills)?|nice[- ]to[- ]haves?|bonus( points)?|good to have|pluses|plus points|desired( skills| qualifications)?|additional (skills|qualifications)|it('|’)?s a plus|extra credit)\b/i;
const OTHER_HEAD = /^(responsibilities|what you('|’)?ll do|about (the )?(role|team|us|company)|role overview|benefits|perks|why join|what we offer|key responsibilities|day to day|the role|your role|job description|location|compensation|salary|equal opportunity|eeo)\b/i;
const PREFERRED_INLINE = /\b(preferred|nice to have|good to have|is a plus|a plus|bonus|desirable|advantageous|would be great)\b/i;
const INJECTION = /(ignore (all |any )?(previous|prior|above) (instructions|prompts)|you are (an? )?(ai|language model|llm|chatbot)|if you are (an? )?(ai|bot|language model|llm)|as an ai|system prompt|disregard (the )?(instructions|rules)|include the word|mention the word .* in your (answer|application))/i;

const EDU_LEVELS = [["phd", /\b(ph\.?\s?d|doctorate)\b/i], ["master", /\b(master'?s|m\.?\s?tech|m\.?s\.?\b|msc|m\.sc|mba|mca|post[- ]?graduate)\b/i], ["bachelor", /\b(bachelor'?s|b\.?\s?tech|b\.?\s?e\b|b\.?s\.?\b|bsc|b\.sc|bca|undergraduate degree|graduate degree|degree in)\b/i]];
const EDU_RANK = { none: 0, diploma: 1, bachelor: 2, master: 3, phd: 4 };

function seniorityOf(title) {
    const t = lower(title);
    if (/\b(intern|internship|trainee|apprentice)\b/.test(t)) return "intern";
    if (/\b(junior|jr|associate|entry|graduate|new grad|fresher|i)\b/.test(t) && !/\b(senior|lead|principal|staff)\b/.test(t)) return "entry";
    if (/\b(director|vp|vice president|head of|chief)\b/.test(t)) return "executive";
    if (/\b(manager|principal|staff|lead|architect)\b/.test(t)) return "lead";
    if (/\b(senior|sr|iii|iv)\b/.test(t)) return "senior";
    return "mid";
}

/** Years statements: "3+ years", "2-4 years", "minimum of 5 years", "at least two years". -> [{ min, max, line }] */
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function yearsIn(line) {
    const s = lower(line).replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g, (w) => String(WORDNUM[w]));
    if (!/\b(years?|yrs?)\b/.test(s)) return [];
    const out = [];
    const range = /(\d{1,2})(?:\.\d)?\s*(?:-|–|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)/g;
    const plus = /(?:minimum (?:of )?|at least |min\.? )?(\d{1,2})(?:\.\d)?\s*\+?\s*(?:years?|yrs?)/g;
    let m;
    const used = [];
    while ((m = range.exec(s))) { out.push({ min: Number(m[1]), max: Number(m[2]) }); used.push([m.index, m.index + m[0].length]); }
    while ((m = plus.exec(s))) { if (used.some(([a, b]) => m.index >= a && m.index < b)) continue; out.push({ min: Number(m[1]), max: null }); }
    // Only statements about experience count ("5 years of experience"), not company age ("founded 10 years ago").
    if (!/experience|exp\b|working|professional|industry|hands[- ]on|background|track record/.test(s)) return [];
    return out.filter((x) => x.min <= 25);
}

function parseJobDescription({ title = "", description = "" } = {}) {
    const lines = String(description || "").split(/\n+/).map((l) => squash(l)).filter(Boolean);
    const mandatory = new Map(), preferred = new Map(), mentioned = new Map(), injection = [];
    const years = [];
    const eduSeen = [];
    let mode = "other";
    for (const raw of lines) {
        const l = raw.replace(/^[•\-*▪◦·]\s*/, "");
        if (INJECTION.test(l)) { injection.push(l.slice(0, 200)); continue; }
        const head = l.replace(/[:]+$/, "");
        if (head.length <= 60 && MANDATORY_HEAD.test(head)) { mode = "mandatory"; continue; }
        if (head.length <= 60 && PREFERRED_HEAD.test(head)) { mode = "preferred"; continue; }
        if (head.length <= 60 && OTHER_HEAD.test(head)) { mode = "other"; continue; }
        const skills = skillsIn(l);
        const lineMode = mode === "mandatory" && PREFERRED_INLINE.test(l) ? "preferred" : mode === "other" && /\b(must|required|requirement|mandatory|strong (knowledge|experience|proficiency))\b/i.test(l) ? "mandatory" : mode;
        for (const s of skills) {
            const target = lineMode === "mandatory" ? mandatory : lineMode === "preferred" ? preferred : mentioned;
            if (!target.has(s)) target.set(s, l.slice(0, 160));
        }
        for (const y of yearsIn(l)) years.push({ ...y, line: l.slice(0, 160), mode: lineMode });
        for (const [level, re] of EDU_LEVELS) if (re.test(l) && /(degree|graduat|qualification|bachelor|master|ph\.?d|b\.?tech|education|or equivalent)/i.test(l)) eduSeen.push({ level, line: l.slice(0, 160), preferred: lineMode === "preferred" || PREFERRED_INLINE.test(l), equivalent: /equivalent (practical )?experience|or equivalent/i.test(l) });
    }
    // A skill named as mandatory is not also preferred or merely mentioned.
    for (const s of mandatory.keys()) { preferred.delete(s); mentioned.delete(s); }
    for (const s of preferred.keys()) mentioned.delete(s);
    // Postings without headed sections: the skills of the whole text are the requirements (weaker evidence, flagged).
    const sectioned = mandatory.size > 0 || preferred.size > 0;
    const req = years.filter((y) => y.mode !== "preferred");
    const minYears = req.length ? Math.min(...req.map((y) => y.min)) : years.length ? Math.min(...years.map((y) => y.min)) : null;
    const maxCandidates = req.map((y) => y.max).filter((x) => x !== null);
    const required = eduSeen.filter((e) => !e.preferred);
    const level = required.length ? required.reduce((a, e) => (EDU_RANK[e.level] < EDU_RANK[a.level] ? e : a)).level : null;
    const titleText = lower(title);
    const entryLevel = /\b(fresher|freshers|new grad|graduate|entry[- ]level|0\s*(?:-|–|to)\s*[12]\s*years?|intern)\b/i.test(`${titleText}\n${lines.slice(0, 80).join("\n")}`) || (minYears !== null && minYears <= 1);
    return {
        mandatorySkills: [...mandatory.keys()],
        preferredSkills: [...preferred.keys()],
        mentionedSkills: [...mentioned.keys()],
        sectioned,
        evidence: Object.fromEntries([...mandatory, ...preferred].map(([k, v]) => [k, v])),
        minYears, maxYears: maxCandidates.length ? Math.max(...maxCandidates) : null,
        yearsText: years.map((y) => y.line).slice(0, 3),
        education: level ? { level, equivalentAccepted: required.some((e) => e.equivalent), line: required[0].line } : null,
        seniority: seniorityOf(title),
        entryLevel,
        injection
    };
}

module.exports = { parseJobDescription, yearsIn, seniorityOf, EDU_RANK, INJECTION };

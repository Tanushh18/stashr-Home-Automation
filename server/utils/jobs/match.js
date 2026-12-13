/*
 * Explainable job matching. The score is NOT a number an AI made up: it is a weighted sum of six measured components, each with
 * its own value (0..1), weight, contribution and a sentence saying why. Weights are configurable per account
 * (JobAutopilotSettings.weights) and are returned with every score so the website can show the arithmetic.
 *
 *   matchJob(requirements, candidate, { weights, posting, prefs }) ->
 *     { score (0-100), components: [{ key, label, value, weight, points, why }], missingMandatory, missingPreferred, matched, flags, why }
 *
 * The candidate's qualifications are only read, never changed: a missing skill stays missing whatever it does to the score.
 */
const { EDU_RANK } = require("./jdParse");
const { lower, countryOf, normTitle } = require("./text");

const DEFAULT_WEIGHTS = Object.freeze({ mandatorySkills: 40, preferredSkills: 10, experience: 20, education: 10, title: 15, location: 5 });
const LABELS = { mandatorySkills: "Required skills", preferredSkills: "Preferred skills", experience: "Experience", education: "Education", title: "Role relevance", location: "Location & work mode" };
// How much an internship month counts towards a years-of-experience requirement when SCORING only (never in form answers).
const DEFAULT_INTERNSHIP_CREDIT = 0.5;

const round2 = (x) => Math.round(x * 100) / 100;
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/** The candidate's education level from parsed education entries / profile degree text. */
function educationLevel(candidate) {
    const all = [candidate.degree || "", ...(candidate.education || []).map((e) => `${e.degree} ${e.line || ""}`)].join(" ").toLowerCase();
    if (/ph\.?\s?d|doctorate/.test(all)) return "phd";
    if (/master|m\.?\s?tech|msc|m\.sc|mba|mca/.test(all)) return "master";
    if (/bachelor|b\.?\s?tech|b\.?e\b|bsc|b\.sc|bca|b\.s\b/.test(all)) return "bachelor";
    if (/diploma/.test(all)) return "diploma";
    return "none";
}

function titleRelevance(title, targets = [], candidateTitles = []) {
    const t = normTitle(title);
    if (!t) return { value: 0, why: "The posting has no title." };
    const tokens = (s) => new Set(normTitle(s).split(" ").filter((w) => w.length > 1 && !["and", "the", "of", "for", "in", "i", "ii", "iii", "senior", "junior", "associate", "lead", "staff"].includes(w)));
    const T = tokens(t);
    let best = { score: 0, target: "" };
    for (const target of [...targets, ...candidateTitles]) {
        const G = tokens(target);
        if (!G.size) continue;
        let inter = 0;
        for (const w of G) if (T.has(w)) inter++;
        const score = inter / G.size;                     // how much of the wanted role the title covers
        if (score > best.score) best = { score, target };
    }
    return { value: clamp01(best.score), why: best.score ? `Title "${title}" matches the target role "${best.target}" (${Math.round(best.score * 100)}% of its words).` : `Title "${title}" does not match any target role.` };
}

/**
 * @param req        parseJobDescription() output
 * @param candidate  { skills: [canonical], fullTimeYears, internshipYears, degree, education, titles: [], country }
 * @param opts       { weights, posting: { title, location, workplace }, prefs: { targetRoles, countries, workplaces, internshipCredit } }
 */
function matchJob(req, candidate, { weights = DEFAULT_WEIGHTS, posting = {}, prefs = {} } = {}) {
    const w = { ...DEFAULT_WEIGHTS, ...(weights || {}) };
    const have = new Set((candidate.skills || []).map((s) => lower(s)));
    const comps = [];
    const flags = [];

    // 1. Required skills (or, for a posting without headed sections, every skill it names: flagged as weaker evidence).
    const mandatory = req.mandatorySkills && req.mandatorySkills.length ? req.mandatorySkills : (!req.sectioned ? req.mentionedSkills || [] : []);
    const matchedM = mandatory.filter((s) => have.has(s));
    const missingM = mandatory.filter((s) => !have.has(s));
    comps.push({ key: "mandatorySkills", value: mandatory.length ? matchedM.length / mandatory.length : 0.5,
        why: mandatory.length ? `${matchedM.length} of ${mandatory.length} required skills are on the resume${missingM.length ? `; missing: ${missingM.join(", ")}` : ""}.${req.mandatorySkills && req.mandatorySkills.length ? "" : " (The posting has no requirements section, so every skill it names is treated as required.)"}` : "The posting names no skills from the dictionary: scored neutral (0.5)." });

    // 2. Preferred skills.
    const pref = req.preferredSkills || [];
    const matchedP = pref.filter((s) => have.has(s));
    const missingP = pref.filter((s) => !have.has(s));
    comps.push({ key: "preferredSkills", value: pref.length ? matchedP.length / pref.length : 1,
        why: pref.length ? `${matchedP.length} of ${pref.length} preferred skills are on the resume.` : "No preferred skills listed." });

    // 3. Experience: full-time years count fully; internship years only at the configured credit (shown, never hidden).
    const credit = Number.isFinite(Number(prefs.internshipCredit)) ? Number(prefs.internshipCredit) : DEFAULT_INTERNSHIP_CREDIT;
    const ft = Number(candidate.fullTimeYears) || 0, intern = Number(candidate.internshipYears) || 0;
    const effective = ft + intern * credit;
    let expValue, expWhy;
    if (req.minYears === null || req.minYears === undefined) { expValue = req.entryLevel || ["intern", "entry"].includes(req.seniority) ? 1 : 0.7; expWhy = req.entryLevel ? "No years required; the posting is entry level." : "The posting states no years of experience (scored 0.7: seniority unknown)."; }
    else if (req.minYears === 0) { expValue = 1; expWhy = "The posting accepts 0 years of experience."; }
    else {
        expValue = clamp01(effective / req.minYears);
        expWhy = `Requires ${req.minYears}${req.maxYears ? `-${req.maxYears}` : "+"} years; the candidate has ${ft} full-time year(s)${intern ? ` and ${intern} internship year(s) counted at ${credit}` : ""} = ${round2(effective)} effective.`;
        if (effective + 0.25 < req.minYears) flags.push({ kind: "experience_gap", text: `Asks for ${req.minYears}+ years; candidate has ${ft} full-time.` });
    }
    comps.push({ key: "experience", value: expValue, why: expWhy });

    // 4. Education.
    const level = educationLevel(candidate);
    let eduValue = 1, eduWhy = "No education requirement found.";
    if (req.education) {
        const ok = EDU_RANK[level] >= EDU_RANK[req.education.level];
        eduValue = ok ? 1 : req.education.equivalentAccepted ? 0.6 : 0.2;
        eduWhy = ok ? `Requires a ${req.education.level} degree; the candidate has a ${level} degree.` : `Requires a ${req.education.level} degree; the candidate has ${level}${req.education.equivalentAccepted ? " (equivalent experience is accepted)" : ""}.`;
    }
    comps.push({ key: "education", value: eduValue, why: eduWhy });

    // 5. Role relevance.
    const tr = titleRelevance(posting.title || "", prefs.targetRoles || [], candidate.titles || []);
    let trValue = tr.value, trWhy = tr.why;
    if (["senior", "lead", "executive"].includes(req.seniority) && ft < 3) { trValue = Math.min(trValue, 0.2); trWhy += ` Seniority "${req.seniority}" is above the candidate's level.`; flags.push({ kind: "seniority", text: `The title is ${req.seniority}-level.` }); }
    comps.push({ key: "title", value: trValue, why: trWhy });

    // 6. Location and work mode against the preferences.
    const country = countryOf(posting.location || "");
    const okCountries = (prefs.countries && prefs.countries.length ? prefs.countries : [candidate.country || "india"]).map(lower);
    const workplace = posting.workplace || "unknown";
    let locValue, locWhy;
    if (workplace === "remote" && (!country || okCountries.includes(country))) { locValue = 1; locWhy = "Remote and open to the candidate's country."; }
    else if (!country) { locValue = 0.6; locWhy = `Location "${posting.location || "not given"}" names no country.`; }
    else if (okCountries.includes(country)) { locValue = prefs.workplaces && prefs.workplaces.length && !prefs.workplaces.includes(workplace) && workplace !== "unknown" ? 0.6 : 1; locWhy = `In ${country}${workplace !== "unknown" ? `, ${workplace}` : ""}.`; }
    else if (okCountries.includes("anywhere")) { locValue = 0.6; locWhy = `In ${country}: abroad is fine; sponsorship will be needed.`; }
    else { locValue = 0; locWhy = `In ${country}: outside the preferred countries; work authorisation there is not verified.`; flags.push({ kind: "work_authorisation", text: `Job is in ${country}; eligibility must be confirmed by you.` }); }
    comps.push({ key: "location", value: locValue, why: locWhy });

    if ((req.injection || []).length) flags.push({ kind: "prompt_injection", text: `The posting contains ${req.injection.length} line(s) addressed to AI tools; they were ignored.` });

    const totalW = Object.keys(LABELS).reduce((a, k) => a + Math.max(0, Number(w[k]) || 0), 0) || 1;
    const components = comps.map((c) => {
        const weight = Math.max(0, Number(w[c.key]) || 0);
        return { key: c.key, label: LABELS[c.key], value: round2(c.value), weight, points: round2((c.value * weight * 100) / totalW), why: c.why };
    });
    const score = Math.round(components.reduce((a, c) => a + c.points, 0));
    const strongest = [...components].sort((a, b) => b.points - a.points).slice(0, 2).map((c) => c.label.toLowerCase());
    return {
        score, components, weights: w, totalWeight: totalW,
        matched: { mandatory: matchedM, preferred: matchedP },
        missingMandatory: missingM, missingPreferred: missingP,
        flags,
        why: `${score}/100: strongest on ${strongest.join(" and ")}${missingM.length ? `; missing required ${missingM.slice(0, 5).join(", ")}` : ""}${flags.length ? `; check: ${flags.map((f) => f.kind.replace(/_/g, " ")).join(", ")}` : ""}.`
    };
}

module.exports = { matchJob, educationLevel, titleRelevance, DEFAULT_WEIGHTS, DEFAULT_INTERNSHIP_CREDIT };

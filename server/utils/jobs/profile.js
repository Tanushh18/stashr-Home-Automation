/*
 * The candidate as Stashr Jobs Autopilot sees it, built from two sources and never invented:
 *   facts   LiSettings.profile: the answers you gave (Telegram / website) on top of the resume facts (utils/liSeed.DEFAULT_PROFILE).
 *           One profile for LinkedIn, Naukri and company sites.
 *   resume  the parsed primary resume (CandidateResume.parsed): skills, experience entries, education, certifications, projects.
 *
 * candidateOf(owner) -> { facts, resume, skills, fullTimeYears, internshipYears, degree, education, titles, country, resumeId, hash }
 * `hash` changes whenever anything the matcher reads changes, so stale match scores are recomputed.
 */
const CandidateResume = require("../../models/candidateResume");
const li = require("../linkedin");
const { skillsIn, sha, lower } = require("./text");

/** Skills from the facts' skill-year map (only those with at least some use) in canonical dictionary names. */
function factSkills(facts) {
    const out = new Set();
    for (const [name, yrs] of Object.entries(facts.skillYears || {})) if (Number(yrs) > 0) for (const s of skillsIn(name)) out.add(s);
    return [...out];
}

function buildCandidate(facts, resumeDoc) {
    const parsed = (resumeDoc && resumeDoc.parsed) || null;
    const resumeSkills = parsed ? parsed.skills.all : [];
    const skills = [...new Set([...resumeSkills, ...factSkills(facts)])].sort();
    // Years: the user's own fact wins; otherwise the resume's measured months. Internship months are kept apart.
    const ftFact = facts.fullTimeExperienceYears;
    const fullTimeYears = ftFact !== null && ftFact !== undefined && ftFact !== "" ? Number(ftFact) : parsed ? parsed.totals.fullTimeYears : 0;
    const internshipYears = parsed ? parsed.totals.internshipYears : 0;
    const titles = [...new Set([facts.currentTitle, ...((parsed && parsed.experience) || []).map((e) => e.title)].filter(Boolean))];
    const c = {
        facts, resume: parsed, resumeId: resumeDoc ? String(resumeDoc._id) : null, resumeFileName: resumeDoc ? resumeDoc.fileName : "",
        skills, fullTimeYears, internshipYears,
        fullTimeSource: ftFact !== null && ftFact !== undefined && ftFact !== "" ? "your answer" : parsed ? "resume dates" : "none",
        degree: facts.degree || "", education: (parsed && parsed.education) || [],
        titles, country: lower(facts.country || (parsed && parsed.contact.country) || "india"),
        certifications: (parsed && parsed.certifications.map((x) => x.name)) || facts.certifications || []
    };
    c.hash = sha(JSON.stringify([c.skills, c.fullTimeYears, c.internshipYears, c.degree, c.titles, c.country, c.resumeId])).slice(0, 16);
    return c;
}

async function primaryResume(owner) {
    return (await CandidateResume.findOne({ owner, primary: true }).lean()) || (await CandidateResume.findOne({ owner }).sort({ createdAt: -1 }).lean());
}

async function candidateOf(owner) {
    const s = await li.settingsOf(owner);
    const facts = li.profileOf(s);
    const resume = await primaryResume(owner);
    return buildCandidate(facts, resume);
}

/** The resume version for a job: the one whose categories' keywords appear in the title, else the primary. */
async function resumeForJob(owner, title, categories = {}) {
    const list = await CandidateResume.find({ owner }).select("fileName primary categories label size sha256 kind").lean();
    if (!list.length) return null;
    const t = lower(title);
    let best = null, bestHits = 0;
    for (const r of list) {
        let hits = 0;
        for (const cat of r.categories || []) for (const kw of categories[cat] || [cat]) if (kw && t.includes(lower(kw))) hits++;
        if (hits > bestHits) { best = r; bestHits = hits; }
    }
    return best || list.find((r) => r.primary) || list[0];
}

/** Facts the resume states that differ from the saved profile: shown to you to confirm, never written by themselves. */
function resumeFactDiff(facts, parsed) {
    if (!parsed) return [];
    const out = [];
    const add = (key, resumeValue, label) => { if (resumeValue !== undefined && resumeValue !== null && resumeValue !== "" && String(resumeValue) !== String(facts[key] ?? "")) out.push({ key, label, profile: facts[key] ?? null, resume: resumeValue }); };
    const c = parsed.contact || {};
    add("firstName", c.firstName, "First name");
    add("lastName", c.lastName, "Last name");
    add("email", c.email, "Email");
    add("phone", c.phone && c.phone.replace(/^\+?91/, ""), "Phone");
    const cur = (parsed.experience || []).find((e) => e.current);
    if (cur) { add("currentCompany", cur.company, "Current company"); add("currentTitle", cur.title, "Current title"); }
    const deg = (parsed.education || []).find((e) => e.cgpa);
    if (deg) add("cgpa", deg.cgpa, "CGPA");
    add("fullTimeExperienceYears", parsed.totals.fullTimeYears, "Full-time experience (years, from resume dates)");
    return out;
}

module.exports = { candidateOf, buildCandidate, primaryResume, resumeForJob, resumeFactDiff, factSkills };

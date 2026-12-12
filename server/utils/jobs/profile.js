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

/* ───────── which resume goes where ───────── */
const CITY_ALIASES = [["gurugram", "gurgaon"], ["bengaluru", "bangalore"], ["mumbai", "bombay", "navi mumbai", "thane"], ["delhi", "new delhi"], ["noida", "greater noida"],
    ["chennai", "madras"], ["kolkata", "calcutta"], ["pune"], ["hyderabad"], ["ahmedabad"], ["jaipur"], ["chandigarh", "mohali"], ["kochi", "cochin"], ["indore"], ["ncr", "delhi ncr", "delhi", "gurugram", "gurgaon", "noida", "faridabad", "ghaziabad"]];
const GENERIC_TITLE_WORDS = new Set(["developer", "engineer", "software", "associate", "junior", "intern", "trainee", "specialist", "i", "ii"]);
const has = (text, phrase) => new RegExp(`(^|[^a-z0-9+#])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9+#]|$)`).test(text);
const namesOf = (city) => { const c = lower(city).trim(); return [...new Set([c, ...CITY_ALIASES.filter((g) => g[0] === c || (g[0] !== "ncr" && g.includes(c))).flat()])]; };
const KNOWN_CITIES = [...new Set(CITY_ALIASES.flat())].filter((c) => c !== "ncr");

/** Does a job at this place suit a resume sent to these cities? No cities = anywhere; a place naming no city is not ruled out. */
function locationFits(cities, location, workplace = "") {
    const list = (cities || []).map((c) => lower(c).trim()).filter(Boolean);
    if (!list.length) return true;
    const at = lower(location);
    const remote = workplace === "remote" || /remote|work from home/.test(at);
    if (remote && list.includes("remote")) return true;
    const wanted = list.filter((c) => c !== "remote");
    if (wanted.some((c) => namesOf(c).some((n) => has(at, n)))) return true;
    // "India" or nothing at all: the city is unknown, so it is not left out (unless only remote work is wanted).
    return wanted.length > 0 && !remote && !KNOWN_CITIES.some((n) => has(at, n));
}

const termsOf = (r, categories = {}) => (r.categories || []).flatMap((c) => categories[c] || [c]).map((t) => lower(t).trim()).filter(Boolean);
/** How well a job title fits a resume's job titles: every word of one of them beats a single distinctive word. */
function titleHits(r, title, categories) {
    const t = lower(title);
    let hits = 0;
    for (const term of termsOf(r, categories)) {
        const words = term.split(/\s+/), key = words.filter((w) => !GENERIC_TITLE_WORDS.has(w));
        if (words.every((w) => has(t, w))) hits += 10;
        else if (key.length && key.every((w) => has(t, w))) hits += 1;
    }
    return hits;
}

/** The resume for a job among those switched on and sent to its city: best title fit, else the primary. null: no resume wants it. Pure. */
function pickResume(list, { title = "", location = "", workplace = "" } = {}, categories = {}) {
    const fits = (list || []).filter((r) => r.enabled !== false && locationFits(r.locations, location, workplace));
    if (!fits.length) return null;
    const scored = fits.map((r) => ({ r, n: titleHits(r, title, categories) })).sort((a, b) => b.n - a.n || Number(b.r.primary) - Number(a.r.primary));
    return scored[0].r;
}

const resumeList = (owner) => CandidateResume.find({ owner }).select("fileName primary categories locations enabled label size sha256 kind parsed").sort({ primary: -1, createdAt: 1 }).lean();

/** The resume version for a job (a job no resume wants, added by hand, takes the primary one). */
async function resumeForJob(owner, title, categories = {}, location = "", workplace = "") {
    const list = await resumeList(owner);
    return pickResume(list, { title, location, workplace }, categories) || list.find((r) => r.primary) || list[0] || null;
}

/** For scoring many jobs: -> (job) => the candidate as the resume picked for that job describes them. */
async function candidateFinder(owner, categories = {}) {
    const facts = li.profileOf(await li.settingsOf(owner));
    const list = await resumeList(owner);
    const main = list.find((r) => r.primary) || list[0] || null;
    const made = new Map();
    return (job) => {
        const r = pickResume(list, job, categories) || main, key = r ? String(r._id) : "";
        if (!made.has(key)) made.set(key, buildCandidate(facts, r));
        return made.get(key);
    };
}

/** The searches your resumes ask for: each job title in each of its cities. Pure. */
function resumeSearches(list) {
    const seen = new Set(), out = [];
    for (const r of (list || []).filter((x) => x.enabled !== false)) {
        const places = (r.locations || []).length ? r.locations : [""];
        for (const keywords of r.categories || []) for (const location of places) {
            const k = `${lower(keywords)}|${lower(location)}`;
            if (!keywords.trim() || seen.has(k)) continue;
            seen.add(k);
            out.push({ keywords: keywords.trim(), location: lower(location) === "remote" ? "" : location.trim(), on: true });
        }
    }
    return out.slice(0, 60);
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

module.exports = { candidateOf, buildCandidate, primaryResume, resumeForJob, resumeFactDiff, factSkills, locationFits, titleHits, pickResume, resumeList, candidateFinder, resumeSearches };

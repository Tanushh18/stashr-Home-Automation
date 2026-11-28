/*
 * The prebuilt part of the LinkedIn answer model: the questions Easy Apply forms ask most often, each with the profile fact that
 * answers it. These are the questions open-source Easy Apply helpers and recruiter guides list again and again (experience in
 * years, notice period, CTC, relocation, sponsorship, degree, skills...). The bank learns on top of this list: every answer you
 * give in Telegram or on the website, and every answer that went out in a sent application, is kept (see liBrain.js).
 *
 * A fact that is null is not known yet: the first form that asks it sends the question to Telegram, and your answer is kept.
 * Nothing personal is ever guessed (money, notice period, relocation, visa, gender, disability...).
 */

/** Facts read from the resume. Anything the resume does not say is null and is asked once in Telegram. */
const DEFAULT_PROFILE = {
    firstName: "Tanush",
    lastName: "Chawla",
    fullName: "Tanush Chawla",
    email: "tanushchawla16@gmail.com",
    phone: "8130483894",
    phoneCountry: "India (+91)",
    city: "Gurugram",
    state: "Haryana",
    country: "India",
    totalExperienceYears: 1,           // internships (Apr-Aug 2025) + CashKaro since July 2026
    currentCompany: "CashKaro",
    currentTitle: "Backend Developer",
    currentCtcAnnual: 300000,          // stipend INR 25,000 a month (resume)
    currentCtcMonthly: 25000,
    expectedCtcAnnual: 800000,         // your answer, 28 Nov 2026 (8 LPA)
    noticePeriodDays: 15,              // your answer, 28 Nov 2026
    canJoinImmediately: false,
    willingToRelocate: true,           // your answer, 28 Nov 2026
    openToOnsite: true,                // your Telegram answer, 28 Nov 2026 ("comfortable commuting to this job's location": Yes)
    openToHybrid: true,
    openToRemote: true,
    needsSponsorship: false,           // your answers file (linkedin-apply/answers.json)
    authorisedToWorkInIndia: true,
    degree: "B.Tech in Computer Science and Engineering (AI & Machine Learning)",
    university: "VIT Bhopal University",
    cgpa: 8.59,
    graduationYear: null,
    class12Percent: 90,
    class10Percent: 90,
    linkedin: "https://www.linkedin.com/in/tanush-chawla-57478728a/",
    github: "https://github.com/Tanushh18",
    portfolio: "https://ggnhome.onrender.com/",
    gender: null,
    nationality: "Indian",
    highestEducation: ["Bachelor's Degree", "B.Tech", "B.E. / B.Tech", "Bachelors", "Bachelor", "Graduate", "Undergraduate"],
    currentlyEmployed: true,
    headline: "Backend Developer @ CashKaro | AI/ML & Data Analytics | B.Tech CSE (AI & ML), VIT Bhopal | Microsoft AI-102 certified",
    // Cities you are in or can commute to every day (a "based in X?" question is Yes for these).
    homeArea: ["gurugram", "gurgaon", "delhi ncr", "ncr", "delhi", "new delhi", "haryana", "india", "noida", "faridabad"],
    // Years of hands-on use per skill. A skill on the resume counts as 1 year (the resume's work and projects); one that is not is 0.
    skillYears: {
        python: 2, sql: 1, "machine learning": 2, ml: 2, ai: 1, "artificial intelligence": 1, "data analysis": 1, "data analytics": 1, eda: 1,
        "scikit-learn": 1, sklearn: 1, pandas: 1, numpy: 1, matplotlib: 1, "power bi": 1, excel: 1, "node.js": 1, nodejs: 1, node: 1,
        "express.js": 1, express: 1, "react.js": 1, react: 1, "rest api": 1, "rest apis": 1, api: 1, mongodb: 1, mysql: 1, postgresql: 1,
        postgres: 1, git: 1, docker: 1, azure: 1, "microsoft azure": 1, jupyter: 1, langchain: 1, rag: 1, llm: 1, llms: 1, "generative ai": 1,
        genai: 1, "gen ai": 1, nlp: 0, javascript: 1, "c++": 1, flask: 1, backend: 1, "backend development": 1, regression: 1,
        classification: 1, clustering: 1, "deep learning": 0, tensorflow: 0, pytorch: 0, aws: 0, gcp: 0, kubernetes: 0, java: 0,
        spark: 0, hadoop: 0, tableau: 0, django: 0, fastapi: 0, "computer vision": 0, statistics: 1, "data science": 1, "vector database": 1,
        "web applications": 1, "web application": 1, "web development": 1, "web apps": 1, "full stack": 1, "rest": 1, "apis": 1,
        "software development": 1, "data visualization": 1, "data visualisation": 1, "openai": 1, "chatbot": 1, "chatbots": 1,
        "recommendation systems": 1, "html": 1, "css": 1, "typescript": 0, "golang": 0, "go": 0, "rust": 0, "kotlin": 0, "swift": 0,
        "php": 0, "ruby": 0, "scala": 0, "c#": 0, ".net": 0, "angular": 0, "vue": 0, "redis": 0, "kafka": 0, "airflow": 0,
        "snowflake": 0, "databricks": 0, "terraform": 0, "jenkins": 0, "linux": 1, "keras": 0, "opencv": 0, "hugging face": 0,
        "mlops": 0, "big data": 0, "jira": 1, "agile": 1, "scrum": 1, "ci/cd": 1, "github": 1
    },
    certifications: ["Microsoft Azure AI Apps and Agents Developer Associate (AI-102)", "Microsoft Azure AI Fundamentals (AI-900)", "Microsoft Azure Fundamentals (AZ-900)", "Google IT Support Professional Certificate"],
    resumeSummary: "AI/ML and data analytics practitioner with production backend experience (REST APIs, Node.js, Python, SQL, MongoDB). B.Tech CSE (AI & ML), VIT Bhopal, CGPA 8.59. Backend Developer at CashKaro (Jul 2026-now), IT Intern at Konverge Technologies (ML ticket categorisation), SDE Intern at Bluestock Fintech. Projects: AI real-estate platform with recommendation engine, network intrusion detection (scikit-learn, Flask, Docker), RAG research agent (LangChain, vector DBs). Microsoft AI-102, AI-900, AZ-900 certified."
};

/** Written answers you saved for the older apply script (linkedin-apply/answers.json): matched to similar questions like the bank. */
const SEED_QA = [
    { text: "tell us about one ai feature or system you built", answer: "I built a chatbot using python and openai api. I used the openai api to generate responses to user questions. I used the python to build the chatbot and the openai api to generate the responses." },
    { text: "if you had access to behavioral data", answer: "I had access to behavioral data. I used the data to build the chatbot. I used the data to generate the responses." },
    { text: "why do you want to join", answer: "I want to join because I want to learn and grow. I want to work on challenging projects and I want to work with a team of experts." },
];

const yn = (v) => (v === true ? "Yes" : v === false ? "No" : null);

/** Written answers built from the resume (cover letter / summary / why you / why us). */
const TEXTS = {
    summary: (p) => p.resumeSummary,
    whyMe: (p) => `I bring hands-on experience across the stack this role needs: production backend work at ${p.currentCompany} (REST APIs, Node.js, Python, SQL, MongoDB), machine learning projects end to end (scikit-learn, a network intrusion detector served with Flask and Docker, a recommendation engine), and LLM work with LangChain and RAG. I am Microsoft AI-102 certified, learn quickly, and care about shipping things that work in production.`,
    whyUs: () => "The role combines the things I enjoy most: building reliable backend systems and putting machine learning and AI into real products. I want to grow in a team that ships, and I believe my experience with Python, APIs, data and LLM tooling lets me contribute from the first weeks while learning a lot from the people here.",
};
const FOREIGN = /united states|\b(in|for) the u\.?s\.?a?\b|\busa\b|\bu\.s\.|united kingdom|\b(the )?uk\b|canada|australia|europe|\beu\b|germany|singapore|\buae\b|dubai|ireland|netherlands|new zealand|japan/;
const NOT_INDIA = (q) => FOREIGN.test(q) && !/\bindia\b/.test(q);

/**
 * Each rule: a pattern over the lower-cased question and what answers it. `fact` names the profile fact (asked in Telegram when it is
 * null); `answer(profile, q)` computes it. Order matters: the first matching rule wins.
 */
const RULES = [
    // "Rate yourself 1-10": from the years with the skill (2+ -> 8, 1 -> 7); a skill the resume does not have is asked.
    { key: "rate_skill", re: /scale of (1|one)|\b1 ?(-|to) ?10\b|out of 10|rate (yourself|your)/, answer: (p, q) => { const y = skillYears(p, q); return y === null || Number(y) === 0 ? null : Number(y) >= 2 ? "8" : "7"; } },
    { key: "years_skill2", re: /^(?:years of experience|years) (?:in|with|using) (.+?)\??$|^experience (?:in|with|using) (.+?) (?:\(years\)|in years)\??$/, answer: (p, q, m) => skillYears(p, m[1] || m[2]) },
    { key: "years_skill", re: /how many years.*(experience|work).*(with|in|using|of)\s+(.+?)\??$/, answer: (p, q, m) => skillYears(p, m[3]) },
    { key: "used_skill", re: /^((have|do|did) you (ever )?(have )?(any )?(worked|work|used|use|developed|built|deployed|maintained|hands-on|experience|know|familiar)\b|are you (familiar|experienced|proficient|skilled) (with|in)\b|(have|do) you have (any )?(working |hands-on |prior |practical )?(knowledge|exposure|experience) (of|with|in)\b|(prior |previous |hands-on )?experience (with|in|using)\b).*/, answer: (p, q) => { const hits = skillsIn(p, q); if (!hits.length) return null; return hits.filter((h) => h.yrs > 0).length * 2 >= hits.length ? "Yes" : "No"; } },
    { key: "years_total", re: /(total|overall|relevant|professional|work|it|industry) (it |industry )?(years of )?experience|years of (work |professional |total )?experience\??$|how (many|much) (years of )?experience do you have\??$/, fact: "totalExperienceYears", answer: (p) => num(p.totalExperienceYears) },
    { key: "notice", re: /notice period|how soon can you (join|start)|when can you (join|start)|earliest (joining|start) date|days.*notice/, fact: "noticePeriodDays", answer: (p) => num(p.noticePeriodDays) },
    { key: "join_within", re: /(join|start|available).*within (\d+) ?(days?|weeks?|months?)/, fact: "noticePeriodDays", answer: (p, q, m) => { if (p.noticePeriodDays === null || p.noticePeriodDays === undefined) return null; const d = Number(m[2]) * (/week/.test(m[3]) ? 7 : /month/.test(m[3]) ? 30 : 1); return Number(p.noticePeriodDays) <= d ? "Yes" : "No"; } },
    { key: "join_now", re: /(join|start) immediately|immediate joiner|available to (join|start) (immediately|now)/, fact: "canJoinImmediately", answer: (p) => yn(p.canJoinImmediately) },
    { key: "current_ctc_month", re: /current.*(monthly|per month).*(ctc|salary|stipend|compensation)|current (stipend)/, fact: "currentCtcMonthly", answer: (p, q) => money(p.currentCtcMonthly, q) },
    { key: "current_ctc", re: /current.*(ctc|salary|compensation|package|pay)|present (ctc|salary)|cctc/, fact: "currentCtcAnnual", answer: (p, q) => money(p.currentCtcAnnual, q) },
    { key: "expected_ctc_month", re: /expect.*(monthly|per month|\/ ?month|a month|stipend)|monthly.*expect/, fact: "expectedCtcAnnual", answer: (p) => (p.expectedCtcAnnual ? String(Math.round(Number(p.expectedCtcAnnual) / 12)) : null) },
    { key: "expected_ctc", re: /expect.*(ctc|salary|compensation|package|pay)|ectc|salary expectation|desired (salary|pay|compensation)/, fact: "expectedCtcAnnual", answer: (p, q) => money(p.expectedCtcAnnual, q) },
    { key: "relocate", re: /relocat/, fact: "willingToRelocate", answer: (p) => yn(p.willingToRelocate) },
    { key: "onsite", re: /(on-?site|in office|work from (the )?office|commut).*\?|(working|to work|work) (from|in|at) (the |our |your )?([a-z]+ )?office/, fact: "openToOnsite", answer: (p) => yn(p.openToOnsite) },
    { key: "hybrid", re: /hybrid/, fact: "openToHybrid", answer: (p) => yn(p.openToHybrid) },
    { key: "remote", re: /remote/, fact: "openToRemote", answer: (p) => yn(p.openToRemote) },
    // Work rights are for India: another country (the US, the UK...) is No, and sponsorship there is Yes.
    { key: "authorised", re: /(legally )?(authori[sz]ed|eligible|permitted) to work|work authori[sz]ation|right to work/, fact: "authorisedToWorkInIndia", answer: (p, q) => (NOT_INDIA(q) ? "No" : yn(p.authorisedToWorkInIndia)) },
    { key: "sponsorship", re: /sponsor|visa/, fact: "needsSponsorship", answer: (p, q) => (NOT_INDIA(q) ? "Yes" : yn(p.needsSponsorship)) },
    { key: "citizen_yn", re: /(are you an? )?(indian citizen|citizen of india)/, answer: () => "Yes" },
    { key: "citizenship", re: /citizenship|nationality/, answer: (p) => [p.nationality, "India"] },
    { key: "bachelors", re: /(completed|have|hold|possess).*(bachelor|b\.?tech|b\.?e\b|undergraduate|graduat).*degree|bachelor'?s degree\??$/, answer: () => "Yes" },
    { key: "masters", re: /master'?s degree|m\.?tech|mba|post-?graduat/, answer: () => "No" },
    { key: "phd", re: /\bph\.?d\b|doctorate/, answer: () => "No" },
    { key: "highest_edu", re: /highest (level of )?(education|qualification|degree)|education level|qualification\??$/, answer: (p) => p.highestEducation },
    { key: "grad_year", re: /(graduation|passing|passout|pass out) year|year of (graduation|passing)|when did you graduate/, fact: "graduationYear", answer: (p) => num(p.graduationYear) },
    { key: "cgpa", re: /cgpa|gpa|grade point|percentage in (graduation|b\.?tech|degree)/, fact: "cgpa", answer: (p) => num(p.cgpa) },
    { key: "class12", re: /(12th|xii|class 12|higher secondary).*(percent|marks|score|%)|(percent|marks|score).*(12th|xii|class 12|higher secondary)/, fact: "class12Percent", answer: (p) => num(p.class12Percent) },
    { key: "class10", re: /(10th|class 10|secondary|ssc).*(percent|marks|score|%)|(percent|marks|score).*(10th|class 10|ssc)/, fact: "class10Percent", answer: (p) => num(p.class10Percent) },
    { key: "university", re: /university|college|institute|alma mater/, answer: (p) => p.university },
    { key: "degree", re: /^degree\b|degree name|which degree|what (is|was) your degree|field of study|specialization|major/, answer: (p) => p.degree },
    { key: "based_in", re: /^(are you|do you) (currently )?(based|located|living|live|residing|reside) in (.+?)\??$/, answer: (p, q, m) => ((p.homeArea || []).some((c) => m[4].includes(c)) ? "Yes" : null) },
    { key: "city", re: /(current|present) (city|location)|where (are you|do you) (currently )?(located|live|based)|which city|^location\b|^city\b/, fact: "city", answer: (p) => p.city },
    { key: "state", re: /^state\b|which state/, answer: (p) => p.state },
    { key: "country", re: /^country\b(?! code)|which country/, answer: (p) => p.country },
    { key: "linkedin", re: /linkedin (profile|url)/, fact: "linkedin", answer: (p) => p.linkedin },
    { key: "github", re: /github/, fact: "github", answer: (p) => p.github },
    { key: "portfolio", re: /portfolio|personal (website|site|url)|^website\b/, fact: "portfolio", answer: (p) => p.portfolio },
    { key: "gender", re: /gender|pronoun/, fact: "gender", answer: (p) => p.gender },
    { key: "first_name", re: /^first name/, answer: (p) => p.firstName },
    { key: "last_name", re: /^(last|sur) ?name/, answer: (p) => p.lastName },
    { key: "full_name", re: /^(your )?(full )?name\b(?! of)/, answer: (p) => p.fullName },
    { key: "email", re: /e-?mail/, answer: (p) => p.email },
    { key: "phone", re: /(mobile|phone|contact) (phone )?number/, answer: (p) => p.phone },
    { key: "current_company", re: /(current|most recent|latest|present|last) (company|employer|organi[sz]ation)|name of (your )?(current |present )?(company|employer|organi[sz]ation)/, answer: (p) => p.currentCompany },
    { key: "current_title", re: /current (job )?(title|designation|role)/, answer: (p) => p.currentTitle },
    { key: "employed", re: /currently (employed|working)/, answer: (p) => yn(p.currentlyEmployed) },
    { key: "fresher", re: /\bfresher\b/, answer: (p) => (Number(p.totalExperienceYears) > 0 ? "No" : "Yes") },
    { key: "student", re: /(currently a|are you a) student|currently (studying|enrolled|pursuing)/, answer: () => "No" },
    { key: "english", re: /(proficien|fluent|comfortable|communicat|speak|rate).*(english)|english.*(proficien|level|communicat)/, answer: (p, q) => (/level|proficien|rate/.test(q) ? ["Professional", "Fluent", "Full professional proficiency", "Professional working proficiency", "Advanced", "Yes"] : ["Yes", "Professional", "Fluent"]) },
    { key: "hindi", re: /hindi/, answer: (p, q) => (/level|proficien/.test(q) ? ["Native or bilingual", "Native", "Fluent", "Yes"] : ["Yes", "Native or bilingual", "Native"]) },
    { key: "background_check", re: /background (check|verification)|drug (test|screen)/, answer: () => "Yes" },
    { key: "shift", re: /(rotational|night|uk|us) shift/, fact: null, answer: () => null },
    { key: "certified_other", re: /(aws|amazon|google cloud|gcp|oracle|cisco|pmp|salesforce).*certif|certif.*(aws|amazon|google cloud|gcp|oracle|cisco|pmp|salesforce)/, answer: () => "No" },
    { key: "certified_azure", re: /(azure|microsoft).*certif|certif.*(azure|microsoft)/, answer: () => "Yes" },
    { key: "agile", re: /agile|scrum|lean team/, answer: () => "Yes" },
    { key: "certified_any", re: /(any|hold|have) (a |any )?(professional |relevant )?certificat/, answer: (p) => ((p.certifications || []).length ? "Yes" : "No") },
    { key: "heard", re: /how did you (hear|find|come across|learn)|where did you (hear|find|see)|source of (this )?(application|job|opening)/, answer: () => ["LinkedIn", "Linkedin", "Job board", "Online"] },
    { key: "worked_here", re: /(previously|ever|before) (worked|been employed) (for|with|at)|worked (for|with|at) (us|this company|our company) before|former employee|ex-?employee/, answer: () => "No" },
    { key: "referred", re: /^(were|are|have) you (been )?referred|referred by/, answer: () => "No" },
    { key: "headline", re: /^headline\b|linkedin headline|professional headline/, answer: (p) => p.headline },
    { key: "summary", re: /cover letter|^summary\b|professional summary|tell (us|me) about yourself|describe yourself|introduce yourself|about yourself/, answer: (p) => TEXTS.summary(p) },
    { key: "why_me", re: /why should (we|i) hire you|why are you (a good|the right|the best) (fit|candidate)|what makes you (a good|the right|suitable)|why (would|should) we (hire|select|choose) you/, answer: (p) => TEXTS.whyMe(p) },
    { key: "why_us", re: /why do you want to (join|work)|why (are you interested|this (role|company|position))|what interests you|why (our|this) company/, answer: (p) => TEXTS.whyUs(p) },
    { key: "terms", re: /(agree|consent|acknowledge|confirm).*(terms|privacy|information|accurate|true)/, answer: () => "Yes" },
    { key: "disability", re: /disabilit|veteran|ethnicity|race|caste|religion/, fact: null, answer: () => null }
];

function num(v) { return v === null || v === undefined || v === "" ? null : String(v); }

/** A rupee amount in the unit the question asks for: "in lakhs" / "LPA" -> 3, "in thousands" / "in k" -> 300, else rupees. */
function money(v, q) {
    const n = Number(v);
    if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return null;
    const s = String(q || "").toLowerCase();
    const round = (x) => String(Math.round(x * 100) / 100);
    if (/lakh|lakhs|\blacs?\b|\blpa\b|\bl\.p\.a|\bin l\b/.test(s)) return round(n / 100000);
    if (/in thousands|\(in k\)|\bin k\b|\bk\/month/.test(s)) return round(n / 1000);
    return String(n);
}

/** Every profile skill named in the phrase (a name inside a longer named one, like "ml" in "machine learning", counts once). */
function skillsIn(p, phrase) {
    const s = String(phrase || "").toLowerCase().replace(/[?*:]/g, " ");
    const hits = [];
    for (const [name, yrs] of Object.entries(p.skillYears || {})) {
        const re = new RegExp(`(^|[^a-z0-9+#.])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9+#]|$)`);
        if (re.test(s)) hits.push({ name, yrs: Number(yrs) });
    }
    return hits.filter((h) => !hits.some((o) => o !== h && o.name.length > h.name.length && o.name.includes(h.name)));
}

/** Years with a skill: the longest skill name of the profile found in the question; 0 for a skill the resume does not have. */
function skillYears(p, phrase) {
    const s = String(phrase || "").toLowerCase().replace(/[?*:]/g, " ").trim();
    let best = null;
    for (const [name, yrs] of Object.entries(p.skillYears || {})) {
        const re = new RegExp(`(^|[^a-z0-9+#.])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9+#]|$)`);
        if (re.test(s) && (!best || name.length > best.name.length)) best = { name, yrs };
    }
    if (best) return String(best.yrs);
    return null;   // an unknown skill: the model or you decide (never a made-up number)
}

/**
 * Prebuilt answer for one question. -> { key, answer } with answer null when a fact is missing (it is then asked in Telegram), or
 * null when no rule knows this question.
 */
function seedAnswer(question, profile) {
    const q = String(question || "").toLowerCase().replace(/\s+/g, " ").replace(/\*+\s*$/, "").trim();
    for (const r of RULES) {
        const m = r.re.exec(q);
        if (!m) continue;
        const a = r.answer(profile, q, m);
        if (r.key === "years_skill" && a === null) return null;                              // a skill the resume does not name: the model or you decide (never "total experience")
        if ((r.key === "used_skill" || r.key === "rate_skill" || r.key === "based_in") && a === null) continue;                                  // unknown skill: let the next rules / the model look at it
        return { key: r.key, fact: r.fact || null, answer: a === undefined ? null : a };
    }
    return null;
}

module.exports = { SEED_QA, DEFAULT_PROFILE, RULES, TEXTS, seedAnswer, skillYears, skillsIn, money };

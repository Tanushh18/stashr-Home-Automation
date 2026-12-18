/*
 * Field mapping for company application forms: for every field the laptop worker found on a page it decides what to do, how
 * sure it is, and where the answer came from. The answer bank, the prebuilt rules and the AI step are the same ones the LinkedIn and
 * Naukri appliers use (utils/liBrain.js, utils/liSeed.js); what is added here is what company sites need on top:
 *
 *   - honeypot / prompt-injection fields are never filled ("if you are an AI…", hidden bot traps such as Workday's "beecatcher");
 *   - file fields: the resume is uploaded by the worker itself; other documents are left to you;
 *   - voluntary self-identification (gender, race, veteran, disability…) is declined when the form allows it, never guessed;
 *   - eligibility answers depend on the country (the job's, or the one the question names): India comes from your saved facts; any other
 *     country uses profile.workAuthorization = { "<country>": { authorised, sponsorship } } when saved, else the honest default for an
 *     Indian citizen: not authorised, needs sponsorship;
 *   - legal declarations (criminal record, non-compete, government official, age…) are answered only from your own saved answers;
 *   - consent / attestation boxes are ticked only when you allowed it (settings.autoAcceptPrivacyConsent), otherwise they are filled
 *     for your review but block automatic submission.
 *
 * answerFields(owner, { fields, job, settings }) -> { answers: [...], pending: [...], autoBlockers: [...] }
 *   answer: { key, action: fill|skip|upload_resume|manual, value, source, confidence (0..1), verified, sensitive, category, reason }
 */
const brain = require("../liBrain");
const li = require("../linkedin");
const LiQuestion = require("../../models/liQuestion");
const { lower, countryOf } = require("./text");
const { fitOptions, CHOICE_KINDS, MULTI_KINDS, COMPLETE_LIST_MAX } = require("./options");

const HONEYPOT = /(if you are (an? )?(ai|bot|language model|llm|automated)|ignore (all |any )?(previous|prior) instructions|leave (this|it) (field )?(blank|empty)|do not fill|don'?t fill|bots? only|beecatcher|honeypot|for robots)/i;
const EEO = /\b(gender|sex\b|pronouns?|race|racial|ethnicity|ethnic|hispanic|latino|veteran|disability|disabled|sexual orientation|transgender|lgbtq?|self[- ]identif|eeo|equal (employment )?opportunity|voluntary (self|disclosure))/i;
const DECLINE = /(decline|prefer not|don'?t wish|do not wish|not to (answer|say|disclose)|choose not|rather not|i don'?t want)/i;
const AUTH = /(legally )?(authori[sz]ed|eligible|permitted|entitled) to (lawfully |legally )?work|work authori[sz]ation|right to work|work permit|employment eligibility/i;
const SPONSOR = /sponsor|visa\b|immigration/i;
const LEGAL = /(criminal|convict|felony|misdemeano|\barrest|offen[cs]e|non[- ]?compete|restrictive covenant|non[- ]?solicit|garden leave|government (official|employee)|public official|politically exposed|debarred|security clearance|\b18 years|at least 18|over the age|date of birth|\bage\b|employment agreements?|post[- ]employment|contractual (obligation|restriction)|sanction|export control|embargo|\bofac\b|\bitar\b|\bcitizen(ship)?\b|permanent resident|green card|asylum|refugee)/i;
const CONSENT = /(consent|i agree|agree to|i accept|accept the|acknowledge|privacy (notice|policy|statement)|data (processing|protection|retention)|terms (and|&) conditions|i certify|i confirm|i declare|attest|true and (accurate|correct)|to the best of my knowledge|gdpr|i have read)/i;
const ACCEPTS = /^(yes,? )?(i )?(agree|accept|acknowledged?|consent)\b/i;
const ruleAnswers = require("./ruleAnswers");
const MONEY = /(salary|ctc|compensation|pay\b|remuneration|stipend|package)/i;
const COVER = /cover ?letter/i;
const RESUME = /\b(resume|résumé|cv|curriculum vitae)\b/i;
const NAME_PART = { first: /^(legal )?first name|^given name|^forename/i, last: /^(legal )?(last|family|sur) ?name/i, preferred: /^preferred (first )?name|^nick ?name/i, full: /^(your |legal |full |candidate )?(full )?name\b(?! of)|^(your )?(legal |full )?(first and last|first & last|full legal|legal full) name\b|^(your )?legal name\b/i };

const BANK_SOURCES = new Set(["telegram", "web", "learned"]);

/** Form kind -> the answer model's kind (utils/liBrain.js). */
function brainKind(f) {
    switch (f.kind) {
        case "number": return "number";
        case "select": case "combobox": return "select";
        case "radio": return "choice";
        case "checkbox": return "check";
        case "checkboxes": case "multiselect": return "multi";
        default: return "text";
    }
}

/** Which policy bucket a field label belongs to (most specific first). */
function categoryOf(f) {
    const l = `${f.label || ""} ${f.section || ""}`;
    if (f.honeypot || HONEYPOT.test(l)) return "honeypot";
    // "Citizen of Cuba / Iran / North Korea / Syria?": a plain fact (an Indian citizen: No), not a legal declaration.
    if (/\b(citizen|national|resident)\b.*\b(cuba|iran|north korea|syria|crimea|sudan)\b/i.test(l) && !EEO.test(l)) return "general";
    if (f.kind === "file") return COVER.test(l) ? "cover_letter_file" : RESUME.test(l) || /attach|upload/i.test(l) && !/transcript|portfolio|certificate|photo|id proof/i.test(l) ? "resume" : "other_file";
    // An "I agree / acknowledge" box is consent even inside a "Voluntary Disclosures" section: judged by its own label first.
    if (f.kind === "checkbox" && CONSENT.test(f.label || "") && !EEO.test(f.label || "")) return "consent";
    if (EEO.test(l)) return "eeo";
    if (AUTH.test(l)) return "work_authorisation";
    if (SPONSOR.test(l)) return "sponsorship";
    if (LEGAL.test(l)) return "legal";
    if (f.kind === "checkbox" && CONSENT.test(l)) return "consent";
    if (CONSENT.test(l) && /^(i |by )/i.test(f.label || "")) return "consent";
    // A privacy / terms question answered from a list ("I Agree"): the same answer every time, never the AI model's.
    if (CONSENT.test(l) && (f.options || []).some((o) => /^(yes,? )?(i )?(agree|accept|consent|acknowledge)\b/i.test(String(o).trim()))) return "consent";
    if (COVER.test(l)) return "cover_letter_text";
    // A box whose only choice is "Acknowledged" / "I agree" is a consent, whatever its heading says.
    if ((f.options || []).length === 1 && ACCEPTS.test(String(f.options[0]).trim())) return "consent";
    if (MONEY.test(l)) return "compensation";
    return "general";
}

/** Facts that answer identity fields directly (verified: they are your saved profile values). */
function identityAnswer(f, p) {
    const label = String(f.label || "").replace(/\*/g, "").trim();
    const l = lower(label);
    const t = f.inputType || "";
    if (/^vorname\b/.test(l)) return p.firstName;
    if (/^(nachname|familienname)\b/.test(l)) return p.lastName;
    if (/^이메일$|^e-?mail-?adresse$/.test(l)) return p.email;
    if (NAME_PART.first.test(label)) return p.firstName;
    if (NAME_PART.last.test(label)) return p.lastName;
    if (NAME_PART.preferred.test(label)) return p.firstName;
    if (NAME_PART.full.test(label)) return p.fullName;
    if (t === "email" || /^(your |primary )?e-?mail( address)?$/.test(l)) return p.email;
    if (t === "tel" || /^(mobile |cell |contact )?phone( number)?$|^mobile( number)?$/.test(l)) return p.phone;
    if (/linkedin/.test(l) && (t === "url" || /url|profile|link/.test(l) || l === "linkedin")) return p.linkedin;
    if (/github/.test(l)) return p.github;
    if (!/open[- ]source/.test(l) && /projects?\b.{0,30}\b(links?|urls?|website)\b|\b(links?|urls?|website)\b.{0,30}\bprojects?\b/.test(l)) return p.projectUrl;
    if (/^(personal )?(website|portfolio)( url| link)?$|^other website$/.test(l)) return p.portfolio;
    return null;
}

/** The posting location chooses the city line; it is never a full street address. */
function locationProfile(profile, job = {}) {
    const bengaluruRole = /\b(bengaluru|bangalore)\b/i.test(String(job.location || ""));
    if (!profile.homeCity) return profile;
    const alt = bengaluruRole && profile.bengaluruYes && profile.altCity;
    return { ...profile, city: alt ? profile.altCity : profile.homeCity, state: alt ? profile.altState : profile.homeState };
}

/** Questions your saved facts settle by themselves, so they are never put to you or to a model. */
function factAnswer(f, p) {
    const l = lower(String(f.label || "").replace(/\*/g, "")).trim();
    const has = (list, name) => (list || []).some((x) => lower(x).includes(name) || name.includes(lower(x)));
    let m;
    if (!(f.options || []).length && /^(?:(?:current|present) )?city$|^which city|^what city|^your current city$/.test(l)) return p.city;
    if (!(f.options || []).length && !/e-?mail/.test(l) && /\b(address|street address|address line\s*[12]?|mailing address|residential address)\b/.test(l)) return [p.city, p.state].filter(Boolean).join(", ");
    if (!(f.options || []).length && /^(?:current |present )?location$|where are you (?:currently )?(?:located|based)$/.test(l)) return [p.city, p.state].filter(Boolean).join(", ");
    if (!(f.options || []).length && /\bstate\b.*(located|reside|live|based)|^(?:(?:current|present) )?state( \/ province)?$|^which state/.test(l)) return p.state;
    if (/country (of (your )?(current )?residence|where you (currently )?(reside|live))|current country|where do you (currently )?reside|countr(y|ies)( or countries)? you anticipate working/.test(l)) return p.country;
    if ((m = l.match(/^(?:are you (?:currently )?(?:living|located|based|residing|staying)|do you (?:currently )?(?:live|reside|stay)) in (the )?(.+?)\?/))) return (p.homeArea || []).some((c) => m[2].includes(c)) ? "Yes" : "No";
    if (/^do you (currently )?(live|reside|stay) (here|nearby|locally|in (this|the same) (city|area|location))\b/.test(l)) return "Yes";
    if ((m = l.match(/^have you (ever )?(been employed|worked|previously worked)( (by|at|for)) (.+?)( before| previously| in the past)?( or (an? |any of its )?[a-z ]*affiliates?)?\?/)) && p.employers) return has(p.employers, m[5].trim()) ? "Yes" : "No";
    if (/opt[- ]?in.*(whatsapp|sms|text message|marketing)/.test(l)) return "No";
    // Citizen of a sanctioned country (Cuba, Iran, North Korea, Syria...): an Indian citizen, so No.
    if (/\b(citizen|national|resident)\b.*\b(cuba|iran|north korea|syria|crimea|donetsk|luhansk|sudan|russia|belarus)\b/.test(l)) return "No";
    // "Would you like to be contacted about future opportunities?": yes, that is the point of applying.
    if (/contacted (about|regarding|for).{0,30}(future|other|similar|upcoming).{0,30}(job|opportunit|role|position)/.test(l)) return "Yes";
    if (!(f.options || []).length && /^(what is )?your (current )?(work |job |office )?location\??$|^current (work |job )?location\??$/.test(l)) return [p.city, p.state].filter(Boolean).join(", ");
    if (/^(school|university|college)( name)?$/.test(l)) return p.university;
    if (/^(what(['’]s| is) )?your primary programming language\b/.test(l)) return "Python";
    return null;
}

/**
 * Location and status questions whose answer must be one of the form's own options: the city, the state or the country in the order that
 * fits (a "LOCATION" list of "Remote - US / Bengaluru, India" takes Bengaluru; a state list takes Haryana or Karnataka), and "I am not a
 * U.S. person". Returns the option text or null. Pure.
 */
function locationChoice(f, p) {
    const l = lower(String(f.label || "").replace(/\*/g, "")).trim();
    const options = (f.options || []).map(String);
    if (!options.length) return null;
    const pick = (cands) => {
        for (const c of cands.filter(Boolean)) {
            const r = fitOptions(String(c), { ...f, options });
            if (r && r.ok) return String(r.value);
        }
        return null;
    };
    if (/\bu\.?s\.? person\b/.test(l) || options.some((o) => /\bu\.?s\.? person\b/i.test(o))) {
        return options.find((o) => /\bnot\b|\bnon[- ]/i.test(o) && /u\.?s\.?|united states/i.test(o)) || null;
    }
    if (/\bstate\b.*(located|reside|live|based|province)|^(current |present )?state\b|which state/.test(l)) return pick([p.state]);
    if (/^(current |present )?(location|city)\b|where (are you|do you) (currently )?(located|live|based)|which city|current location/.test(l)) {
        const city = pick([p.city, p.city + ", " + p.state, p.state]);
        if (city) return city;
        return options.find((o) => lower(o.trim()) === lower(String(p.country || ""))) || null;
    }
    return null;
}

/** "Yes"/"No" for a country-dependent eligibility question, or null (= ask you). */
function eligibility(category, jobCountry, p, label = "") {
    // A question that names a country ("... in the United States") is about that country, whatever the job's location says.
    const named = countryOf(label);
    const country = named && named !== "india" ? named : jobCountry || "";
    if (!country || country === "india") {
        if (category === "work_authorisation") return p.authorisedToWorkInIndia === true ? "Yes" : p.authorisedToWorkInIndia === false ? "No" : null;
        if (category === "sponsorship") return p.needsSponsorship === false ? "No" : p.needsSponsorship === true ? "Yes" : null;
    }
    // Abroad with no facts saved for that country: you are an Indian citizen with no right to work there, so the honest answer is
    // "not authorised, needs sponsorship" (never a made-up "Yes"). Facts saved for the country always win.
    const saved = (p.workAuthorization || {})[country] || { authorised: false, sponsorship: true };
    if (category === "work_authorisation" && typeof saved.authorised === "boolean") return saved.authorised ? "Yes" : "No";
    if (category === "sponsorship" && typeof saved.sponsorship === "boolean") return saved.sponsorship ? "Yes" : "No";
    return null;
}

/**
 * Date inputs need YYYY-MM-DD. A notice-period answer ("30" days) for "earliest start date" becomes today + 30 days (India time);
 * dd/mm/yyyy becomes ISO. Anything else is left as it is and fails validation (the question then goes to you).
 */
function fitDate(value, f, now = new Date()) {
    if (!(f.inputType === "date" || f.kind === "date")) return value;
    const s = String(value ?? "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const ist = (d) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
    if (/^\d{1,3}$/.test(s) && /(start|join|available|notice|begin)/i.test(f.label || "")) return ist(new Date(now.getTime() + Number(s) * 86400000));
    if (/^(yes|immediately|immediate)$/i.test(s) && /(start|join|available)/i.test(f.label || "")) return ist(now);
    const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m && Number(m[2]) <= 12 && Number(m[1]) <= 31) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return s;
}

function validate(value, f) {
    if (value === null || value === undefined) return { ok: false, why: "no value" };
    const s = String(value);
    if (!s.trim()) return { ok: false, why: "empty" };
    // A saved "answer" that is really the question or a dropdown's prompt, and a bare number where a description is asked.
    if (/select an option/i.test(s) || (s.includes("?") && s.length > 8 && String(f.label || "").toLowerCase().includes(s.slice(0, 20).toLowerCase()))) return { ok: false, why: "that is the question, not an answer" };
    if (/\b(summary|describe|explain|tell us|reason for)\b/i.test(f.label || "") && /^(\d+(\.\d+)?|yes|no)$/i.test(s.trim())) return { ok: false, why: "a description is asked for" };
    if (f.maxLength && s.length > f.maxLength) return { ok: false, why: `longer than ${f.maxLength} characters` };
    if (f.inputType === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return { ok: false, why: "not an email address" };
    if ((f.inputType === "number" || f.kind === "number") && !/^-?\d+(\.\d+)?$/.test(s)) return { ok: false, why: "not a number" };
    if (f.inputType === "url" && !/^https?:\/\//.test(s)) return { ok: false, why: "not a URL" };
    if ((f.inputType === "date" || f.kind === "date") && !/^\d{4}-\d{2}-\d{2}$/.test(s)) return { ok: false, why: "not a date" };
    // Every choice field with a complete option list: the answer must BE one of its options (searchable lists sent cut short are
    // checked by the worker, which proves its pick on the page).
    const opts = f.options || [];
    if (opts.length && opts.length <= COMPLETE_LIST_MAX) {
        if (CHOICE_KINDS.has(f.kind) && !opts.includes(s)) return { ok: false, why: "not one of the options" };
        if (MULTI_KINDS.has(f.kind) && !s.split(/\s*,\s*/).every((x) => opts.includes(x) || opts.some((o) => o === s))) return { ok: false, why: "not one of the options" };
    }
    return { ok: true };
}

const out = (f, o) => ({ key: f.key, label: String(f.label || "").slice(0, 300), kind: f.kind, required: Boolean(f.required), action: "fill", value: null, source: "none", confidence: 0, verified: false, sensitive: false, category: "general", reason: "", ...o });

/**
 * @param fields  [{ key, label, kind, inputType, options, required, placeholder, maxLength, section, honeypot, value }]
 * @param job     { title, company, country, location }
 * @param settings JobAutopilotSettings (autoAcceptPrivacyConsent)
 * @param complete injectable model call (tests); defaults to the server's providers through liBrain
 */
/** brain.answerField, giving up on the models when the form's time is used up (saved answers and rules still apply). */
async function withinBudget(field, opts, deadline, longWait) {
    const left = deadline - Date.now();
    // The tablet keeps the page open: the local models get the time, less what Groq needs after them.
    if (longWait) opts = { ...opts, localMs: Math.max(0, left - 30000) };
    if (left <= 0) return brain.answerField(field, { ...opts, complete: noModel });
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, left, "late"); });
    try {
        const r = await Promise.race([brain.answerField(field, opts), late]);
        return r === "late" ? await brain.answerField(field, { ...opts, complete: noModel }) : r;
    } finally { clearTimeout(timer); }
}

/** How long the tablet is held for AI answers on one form. Past this the form is parked (needs_input) with the slow questions saved:
 *  the local models keep working on them in the background (utils/linkedin.js pending-question sweep) and the form returns to the
 *  line once they are answered, while the tablet moves on to the next form. */
const AI_BUDGET_MS = (Number(process.env.JOBS_AI_BUDGET_MS) || 15) * 1000;
const noModel = async () => null;

async function answerFields(owner, { fields = [], job = {}, settings = {}, complete, remember = true, aiBudgetMs = AI_BUDGET_MS, overrides = [], longWait = false } = {}) {
    const same = (a) => String(a || "").replace(/\s+/g, " ").replace(/\*/g, "").trim().toLowerCase();
    const mine = new Map((overrides || []).map((o) => [same(o.label), o.value]));
    const deadline = Date.now() + aiBudgetMs;
    const s = await li.settingsOf(owner);
    const profile = li.profileOf(s);
    const locationFacts = locationProfile(profile, job);
    // A dropdown's prompt once saved as an "answer" is left out, so your profile answers that question instead.
    const bank = (await LiQuestion.find({ owner }).lean()).filter((q) => !/select an option/i.test(String(q.answer || "")))
        .map((q) => (q.answer && profile.portfolio ? { ...q, answer: String(q.answer).replace(require("../liSeed").OLD_SITE, profile.portfolio) } : q));
    const jobCountry = job.country || countryOf(job.location || "");
    const answers = [], pending = [], autoBlockers = [];

    for (const raw of fields.slice(0, 80)) {
        const f = { key: String(raw.key || ""), label: String(raw.label || "").slice(0, 400), kind: String(raw.kind || "text"), inputType: String(raw.inputType || ""), options: Array.isArray(raw.options) ? raw.options.slice(0, 60).map(String) : [], required: Boolean(raw.required), maxLength: Number(raw.maxLength) || 0, section: String(raw.section || "").slice(0, 120), honeypot: Boolean(raw.honeypot), value: String(raw.value || "").slice(0, 300) };
        const category = categoryOf(f);
        if (category === "honeypot") { answers.push(out(f, { action: "skip", category, reason: "Bot trap / instruction aimed at AI tools: never filled." })); continue; }
        if (category === "resume") { answers.push(out(f, { action: "upload_resume", category, source: "resume", confidence: 1, verified: true })); continue; }
        if (category === "cover_letter_file" || category === "other_file") {
            const a = out(f, { action: f.required ? "manual" : "skip", category, reason: f.required ? "A document other than the resume is required: attach it yourself." : "Optional document: left empty." });
            answers.push(a); if (f.required) autoBlockers.push(`Required document "${f.label}"`); continue;
        }
        // What you corrected on the website for this application wins.
        const own = mine.get(same(f.label));
        const ownFit = own !== undefined ? fitOptions(String(own), f) : null;
        if (ownFit && ownFit.ok) { answers.push(out(f, { value: String(ownFit.value), source: "user", confidence: 1, verified: true, category })); continue; }
        // Identity and links: straight from the saved profile.
        // (A choice field takes it only as one of its own options: an email is never offered to a Yes / No list.)
        const idRaw = category === "general" ? identityAnswer(f, profile) : null;
        const idFit = idRaw ? fitOptions(String(idRaw), f) : null;
        if (idFit && idFit.ok) { answers.push(out(f, { value: String(idFit.value), source: "profile", confidence: 1, verified: true, category: "identity" })); continue; }
        const locFit = category === "general" || /\bu\.?s\.? person\b/i.test(`${f.label || ""} ${(f.options || []).join(" ")}`) ? locationChoice(f, locationFacts) : null;
        if (locFit) { answers.push(out(f, { value: locFit, source: "profile", confidence: 1, verified: true, category })); continue; }
        const fact = category === "general" ? factAnswer(f, locationFacts) : null;
        const factFit = fact ? fitOptions(String(fact), f) : null;
        if (factFit && factFit.ok) { answers.push(out(f, { value: String(factFit.value), source: "profile", confidence: 1, verified: true, category })); continue; }

        // More rules from the saved facts: notice, comfort with on-site, languages, degree, ranges, skills the resume never names (0 / No).
        const ruled = category === "general" ? ruleAnswers.ruleAnswer(f, locationFacts, job) : null;
        const ruledFit = ruled ? fitOptions(String(fitDate(ruled, f)), f) : null;
        if (ruledFit && ruledFit.ok && validate(String(ruledFit.value), f).ok) { answers.push(out(f, { value: String(ruledFit.value), source: "profile", confidence: 1, verified: true, category, reason: "rule from your saved facts" })); continue; }

        if (category === "eeo") {
            const known = brain.identityAnswer({ label: f.label, kind: f.kind, options: f.options || [] }, profile);
            if (known) { answers.push(out(f, { value: known.answer, source: "profile", confidence: 1, verified: true, category, sensitive: true, reason: "From the identity facts you gave." })); continue; }
            const decline = f.options.find((o) => DECLINE.test(o));
            if (decline) answers.push(out(f, { value: decline, source: "policy", confidence: 1, verified: true, category, reason: "Voluntary self-identification: declined." }));
            else if (!f.required) answers.push(out(f, { action: "skip", category, reason: "Voluntary self-identification left blank." }));
            else { answers.push(out(f, { action: "manual", category, sensitive: true, reason: "Required self-identification without a decline option: only you can answer." })); autoBlockers.push(`Self-identification "${f.label}"`); }
            continue;
        }
        if (category === "work_authorisation" || category === "sponsorship") {
            const yn = eligibility(category, jobCountry, profile, f.label);
            const fitYn = yn ? fitOptions(yn, f) : null;
            let value = fitYn && fitYn.ok ? fitYn.value : null;
            // A list of long sentences ("I have the full working rights...", "I require sponsorship..."): abroad, the honest option is the one that says so.
            if (!value && (f.options || []).length > 2 && jobCountry && jobCountry !== "india") value = ruleAnswers.rightOption(f.options, { needsSponsorship: true });
            if (value) answers.push(out(f, { value, source: "profile", confidence: 1, verified: true, sensitive: true, category, reason: `From your saved ${jobCountry || "India"} eligibility facts.` }));
            else {
                answers.push(out(f, { action: "manual", sensitive: true, category, reason: `Eligibility for a job in ${jobCountry || "an unstated country"} is not in your saved facts: never guessed.` }));
                autoBlockers.push(`Eligibility "${f.label}"`);
                pending.push({ label: f.label, kind: brainKind(f), options: f.options, reason: "eligibility" });
            }
            continue;
        }
        if (category === "consent") {
            const value = f.kind === "checkbox" ? "Yes" : (brain.pickOption("Yes", f.options) || brain.pickOption("I agree", f.options) || f.options.find((o) => ACCEPTS.test(String(o).trim())) || null);
            if (!value) { answers.push(out(f, { action: "manual", category, sensitive: true, reason: "Consent wording without a clear accept option." })); autoBlockers.push(`Consent "${f.label}"`); continue; }
            const allowed = Boolean(settings.autoAcceptPrivacyConsent);
            answers.push(out(f, { value, source: "policy", confidence: allowed ? 1 : 0.7, verified: allowed, sensitive: true, category, reason: allowed ? "You allowed privacy / consent boxes to be accepted." : "Filled for your review: automatic submission waits for your OK on consents." }));
            if (!allowed) autoBlockers.push(`Consent "${f.label.slice(0, 80)}" needs your review`);
            continue;
        }
        // A salary typed as text for a job abroad: the saved figure in rupees, said as such (never read as the local currency).
        if (category === "compensation" && jobCountry && jobCountry !== "india" && ["text", "textarea"].includes(f.kind) && !(f.options || []).length && /expect|desired|annual|base|ctc/i.test(f.label || "") && !/current|present|last drawn/i.test(f.label || "") && Number(profile.expectedCtcAnnual) > 0) {
            answers.push(out(f, { value: `INR ${Number(profile.expectedCtcAnnual)} per year (about ${(Number(profile.expectedCtcAnnual) / 100000).toFixed(1).replace(/\.0$/, "")} lakh)`, source: "profile", confidence: 1, verified: true, sensitive: true, category, reason: "Your saved expected salary, in rupees." }));
            continue;
        }
        if (category === "compensation" && jobCountry && jobCountry !== "india") {
            answers.push(out(f, { action: f.required ? "manual" : "skip", category, sensitive: true, reason: `Salary in another currency (${jobCountry}) is not in your saved facts.` }));
            if (f.required) { autoBlockers.push(`Salary "${f.label}"`); pending.push({ label: f.label, kind: brainKind(f), options: f.options, reason: "compensation" }); }
            continue;
        }
        if (category === "cover_letter_text") {
            answers.push(out(f, { action: f.required ? "manual" : "skip", category, reason: f.required ? "A written cover letter is required: generate one on the review screen or write it." : "Optional cover letter left empty." }));
            if (f.required) autoBlockers.push("Required cover letter");
            continue;
        }

        // Everything else: the shared answer model (bank -> rules -> AI, never personal guesses).
        const bf = { label: f.label, kind: brainKind(f), options: f.options, required: f.required, value: f.value };
        let r;
        try { r = await withinBudget(bf, { profile, bank, complete, consensus: true, job, stories: true }, deadline, longWait); }
        catch (e) { r = { skip: true, discard: true, reason: `Answer model failed: ${e.message}` }; }
        if (category === "legal" && r && !r.skip && !BANK_SOURCES.has(r.source)) r = { skip: true, discard: true, reason: "Legal declarations are answered only from your own saved answers." };
        // A saved answer written for a text box ("I will move to Berlin at my own cost") does not fit a Yes / No button field of the same name:
        // the saved answer is not used there; the models read the question against the options instead of the form waiting for you in a loop.
        if (r && !r.skip && r.answer != null && (f.options || []).length && BANK_SOURCES.has(r.source) && !fitOptions(String(fitDate(r.answer, f)), f).ok) {
            try { const again = await withinBudget(bf, { profile, bank: [], complete, consensus: true, job, stories: true }, deadline, longWait); if (again && !again.skip && again.answer != null) r = again; } catch { /* the first answer stands */ }
        }
        if (r && !r.skip && r.answer !== undefined && r.answer !== null) {
            // The field's own option text ("1" → "0-1 years", "B.Tech" → "Bachelor's Degree"); no option meaning it → it goes to you.
            const fit = fitOptions(String(fitDate(r.answer, f)), f);
            const value = String(fit.value);
            const v = fit.ok ? validate(value, f) : { ok: false, why: "not one of the options" };
            const verified = r.source !== "llm";
            const conf = r.source === "llm" ? 0.6 : r.source === "learned" ? 0.85 : 1;
            if (!v.ok) {
                answers.push(out(f, { action: f.required ? "manual" : "skip", source: r.source, category, reason: `The answer "${value.slice(0, 60)}" does not fit the field (${v.why}).` }));
                if (f.required) { autoBlockers.push(`"${f.label}" (answer does not fit)`); pending.push({ label: f.label, kind: bf.kind, options: f.options, reason: "invalid" }); }
                continue;
            }
            answers.push(out(f, { value, source: r.source === "seed" ? "profile" : r.source, confidence: conf, verified, sensitive: category === "legal" || category === "compensation", category, reason: r.rule ? `rule ${r.rule}` : r.provider ? `model ${r.provider}` : "" }));
            if (!verified) autoBlockers.push(`"${f.label.slice(0, 80)}" was answered by the AI model (needs your review)`);
            continue;
        }
        if (f.required) {
            answers.push(out(f, { action: "manual", category, reason: (r && r.reason) || "No grounded answer: waiting for yours." }));
            pending.push({ label: f.label, kind: bf.kind, options: f.options, reason: (r && r.reason) || "unknown" });
            autoBlockers.push(`"${f.label.slice(0, 80)}" has no grounded answer`);
        } else answers.push(out(f, { action: "skip", category, reason: (r && r.reason) || "Optional field without a grounded answer: left empty." }));
    }

    // The last word on every answer is the truth guard: identity, links and rule answers pass it too (your own edits stand).
    const truth = require("../truth");
    for (let i = 0; i < answers.length; i++) {
        const a = answers[i];
        if (a.action !== "fill" || a.source === "user" || a.category === "consent" || a.category === "eeo") continue;
        const g = truth.check(a.label, a.value, profile, a.source);
        if (g.ok) continue;
        const f = fields.find((x) => String(x.key || "") === a.key) || {};
        const fit = g.fix === undefined ? null : fitOptions(g.fix, { kind: a.kind, options: (f.options || []).map(String), label: a.label });
        if (fit && fit.ok) answers[i] = { ...a, value: String(fit.value), source: "profile", confidence: 1, verified: true, reason: `Corrected: ${g.why}.` };
        else {
            answers[i] = { ...a, action: a.required ? "manual" : "skip", value: null, verified: false, reason: `Not sent: ${g.why}.` };
            if (a.required) autoBlockers.push(`"${a.label.slice(0, 80)}": ${g.why}`);
        }
    }

    // A searched nationality list usually names countries: typing "Indian" leaves it empty, while "India" finds "India" and "Indian" alike.
    for (let i = 0; i < answers.length; i++) {
        const a = answers[i];
        if (a.action !== "fill" || a.kind !== "combobox" || !/nationality|citizen/i.test(a.label) || !/^indian$/i.test(String(a.value))) continue;
        const f = fields.find((x) => String(x.key || "") === a.key) || {};
        if (!(f.options || []).some((o) => /^indian$/i.test(String(o).trim()))) answers[i] = { ...a, value: "India" };
    }

    // Questions only you can answer go into the shared answer bank (and to Telegram, by the caller).
    const saved = [];
    if (remember) {
        for (const p of pending) {
            const q = await brain.remember(owner, { label: p.label, kind: p.kind, options: p.options });
            // A saved answer that fits none of this form's options cannot fill it: the question is yours again, not silently stuck.
            if (q.status === "answered" && (p.options || []).length && !fitOptions(String(q.answer), { kind: "select", options: p.options, label: p.label }).ok) {
                await LiQuestion.updateOne({ _id: q._id, owner }, { $set: { status: "pending", options: p.options.slice(0, 60), source: "telegram", askedAt: null }, $unset: { answer: "" } });
                saved.push({ questionId: q._id, text: q.text, kind: q.kind, options: p.options, reason: p.reason });
                continue;
            }
            if (q.status !== "answered") saved.push({ questionId: q._id, text: q.text, kind: q.kind, options: q.options || [], reason: p.reason });
        }
    }
    return { answers, pending: remember ? saved : pending, autoBlockers: [...new Set(autoBlockers)] };
}

module.exports = { factAnswer, answerFields, categoryOf, identityAnswer, locationProfile, locationChoice, eligibility, validate, fitDate, brainKind, HONEYPOT, EEO, CONSENT };

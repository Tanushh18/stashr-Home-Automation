/*
 * The LinkedIn answer model. For each field of an Easy Apply form it decides the answer, in this order:
 *   1. the learned bank: a question you (or a sent application) already answered, matched by meaning-ish similarity of the words;
 *   2. the prebuilt rules (liSeed.js) over your profile facts;
 *   3. the AI model (the server's Claude / OpenAI / Groq / Gemini key), given the resume and the bank, which must say UNKNOWN when it
 *      is not sure and is never allowed to guess personal things (money, notice period, relocation, visa, gender...);
 *   4. otherwise the question is "pending": it goes to Telegram, and the job waits for your answer.
 * Every night learn() tidies the bank: merges near-duplicate questions, promotes the model's answers that went out in sent
 * applications, and writes the facts you answered back into the profile.
 */
const LiQuestion = require("../models/liQuestion");
const seed = require("./liSeed");
const ai = require("./aiAssistant");

const STOP = new Set("a an the of to in on for and or with your you do are is be have has what how many much please enter this that at as by from our we can will would any if which".split(" "));
const MATCH = 0.72;                        // how close two questions must be to share an answer
const PERSONAL = /gender|pronoun|disabilit|veteran|race|ethnic|religion|caste|date of birth|birth date|age\b|marital|sexual orientation|aadhaar|pan\b|passport|social security|national id|criminal record/i;
const IGNORE_QUESTION_RULES = [
    { re: /gender|pronoun|disabilit|veteran|race|ethnic|religion|caste|sexual orientation|date of birth|birth date|\bage\b|marital status|pregnan|eeo|equal employment opportunity/, reason: "Optional demographic/equal-opportunity information is not part of the job-resume profile." },
    { re: /aadhaar|pan number|passport number|social security number|national id number|government id/, reason: "Government identification numbers are not stored in the job resume." },
    { re: /professional references?|reference contact|referee|reference phone|reference email/, reason: "Reference contact details are not included in the resume." },
    { re: /subscribe|newsletter|marketing emails?|promotional updates?|job alert preferences?/, reason: "Optional marketing or notification preference is not a job qualification." }
];
function ignoredQuestionReason(label) {
    const q = String(label || "").replace(/\s+/g, " ").trim();
    if (!q) return "";
    const match = IGNORE_QUESTION_RULES.find((rule) => rule.re.test(q));
    return match ? match.reason : "";
}

function norm(text) {
    return String(text || "").toLowerCase().replace(/\*/g, " ").replace(/[^a-z0-9+#. ]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
}
function tokens(n) { return n.split(" ").filter((t) => t && !STOP.has(t)); }

/** Similarity of two normalised questions: word overlap (Jaccard) with a bonus for the same numbers/skills order. 0..1. */
function similarity(a, b) {
    if (a === b) return 1;
    const A = new Set(tokens(a)), B = new Set(tokens(b));
    if (!A.size || !B.size) return 0;
    let inter = 0;
    for (const t of A) if (B.has(t)) inter++;
    return inter / (A.size + B.size - inter);
}

/** The option of a choice/select field that an answer means, or null. "yes" matches "Yes", "3" matches "3+ years"... */
function pickOption(answer, options) {
    if (!options || !options.length) return answer;
    const a = String(answer || "").trim().toLowerCase();
    if (!a) return null;
    const opts = options.map((o) => String(o));
    const exact = opts.find((o) => o.trim().toLowerCase() === a);
    if (exact) return exact;
    // A consent box that LinkedIn draws as a one-option choice ("I consent", "I agree"): a yes means that option.
    if (opts.length === 1 && /consent|agree|accept|acknowledge|confirm|understand/i.test(opts[0]) && /^(yes|y|true|1|ok|okay|sure|agree|agreed|accept|accepted|consent|i agree|i consent|confirm)$/.test(a)) return opts[0];
    const starts = opts.find((o) => o.trim().toLowerCase().startsWith(a) || a.startsWith(o.trim().toLowerCase()));
    if (starts) return starts;
    // A number answer and options like "0-1 years", "1-3", "3+": the option whose range holds it.
    const n = Number(a);
    if (Number.isFinite(n)) {
        for (const o of opts) {
            const m = /(\d+(?:\.\d+)?)\s*(?:-|to|–)\s*(\d+(?:\.\d+)?)/.exec(o);
            if (m && n >= Number(m[1]) && n <= Number(m[2])) return o;
            const plus = /(\d+(?:\.\d+)?)\s*\+/.exec(o);
            if (plus && n >= Number(plus[1])) return o;
        }
    }
    // A whole-word match inside an option ("15" in "15 days or less"), never a few letters inside a word ("no" in "Technology").
    const esc = a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const word = new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, "i");
    const contains = a.length >= 2 ? opts.find((o) => word.test(o)) : null;
    if (contains) return contains;
    // Nothing fits: an "Other"/"Others" option takes a real answer (a school not in the list), never a yes/no.
    if (!/^(yes|no)$/.test(a)) { const other = opts.find((o) => /^others?\b/i.test(o.trim())); if (other) return other; }
    return null;
}

/** Fits an answer to the field: a number field keeps digits only, a choice must be one of its options. null when it cannot fit. */
function fit(answer, field) {
    if (answer === null || answer === undefined) return null;
    const s = String(answer).trim();
    if (!s) return null;
    if (field.kind === "number") { const m = /-?\d+(?:\.\d+)?/.exec(s.replace(/,/g, "")); return m ? m[0] : null; }
    if (field.kind === "choice" || field.kind === "select") return pickOption(s, field.options);
    if (field.kind === "multi") {
        const raw = s.split(/[;,|\\n]+/).map((part) => part.trim()).filter(Boolean);
        const selected = (field.options || []).filter((option) => raw.some((part) => norm(part) === norm(option) || norm(option).startsWith(norm(part)) || norm(part).startsWith(norm(option))));
        return selected.length ? selected.join("; ") : null;
    }
    // A single tick box (a one-option question such as "I consent"): the tablet ticks it for "Yes", so every way of saying yes, or
    // the box's own text, becomes "Yes". Without this the one-tap "I consent" answer in Telegram was refused ("Pick one of: I consent").
    if (field.kind === "check") {
        const t = s.toLowerCase();
        const own = (field.options || []).some((o) => String(o).trim().toLowerCase() === t && !/^(no|false|none|decline|i do not|i don't)/.test(t));
        return own || /^(yes|y|true|1|checked|agree|agreed|i agree|consent|i consent|accept|i accept|i understand|understood|confirm|i confirm|ok|okay)$/.test(t) ? "Yes" : null;
    }
    return s.slice(0, field.maxLength || 1000);
}

/** The best answered question in the bank for this one (same kind first). -> { q, score } or null. */
function bestMatch(bank, n, kind) {
    let best = null;
    for (const q of bank) {
        if (q.status !== "answered" || q.answer === null) continue;
        let s = similarity(n, q.norm);
        if (q.kind !== kind) s -= 0.05;
        if (!best || s > best.score) best = { q, score: s };
    }
    return best && best.score >= MATCH ? best : null;
}

const SYSTEM = "You answer job application fields for this candidate using only the supplied resume/profile and saved answers. " +
    "Reply with JSON only: {\"answer\": string, \"sure\": true|false}. For choice fields choose an exact supplied option; for numeric fields return digits only. " +
    "Use explicit profile facts for salary, notice, relocation, work authorisation and sponsorship when present. " +
    "For total experience use totalExperienceYears; for a named skill use only its own skillYears value, and use 0 when that skill is not documented in the resume. " +
    "Never convert a skill question into total work experience. Do not invent employers, projects, qualifications, dates or skills. " +
    "For protected/demographic identity data, government IDs, criminal history or references not supplied in the resume, reply {\"answer\": \"UNKNOWN\", \"sure\": false}.";

/** Asks the AI model. -> { answer, provider } or null (no key, not sure, or no fitting answer). */
/** What a cloud model (Groq, Gemini, ...) must never see: who you are, where you work and study, contact and links. */
const CLOUD_HIDE = /name|e-?mail|phone|mobile|whatsapp|linkedin|github|portfolio|website|company|employer|organi[sz]ation|university|college|school|institute|cgpa|gpa|percent|city|location|reside|based|live in|state|country|pin ?code|zip|address|current ctc|expected/i;

/** The compact facts the model sees (a small local model answers faster with a short prompt; the bank adds what you told it).
 *  { cloud: true } keeps only what does not identify you (experience, skills, open to on-site/remote): it is what leaves the server. */
function factsOf(p, { cloud = false } = {}) {
    const skills = Object.entries(p.skillYears || {}).filter(([, y]) => Number(y) > 0).map(([k, y]) => `${k} ${y}y`).join(", ");
    const no = Object.entries(p.skillYears || {}).filter(([, y]) => Number(y) === 0).map(([k]) => k).join(", ");
    const line = (k, v) => (v === null || v === undefined || v === "" ? "" : `${k}: ${Array.isArray(v) ? v[0] : v}\n`);
    if (cloud) {
        return line("Total experience (years)", p.totalExperienceYears) + line("Open to on-site", p.openToOnsite === true ? "yes" : p.openToOnsite === false ? "no" : "") +
            line("Open to remote", p.openToRemote === true ? "yes" : "") + line("Languages", "English (professional), Hindi (native)") +
            line("Skills with years", skills) + line("Skills NOT on the resume", no);
    }
    return line("Name", p.fullName) + line("Location", [p.city, p.state, p.country].filter(Boolean).join(", ")) + line("Total experience (years)", p.totalExperienceYears) +
        line("Current company", p.currentCompany) + line("Current title", p.currentTitle) + line("Highest education", p.highestEducation) + line("Degree", p.degree) +
        line("University", p.university) + line("CGPA", p.cgpa) + line("Open to on-site", p.openToOnsite === true ? "yes" : p.openToOnsite === false ? "no" : "") +
        line("Open to remote", p.openToRemote === true ? "yes" : "") + line("Languages", "English (professional), Hindi (native)") +
        line("Certifications", (p.certifications || []).join("; ")) + line("Skills with years", skills) + line("Skills NOT on the resume", no) + line("Summary", p.resumeSummary);
}

/** The prompt for one question: facts, the answers you gave to the most similar questions, the question. Also builds the training data. */
function modelPrompt(field, profile, bank = [], { cloud = false } = {}) {
    const n = norm(field.label);
    // For a cloud model the saved answers exclude anything personal (salary, notice, identity, employer, school, contacts).
    const shareable = (q) => !cloud || !(PERSONAL.test(q.text) || CLOUD_HIDE.test(q.text));
    const known = bank.filter((q) => q.status === "answered" && q.answer && q.norm !== n && shareable(q))
        .map((q) => ({ q, s: similarity(q.norm || norm(q.text), n) })).sort((a, b) => b.s - a.s).slice(0, 8)
        .map(({ q }) => `- ${q.text} => ${q.answer}`).join("\n");
    return `Candidate facts:\n${factsOf(profile, { cloud })}\nSimilar questions already answered:\n${known || "(none)"}\n\nQuestion: ${field.label}\nType: ${field.kind}` +
        (field.options && field.options.length ? `\nOptions: ${field.options.map((o) => JSON.stringify(o)).join(", ")}` : "");
}

async function askModel(field, profile, bank, { complete = ai.complete, completeAll = null, local = false } = {}) {
    if (PERSONAL.test(field.label)) return null;
    const prompt = modelPrompt(field, profile, bank, { cloud: !local });
    // Real requests compare every configured cloud provider/key and every installed local Ollama model.
    // Unit tests and explicit injected callers can still provide a single deterministic completion function.
    const fanOut = !local && (completeAll || (complete === ai.complete ? ai.completeAll : null));
    if (fanOut) {
        const prompts = {
            cloud: modelPrompt(field, profile, bank, { cloud: true }),
            local: modelPrompt(field, profile, bank, { cloud: false })
        };
        const replies = await fanOut(SYSTEM, prompts, { maxTokens: 150, consumer: "linkedin" }).catch(() => []);
        const valid = [];
        for (const reply of replies || []) {
            const raw = String(reply && reply.text || "");
            let parsed = null;
            try { parsed = JSON.parse((/\{[\s\S]*\}/.exec(raw) || [""])[0]); } catch { /* invalid model output */ }
            if (!parsed || parsed.sure !== true || !parsed.answer || /^unknown$/i.test(String(parsed.answer).trim())) continue;
            const answer = fit(parsed.answer, field);
            if (answer !== null) valid.push({ answer, provider: reply.provider || "AI", model: reply.model || "" });
        }
        if (!valid.length) return null;
        const groups = new Map();
        for (const item of valid) {
            const key = String(item.answer).trim().toLocaleLowerCase();
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(item);
        }
        const ranked = [...groups.values()].sort((a, b) => b.length - a.length);
        // If models disagree evenly, do not guess. One validated answer is enough when the other models decline to answer.
        if (ranked.length > 1 && ranked[0].length === ranked[1].length) return null;
        const winner = ranked[0];
        return {
            answer: winner[0].answer,
            provider: [...new Set(winner.map((x) => x.provider))].join(" + "),
            modelCount: winner.length,
            checkedModels: replies.length
        };
    }

    const r = await complete(SYSTEM, prompt, local
        ? { maxTokens: 150, only: "local" }
        : { maxTokens: 150, prefer: "groq", exclude: "local", consumer: "linkedin" }).catch(() => null);
    if (!r || !r.text) return null;
    let j = null;
    try { j = JSON.parse((/\{[\s\S]*\}/.exec(r.text) || [""])[0]); } catch { return null; }
    if (!j || j.sure !== true || !j.answer || /^unknown$/i.test(String(j.answer).trim())) return null;
    const answer = fit(j.answer, field);
    return answer === null ? null : { answer, provider: r.provider, modelCount: 1, checkedModels: 1 };
}

/**
 * Answers one form field. -> { answer, source } when known, { pending: true, fact } when it must be asked.
 * `field`: { label, kind, options, required, value }. A field that already has a value and is not a question we know is left as it is.
 */
async function answerField(field, { profile, bank, complete } = {}) {
    const n = norm(field.label);
    if (!n) return { skip: true };
    // Several check boxes under one question ("Which tech stack…"): the options that are skills on the resume, if any are.
    if (field.kind === "multi") {
        const mine = bestMatch(bank, n, "multi");
        if (mine && mine.q.answer) return { answer: mine.q.answer, source: "bank", questionId: mine.q._id };
        const picks = (field.options || []).filter((o) => { const h = seed.skillsIn(profile, o); return h.length && h.some((x) => x.yrs > 0); });
        if (picks.length) return { answer: picks.join("; "), source: "seed", rule: "multi_skills" };
        if (field.value && String(field.value).trim()) return { skip: true };
        const m = await askModel(field, profile, bank, { complete });
        if (m && m.provider !== "local") return { answer: m.answer, source: "llm", provider: m.provider, checkedModels: m.checkedModels || m.modelCount || 1, modelCount: m.modelCount || 1 };
        return field.required ? { pending: true, fact: null } : { skip: true };
    }
    // Your saved written answers count like the bank (matched the same way; any bank entry with the same words wins).
    const seeded = seed.SEED_QA.map((x) => ({ _id: null, norm: norm(x.text), kind: "text", status: "answered", answer: x.answer, source: "seed" }));
    const s = seed.seedAnswer(field.label, profile);
    // Answers the resume rules wrote earlier are always worked out again (a fixed rule or a changed fact never leaves an old answer behind); your own and learned answers stay.
    const hit = bestMatch([...seeded, ...bank.filter((q) => q.source !== "seed" && q.source !== "profile")], n, field.kind);
    if (hit) {
        const a = fit(hit.q.answer, field);
        if (a !== null) return { answer: a, source: hit.q.source === "llm" ? "learned" : "bank", questionId: hit.q._id };
    }
    if (s && s.answer !== null) {
        // A rule may give a few acceptable wordings ("Bachelor's Degree", "B.Tech"...): the first one the field takes is used.
        const vals = Array.isArray(s.answer) ? s.answer : [s.answer];
        for (const v of vals) {
            const a = fit(v, field);
            if (a !== null) return { answer: a, source: "seed", rule: s.key };
        }
        // A long dropdown (countries, cities): the tablet reads only its first options, so the answer goes as it is and the
        // tablet scrolls the open list to it.
        if (field.kind === "select" && (field.options || []).length >= 8 && ["country", "phone_code", "city", "city_pref", "citizenship"].includes(s.key))
            return { answer: String(vals[0]), source: "seed", rule: s.key };
    }
    if (field.value && String(field.value).trim()) return { skip: true };        // LinkedIn filled it from the profile (email, phone, resume)
    if (s && s.fact && (profile[s.fact] === null || profile[s.fact] === undefined || profile[s.fact] === "")) return { pending: true, fact: s.fact }; // never guess a missing personal/profile fact
    const m = await askModel(field, profile, bank, { complete });
    if (m && m.provider !== "local") return { answer: m.answer, source: "llm", provider: m.provider, checkedModels: m.checkedModels || m.modelCount || 1, modelCount: m.modelCount || 1 };
    if (!field.required) return { skip: true };
    return { pending: true, fact: s ? s.fact : null };
}

/** All-provider AI suggestion for a question that waits for you, or null when no model can validate it. */
async function suggest(field, profile, bank, options = {}) {
    // Production callers use every configured provider/key and all installed local models.
    // An injected test completion is asked for a local-only suggestion, mirroring the private fallback path.
    const injected = options.complete && options.complete !== ai.complete;
    const m = await askModel(field, profile, bank, injected ? { ...options, local: true } : options);
    return m ? m.answer : null;
}

/** Saves (or finds) a question in the bank. -> the document. */
async function remember(owner, field, patch = {}) {
    const n = norm(field.label);
    const kind = field.kind || "text";
    const set = { text: String(field.label).replace(/\*+\s*$/, "").trim().slice(0, 400), options: (field.options || []).slice(0, 30).map((o) => String(o).slice(0, 120)) };
    return LiQuestion.findOneAndUpdate({ owner, norm: n, kind }, { $setOnInsert: { owner, norm: n, kind }, $set: { ...set, ...patch } }, { upsert: true, returnDocument: "after" });
}

/** Writes your answer to a question: it becomes a known answer (and, for a profile fact, the fact). */
async function teach(owner, questionId, answer, source = "telegram") {
    const q = await LiQuestion.findOne({ _id: questionId, owner });
    if (!q) return null;
    const a = fit(answer, { kind: q.kind, options: q.options });
    if (a === null) return { error: q.options.length ? `Pick one of: ${q.options.join(", ")}` : (q.kind === "number" ? "That needs a number." : "Empty answer.") };
    q.answer = a; q.status = "answered"; q.source = source; q.confidence = 1; q.answeredAt = new Date();
    await q.save();
    return { question: q };
}

/**
 * The nightly learning run. Pure over the bank list it is given (the caller saves). Returns what changed:
 *  - near-duplicates (similarity >= 0.9, same kind) are merged into the one with the most trusted answer;
 *  - a model answer that went out in 2+ sent applications becomes "learned" (trusted like yours);
 *  - answers you gave for a profile fact are written into the profile.
 */
function learnPlan(bank, profile) {
    const trust = (q) => (q.source === "telegram" || q.source === "web" ? 3 : q.source === "learned" ? 2 : q.source === "seed" || q.source === "profile" ? 1.5 : 1) + (q.confidence || 0);
    const merged = [], promoted = [], facts = {};
    const live = bank.filter((q) => q.status === "answered");
    const gone = new Set();
    for (let i = 0; i < live.length; i++) {
        if (gone.has(String(live[i]._id))) continue;
        for (let j = i + 1; j < live.length; j++) {
            const a = live[i], b = live[j];
            if (gone.has(String(b._id)) || a.kind !== b.kind) continue;
            if (similarity(a.norm, b.norm) >= 0.9) {
                const [keep, drop] = trust(a) >= trust(b) ? [a, b] : [b, a];
                merged.push({ keep: keep._id, drop: drop._id, uses: drop.uses || 0 });
                gone.add(String(drop._id));
            }
        }
    }
    for (const q of live) if (!gone.has(String(q._id)) && q.source === "llm" && (q.sentUses || 0) >= 2) promoted.push(q._id);
    for (const q of live) if (q.fact && (q.source === "telegram" || q.source === "web") && q.answer !== null) {
        const v = q.answer;
        facts[q.fact] = /^yes$/i.test(v) ? true : /^no$/i.test(v) ? false : (Number.isFinite(Number(v)) && v !== "" ? Number(v) : v);
    }
    const changedFacts = Object.fromEntries(Object.entries(facts).filter(([k, v]) => profile[k] !== v));
    return { merged, promoted, facts: changedFacts };
}

/**
 * What the outcomes of the jobs teach about titles (the nightly run). Pure. Applied (or filled in a dry run) titles count as liked;
 * titles you skipped from the website count as not liked. Each word gets a weight in [-1, 1] (smoothed, so one job moves it little);
 * a word in 2+ of your skips and in no applied title becomes a learned "avoid" word.
 */
function learnTitles(jobs, protect = []) {
    const words = (t) => [...new Set(String(t || "").toLowerCase().split(/[^a-z0-9.+#-]+/).filter((w) => w.length > 1 && !STOP.has(w)))];
    const good = {}, bad = {};
    for (const j of jobs) {
        const liked = j.status === "applied" || j.status === "ready";
        const disliked = j.status === "skipped" && (j.events || []).some((e) => e.step === "skipped");   // you pressed "Never apply"
        if (!liked && !disliked) continue;
        for (const w of words(j.title)) (liked ? good : bad)[w] = ((liked ? good : bad)[w] || 0) + 1;
    }
    const weights = {};
    for (const w of new Set([...Object.keys(good), ...Object.keys(bad)])) {
        const g = good[w] || 0, b = bad[w] || 0;
        weights[w] = Math.round(((g - b) / (g + b + 2)) * 100) / 100;
    }
    // A word of the roles you want (analyst, engineer, data...) can lose weight but is never banned outright.
    const avoid = Object.keys(bad).filter((w) => bad[w] >= 2 && !good[w] && !protect.includes(w));
    return { weights, avoid, liked: Object.values(good).length ? jobs.filter((j) => j.status === "applied" || j.status === "ready").length : 0 };
}

module.exports = { learnTitles, norm, similarity, pickOption, fit, bestMatch, answerField, askModel, suggest, modelPrompt, factsOf, remember, teach, learnPlan, ignoredQuestionReason, PERSONAL, MATCH, SYSTEM };

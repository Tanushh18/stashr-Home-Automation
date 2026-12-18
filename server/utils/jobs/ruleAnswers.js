/**
 * More questions answered by rules from the saved facts (no model, no waiting for you). Every rule below is a plain consequence of the facts:
 *   - a skill the resume never names has 0 years / "No" (nothing is invented: the answer is the absence of the claim),
 *   - notice period, comfort with on-site, languages, degree, work location, family/referral/previous-employer questions, device type...
 * Pure: ruleAnswer(field, profile, job) -> a string (the answer in words, fitted to the options afterwards) or null (= not a rule question).
 */
const lower = (s) => String(s == null ? "" : s).toLowerCase();
const norm = (s) => lower(s).replace(/\*/g, "").replace(/\s+/g, " ").trim();

/** Everything the resume says, as one lower-case text (skills, projects, summary, history, certificates). */
function haystack(p) {
    return lower([
        Object.keys(p.skillYears || {}).join(" "), p.projectList, p.workHistory, p.resumeSummary, p.moreFacts, p.degree, p.highestEducation,
        (p.certifications || []).join(" "), (p.employers || []).join(" "), p.currentTitle, p.currentCompany
    ].flat().filter(Boolean).join(" "));
}

/** Known technology synonyms: a skill is "named" when any of its spellings is in the resume. */
const SYN = [["javascript", "js", "node", "react"], ["postgresql", "postgres", "psql"], ["kubernetes", "k8s"], ["machine learning", "ml", "scikit"], ["artificial intelligence", "ai", "genai", "llm"], ["power bi", "powerbi"], ["sql", "mysql", "postgresql", "sqlite"], ["amazon web services", "aws"], ["natural language processing", "nlp"], ["computer vision", "opencv", "cv"]];
const GENERIC = new Set(["the", "a", "an", "of", "in", "on", "for", "and", "or", "with", "using", "to", "pipelines", "pipeline", "development", "developer", "engineering", "systems", "system", "applications", "application", "models", "model", "tools", "tool", "framework", "frameworks", "technologies", "technology", "software", "platform", "platforms", "services", "service", "production", "live", "professional", "experience", "work", "working", "project", "projects", "apis", "api", "data", "web", "cloud", "testing", "design", "management", "analysis"]);
/** A term is named when the term, or any one of its meaningful words, is in the resume ("RAG pipelines with LangChain" -> langchain). */
function named(term, hay) {
    const words = norm(term).split(/[\s/,&]+/).filter((w) => w.length >= 2 && !GENERIC.has(w));
    if (words.length > 1) return words.some((w) => namedOne(w, hay)) || namedOne(norm(term), hay);
    return namedOne(norm(term), hay) || (!words.length);
}
function namedOne(term, hay) {
    const t = norm(term).replace(/[^\p{L}\p{N}+#.\s/-]/gu, " ").replace(/\s+/g, " ").trim();
    if (!t) return true;
    const spellings = new Set([t]);
    for (const g of SYN) if (g.some((x) => x === t || t.includes(x))) g.forEach((x) => spellings.add(x));
    // Word-boundary search so "java" is not found in "javascript".
    return [...spellings].some((x) => new RegExp(`(^|[^\\p{L}\\p{N}+#])${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}+#])`, "u").test(hay));
}

/** The tool/skill a question is about ("experience with Selenium WebDriver" -> "selenium webdriver"), or "". */
function skillOf(label) {
    const l = norm(label).replace(/\?+$/, "");
    let m;
    if ((m = l.match(/(?:years?|yrs?)(?: of)?(?: (?:professional|work|relevant|hands-on|total))* experience (?:do you have )?(?:with|in|using|on|of)\s+(.+?)(?:\s*\(.*)?$/))) return m[1];
    if ((m = l.match(/(?:have|has) you (?:ever )?(?:worked|used|built|written|deployed|fine-?tuned|developed|implemented)\s+(?:with |on |in )?(.+?)(?:\s+(?:in|for|using|against)\b.*)?$/))) return m[1];
    if ((m = l.match(/(?:do you have|any|hands-on|practical|working|must have|strong)?\s*(?:hands-on |practical |working |prior |professional )?experience (?:working )?(?:with|in|on|using|of)\s+(.+?)(?:[,.]| and | for | to |\s*\(.*)?$/))) return m[1];
    return "";
}

/** Notice period in days (0 = immediate). */
const noticeDays = (p) => (Number.isFinite(Number(p.noticePeriodDays)) ? Number(p.noticePeriodDays) : null);

/** The option of a range list ("Up to 3 LPA", "3 to 6 LPA", "6-9") that holds a value. Returns the option or null. */
function rangeOption(options, value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return null;
    let best = null;
    for (const o of options || []) {
        const t = lower(o).replace(/,/g, "");
        let m;
        if ((m = t.match(/(?:up ?to|below|under|less than|<)\s*(\d+(?:\.\d+)?)/)) && v <= Number(m[1])) best = best || o;
        else if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:\+|plus|and above|or more|above)/)) && v >= Number(m[1])) best = best || o;
        else if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/)) && v >= Number(m[1]) && v <= Number(m[2])) best = best || o;
    }
    return best;
}

function ruleAnswer(f, p, job = {}) {
    const raw = String(f.label || "");
    const l = norm(raw);
    const options = (f.options || []).map(String);
    const has = options.length > 0;
    const yesNo = has && options.every((o) => /^(yes|no|ja|nein|true|false)\b/i.test(o.trim()) || /^(yes|no)\b/i.test(o.trim()));
    const hay = haystack(p);
    let m;

    // "Have you applied within 30 days?" (a recruiter's repeat-applicant check): not applied to them before today.
    if (yesNo && /have you (already )?applied (to|with|at|for)?[^?]*(within|in the last|in the past|during the last) \d+ (days|months|weeks)/.test(l)) {
        return options.find((o) => /^no\b/i.test(o.trim())) || "No";
    }
    // "Which AI tools or coding assistants do you have hands-on experience using?": the owner's own list (given by the owner on 18 Dec 2026).
    if (!has && /\bai (tools?|assistants?|coding)|coding assistants?|(ai|llm|genai) tools?/.test(l) && /(which|what|list|name|experience|use|using)/.test(l)) {
        return "Claude Code, Claude, ChatGPT, GitHub Copilot, Cursor, Gemini, Perplexity and NotebookLM. I use them every day for coding, debugging, research and building automations.";
    }

    // Highest education as a list ("High School ... Bachelor's ... B. Tech ... Master's"): the option that names the saved degree, else the plain level.
    if (has && !yesNo && /(highest|your|level of).*(education|qualification|degree)|education level/.test(l)) {
        const deg = lower(`${p.degree || ""} ${p.highestEducation || ""}`);
        const pick = (re) => options.find((o) => re.test(lower(o)));
        const o = (/b\.?\s?tech|b\.?\s?e\b|bachelor of (engineering|technology)/.test(deg) && pick(/^b\.? ?tech|^b\.? ?e\b|bachelor/))
            || (/\bbca\b|bachelor of computer app/.test(deg) && pick(/^bca$/)) || (/\bmca\b/.test(deg) && pick(/^mca$/))
            || (/m\.?\s?tech|master/.test(deg) && pick(/^m\.? ?tech|master/)) || (/bachelor|graduat/.test(deg) && pick(/bachelor/));
        if (o) return o;
    }
    // Current and expected pay typed as one number, in rupees a year (the saved facts; nothing guessed).
    if (!has && (f.kind === "number" || /numeric|number|amount|in (inr|rupees|lpa)/.test(l) || f.kind === "text")) {
        if (/(current|present|existing|last drawn).*(income|ctc|salary|compensation|pay)(?!.*variable)/.test(l) && !/variable|bonus/.test(l) && Number(p.currentCtcAnnual) > 0 && !/usd|gbp|eur|\$|£|€/.test(l)) return String(Math.round(Number(p.currentCtcAnnual)));
        if ((/(expect|desired).*(ctc|salary|compensation|pay|income)/.test(l) || /(ctc|salary|compensation|pay) expectations?/.test(l)) && Number(p.expectedCtcAnnual) > 0 && !/usd|gbp|eur|\$|£|€/.test(l)) return String(Math.round(Number(p.expectedCtcAnnual)));
    }

    // Declarations and consents about the application itself (true and correct, I understand the terms, willing to take an assessment/test).
    if ((yesNo || (has && options.some((o) => /^yes\b/i.test(o.trim())))) && /^(i |we )?(hereby )?(certify|declare|confirm|acknowledge|understand|agree|consent)\b|information (provided|given|furnished)[^?]*(true|correct|accurate)|willing to (undergo|take|attend|complete)[^?]*(assessment|test|interview|screening)/.test(l)) {
        return options.find((o) => /^(yes|i agree|agree|i understand|i confirm|true)\b/i.test(o.trim())) || "Yes";
    }
    // "Total additional months of experience" next to a years field: the years carry everything, no extra months.
    if (/additional months|extra months|months of experience \(/.test(l) && !yesNo) {
        const zero = options.find((o) => /^0\b/.test(o.trim()));
        return zero || (!has ? "0" : null);
    }
    // Languages: the ones the profile names get the best level; any other language the lowest.
    if ((m = l.match(/(?:how (?:good|well)|level of proficiency|proficiency|rate)[^?]*\b(english|hindi|german|french|spanish|arabic|japanese|mandarin|chinese|dutch|italian|portuguese)\b/)) && has) {
        const known = new RegExp(`\\b${m[1]}\\b`, "i").test(String(p.languages || (m[1] === "english" || m[1] === "hindi" ? "english hindi" : "")));
        const rank = (o) => (/native|fluent|very good|excellent|professional|advanced|proficient/i.test(o) ? 3 : /good|intermediate|conversational|working/i.test(o) ? 2 : /basic|beginner|elementary|limited/i.test(o) ? 1 : /none|no knowledge|not at all/i.test(o) ? 0 : 1.5);
        const sorted = [...options].sort((a, b) => rank(b) - rank(a));
        return known ? sorted[0] : sorted[sorted.length - 1];
    }

    // Join / notice.
    const nd = noticeDays(p);
    if (nd !== null) {
        if ((m = l.match(/(?:join|start|available|joining)[^?]*within (\d+) ?(days?|weeks?|months?)/)) && (yesNo || !has)) {
            const days = Number(m[1]) * (/week/.test(m[2]) ? 7 : /month/.test(m[2]) ? 30 : 1);
            return nd <= days ? "Yes" : "No";
        }
        if (/notice period|when (?:are|can) you (?:available|join|start)|availability|possible entry date|earliest (?:start|joining)|how soon/.test(l) && has && !yesNo) {
            // The shortest option that still covers the notice period.
            const days = (o) => (/immediate/i.test(o) ? 0 : (m = lower(o).match(/(\d+)\s*(days?|weeks?|months?)/)) ? Number(m[1]) * (/week/.test(m[2]) ? 7 : /month/.test(m[2]) ? 30 : 1) : null);
            const cands = options.map((o) => ({ o, d: days(o) })).filter((x) => x.d !== null && x.d >= nd).sort((a, b) => a.d - b.d);
            if (cands.length) return cands[0].o;
        }
        if (!has && /^(when are you available to start|availability|available from|how soon can you join)\??$/.test(l)) return nd === 0 ? "Immediately" : `Available to join within ${nd} days (notice period)`;
    }

    // Current salary as a range list (rupees, in lakh per year).
    if (has && /current.*(ctc|salary|compensation|pay)|(ctc|salary|compensation).*current/.test(l) && Number(p.currentCtcAnnual) > 0 && !/usd|gbp|eur|\$|£|€/.test(l)) {
        const o = rangeOption(options, Number(p.currentCtcAnnual) / 100000);
        if (o) return o;
    }
    if (has && /expect.*(ctc|salary|compensation|pay)/.test(l) && Number(p.expectedCtcAnnual) > 0 && !/usd|gbp|eur|\$|£|€/.test(l)) {
        const o = rangeOption(options, Number(p.expectedCtcAnnual) / 100000);
        if (o) return o;
    }

    // Comfort with the working arrangement.
    if (yesNo && /(comfortable|ok|okay|fine|willing|open|able|ready).*(on-?site|in the office|from (the )?office|office|hybrid|work from the location|location as posted|relocat|travel|shift|weekend|night)/.test(l)) {
        if (/relocat/.test(l)) return p.willingToRelocate === false ? "No" : "Yes";
        if (/remote only|fully remote/.test(l)) return "No";
        return p.openToOnsite === false ? "No" : "Yes";
    }
    if (yesNo && /(comfortable|ok|okay|willing|open|able).*(delhi|gurgaon|gurugram|ncr|noida)/.test(l)) return "Yes";
    if (yesNo && /(attend|be) (in )?the office.*(\d+%|days)|expected to attend the office/.test(l)) return p.openToOnsite === false ? "No" : "Yes";
    if (has && /(comfortable|open|willing).*(full-?time|contract)/.test(l)) return options.find((o) => /both/i.test(o)) || options.find((o) => /full-?time/i.test(o)) || null;

    // A named city: "currently residing in Jaipur", "based in Bangalore / Pune / Others".
    if ((m = l.match(/^(?:are you )?(?:currently )?(?:residing|living|located|based) in ([^?]+)\??$/)) && yesNo) {
        const where = lower([p.city, p.state, p.homeCity].filter(Boolean).join(" "));
        return m[1].split(/[,/]/).some((c) => c.trim() && where.includes(c.trim())) ? "Yes" : "No";
    }
    if (has && /^are you based in\??$|^where are you based\??$/.test(l)) {
        const o = options.find((x) => lower(p.city || "").includes(lower(x).replace(/[^a-z]/g, "")) && lower(x).replace(/[^a-z]/g, "").length > 2) || options.find((x) => /others?|other/i.test(x));
        return o || null;
    }
    if (!has && /^(town|city)\??$/.test(l)) return p.city || null;
    if (has && /^(select (a )?country|country)\??$/.test(l)) return p.country || null;

    // Degree.
    if (yesNo && /\b(hold|have|completed|earned)\b.*(\bb\.?e\.?\s|\bb\.?tech|bachelor|\bdegree|graduat)/.test(l)) {
        const mentions = (re) => re.test(lower(`${p.degree || ""} ${p.highestEducation || ""}`));
        if (/b\.?e\.?\b.*(m\.?e\.?|m\.?tech)|b\.?tech/.test(l)) return mentions(/b\.?\s?tech|b\.?\s?e\b|bachelor of (engineering|technology)|m\.?\s?tech/) ? "Yes" : null;
        return mentions(/bachelor|b\.?\s?(tech|e|sc|ca)\b|master|m\.?\s?(tech|sc|ba)\b/) ? "Yes" : null;
    }

    // Family, referral, previous employer, conflict-of-interest: none (the saved employers answer "worked here before" elsewhere).
    if (yesNo && /(family member|relative|spouse|biological, romantic|relationships? (inside|with|at)|referred to this position|were you referred|government official|politically exposed)/.test(l)) return "No";
    if (yesNo && (m = l.match(/(?:previously|ever|formerly) (?:been )?employed (?:at|by|with) ([^?]+?)(?: in any capacity| group)?\??$/))) {
        const names = [...(p.employers || []), p.currentCompany].filter(Boolean).map(lower);
        return names.some((n) => m[1].includes(n) || n.includes(m[1].trim())) ? "Yes" : "No";
    }
    if (yesNo && /(have you|did you).*(applied|interviewed).*(before|previously)/.test(l)) return "No";

    // Small identity facts.
    if (has && /phone (device )?type|type of phone/.test(l)) return options.find((o) => /mobile|cell/i.test(o)) || null;
    if (has && /marital status/.test(l)) return options.find((o) => /prefer not|rather not|decline/i.test(o)) || null;
    if (!has && /^(what is )?your (current )?(company|organi[sz]ation|employer)\??$|^current (company|organi[sz]ation|employer)\??$/.test(l)) return p.currentCompany || null;
    if (!has && /^(what is )?your (current )?(job )?title\??$|^current (job )?title\??$|^designation\??$/.test(l)) return p.currentTitle || null;
    if (!has && /^(home )?address\??$/.test(l)) return [p.city, p.state, p.country].filter(Boolean).join(", ");
    if (!has && /^(what is )?your full legal name.*|^legal name\??$/.test(l)) return p.fullName || null;
    if (/^to prove you are a real person.*type (\w+)/.test(l)) return null;   // a bot test: never answered

    // A named skill the resume never mentions: 0 years / no experience. (A skill it does name is left to the models.)
    const skill = skillOf(raw);
    if (skill && skill.length >= 2 && skill.length <= 60 && !named(skill, hay) && !/\b(python|sql|excel|english|communication|teamwork|ai|ml)\b/.test(skill)) {
        if (f.kind === "number" || (!has && /how many years|years of|number of years/.test(l))) return "0";
        if (yesNo && /^(do you|have you|are you|did you|must have|any|hands-on|practical|working)/.test(l)) return options.find((o) => /^no\b/i.test(o)) || "No";
        if (has && /(how many years|years of|how would you rate|proficiency)/.test(l)) {
            const lowest = options.find((o) => /^(none|no experience|0|fewer|less than|<|beginner|basic|0\s*-)/i.test(o.trim()));
            if (lowest) return lowest;
        }
    }
    return null;
}

/** For a work-right question answered from long option texts (not Yes/No): the option that honestly says "I need sponsorship / I have no right". */
function rightOption(options, { needsSponsorship = true } = {}) {
    const list = (options || []).map(String);
    const lacks = (o) => /(require|need|will need|requires)[^.]{0,30}(sponsor|visa)|(do(es)? not|don'?t|no)\s+(currently\s+)?(have|hold|possess)|not (currently )?(authori[sz]ed|eligible|entitled)|no (right|permission|work (permit|authori))|will require/i.test(o) && !/(do(es)? not|don'?t|no|without)\s+(require|need)[^.]{0,20}(sponsor|visa)|no sponsorship|not require sponsorship/i.test(o);
    const found = list.find(lacks) || list.find((o) => /\bno\b/i.test(o.trim()) && !/\bnot? (require|need)/i.test(o));
    return needsSponsorship ? found || null : null;
}

module.exports = { ruleAnswer, rightOption, rangeOption, named, skillOf, haystack };

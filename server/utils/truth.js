/*
 * The truth guard. Every answer is checked against your facts (resume, saved profile, your own instructions) before it can go into
 * a form, whatever produced it: the answer bank, a rule or an AI model. A wrong answer is replaced by the true one where the truth is
 * known; where it is not, the answer is dropped and the question comes to you. Pure: no database, no network.
 *
 *   check(question, answer, profile, source) -> { ok: true } | { ok: false, why, fix?: string, ask?: true }
 */
const low = (s) => String(s ?? "").replace(/\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
const digits = (s) => String(s ?? "").replace(/\D/g, "");

const DECLARATION = /^(i |by )|\bi (hereby )?(certify|declare|confirm|understand|acknowledge|agree|accept)\b|consent|privacy|terms (and|&) conditions/;
const YES = /^(yes\b|ys\b|y$|true$|i (do|have|am)\b)/;
const JUNK = /select an option|\[(redacted|your [^\]]*|insert[^\]]*)\]|^(undefined|null|nan|n\/a\?)$/;
const YEARS_Q = /(how (many|much)|total|relevant|number of|no\.? of|years?|yrs|months?)\b.*\bexp|\bexp(erience)?\b.*\b(years?|yrs|months?)\b|\bexp(erience)? in\b|\byears of\b|total (it )?exp/;
const NOT_EXPERIENCE = /\bscale\b|\brate\b|rating|out of \d|graduat|passing|\bage\b|\b18\b|born|current company|notice|\bbond\b|contract with|month internship/;
const GENERIC = new Set("how many much years year yrs months month of work working experience experiences exp do does did you your have has had got in with the as at total overall relevant professional industry it software development developer engineering engineer practices this role roles similar current job field area domain position applying for number no please enter mention indicate select are is hands on full time part post qualification excluding including internship internships what a an or and least minimum e g etc company organisation organization re youre specifically overall technology information internet services currently now".split(" "));
// Products your resume never mentions: any claim about them is untrue, however many real skills sit in the same question.
const NOT_YOURS = /\b(servicenow|salesforce|netsuite|finacle|workday studio|sap (abap|hana|fico|mm|sd))\b/;

/** The most years you can truthfully claim for what the question asks about. Pure. */
function capFor(question, p) {
    const q = low(question), seed = require("./liSeed");
    const total = Number(p.totalExperienceYears ?? 1);
    const hits = seed.skillsIn(p, q);
    if (hits.length) return Math.max(...hits.map((h) => Number(h.yrs) || 0));
    const left = q.replace(/\(.*?\)/g, " ").replace(/[^a-z0-9+#]+/g, " ").split(" ").filter((w) => w && !GENERIC.has(w) && !/^\d+\+?$/.test(w));
    return left.length ? 0 : total;
}

/** The smallest number of years an answer claims ("5+", "3-5", "Less than 1 year"); null when it claims no number. */
function claimed(answer, question) {
    const a = low(answer);
    if (/^(less than|below|under|<)/.test(a) || /^(none|nil|fresher)$/.test(a)) return 0;
    const m = a.match(/\d+(\.\d+)?/);
    if (!m) return null;
    return /month/.test(a) || (/\bmonths\b/.test(low(question)) && !/years?|yrs/.test(low(question))) ? Number(m[0]) / 12 : Number(m[0]);
}

function check(question, answer, p = {}, source = "") {
    const q = low(question), a = low(answer);
    const bad = (why, fix, ask) => ({ ok: false, why, ...(fix !== undefined && fix !== null && fix !== "" ? { fix: String(fix) } : {}), ...(ask ? { ask: true } : {}) });
    if (!a) return { ok: true };
    if (JUNK.test(a) || (a.length > 12 && a.includes("?") && q.includes(a.slice(0, 20)))) return bad("that is not an answer");

    // Dialing code: India, +91, whatever the list calls it.
    const codeQ = /country code|dial(l)?ing code|phone code|isd code|phone country|mobile code/.test(q);
    const codes = String(answer).match(/\+\s?\d{1,4}/g) || [];
    if ((codes.length === 1 && codes[0].replace(/\D/g, "") !== "91" && (codeQ || /\(\+|^\+/.test(a))) || (codeQ && !codes.length && a !== "91" && !/^india\b/.test(a))) {
        return codes.length === 1 && digits(a).length > 6 ? bad("not an Indian number", p.phone) : bad("your dialing code is +91 (India)", p.phoneCountry || "India (+91)");
    }
    if (codeQ) return { ok: true };

    const yes = YES.test(a), yesNo = yes || /^no\b/.test(a);
    // Identity.
    if (/e-?mail/.test(q) && a.includes("@") && a !== low(p.email)) return bad("not your email address", p.email);
    if (/(mobile|phone|contact)( phone)? ?(number|no\b)|^(mobile|phone)$/.test(q) && digits(a).length >= 7 && digits(a).slice(-10) !== digits(p.phone).slice(-10)) return bad("not your phone number", p.phone);
    if (/^(your )?country$|^country\/region$|country of (your )?(current )?residence|current country|phone country$|where (do|are) you (currently )?(resid|liv|locat|based)/.test(q) && !yesNo && !/india|gurugram|gurgaon|haryana|delhi|ncr|noida/.test(a)) return bad("you live in India", p.country || "India");
    if (/citizenship|nationality/.test(q) && !yesNo && !/indi/.test(a)) return bad("you are an Indian citizen", "Indian");
    if (DECLARATION.test(q)) return { ok: true };
    if (/\boci\b|overseas citizen/.test(q) && yes) return bad("an Indian citizen holds no OCI card", "No");
    if (/\bcitizen of (?!india)/.test(q) && yes) return bad("you are an Indian citizen only", "No");

    // People and employers.
    if (/i know (someone|somebody)/.test(a) || (/relative|related to|know (anyone|someone|somebody)|acquaintance|association with an? (employee|staff)/.test(q) && yes)) return bad("you named nobody you know there", "No");
    const beenThere = /\bex[- ]?[a-z0-9&.]+ employee|former employee|previously (been )?employed|have you (ever )?(previously )?(been )?(worked|employed) (for|at|by)\b(?! an? )|worked (for|with|at) .*(pvt|ltd|limited|inc\b)/.test(q);
    if (beenThere && yes && !(p.employers || []).some((e) => q.includes(low(e).split(" ")[0]))) return bad("that company is not among your employers", "No");
    if (/(current|present|latest|most recent)( or previous)? (company|employer|organi[sz]ation)|who is your .*employer|^(company|employer)( name)?$/.test(q) && !yesNo && !/size|long|how many|years|ctc|salary|notice|why|title|role|designation|do you|are you|have you/.test(q) && p.currentCompany && !a.includes(low(p.currentCompany))) return bad("not your current employer", p.currentCompany);
    if (/(current|present|latest|most recent) (or previous )?(job )?(title|designation|role)\b|^designation$|^(job )?title$/.test(q) && !yesNo && !/developer|engineer|backend/.test(a)) return bad("not your job title", p.currentTitle);
    if (/fresher/.test(q) && yes) return bad("you are employed, not a fresher", "No");
    if (/^fresher$/.test(a)) return bad("you are employed, not a fresher", p.currentTitle);

    // Education, certificates, record.
    if (yes && /\b(master'?s( degree)?|m\.?tech|mba|ph\.?d|doctorate|iit|post[- ]?graduat\w*)\b/.test(q) && !/scrum master|master data|bachelor/.test(q)) return bad("your degree is a B.Tech", "No");
    if (yes && /criminal|convicted|felony|arrested/.test(q)) return bad("never to be answered Yes", "No");
    if (yes && /\bcertifi(ed|cation|cations)\b/.test(q) && !/azure|microsoft|ai-102|ai-900|az-900|google it|any (professional |relevant )?certif/.test(q)) return bad("you hold no such certificate", "No");

    // Notice and joining.
    // Your own reply in Telegram is your latest word on notice and salary.
    const mine = source === "telegram";
    const joinQ = !mine && /notice period|\bnp\b|how soon|(can|will|able to) (you )?(join|start)|join.{0,20}\bdays\b|available to (start|join)|when.{0,30}(join|start)|serving/.test(q);
    if (joinQ) {
        const days = Number(p.noticePeriodDays ?? 15);
        if (/serving/.test(q) && yes && !/if (yes|you are)/.test(q)) return bad("you are not serving a notice period", "No");
        // "Immediately or within 15 days?": a yes is true when your notice period fits inside the days named.
        const within = q.match(/\bor\b.{0,20}within (\d+) ?days?/);
        if (/immediate/.test(q) && yes && !(within && days <= Number(within[1]))) return bad(`you need ${days} days' notice`, "No");
        if (/^immediate/.test(a)) return bad(`you need ${days} days' notice`, days);
        const n = a.match(/^(\d+)( days?)?$/);
        // "30 Days" picked from a list that has nothing shorter is not a false claim; a typed number must be exact.
        const listed = n && n[2] && Number(n[1]) > days && Number(n[1]) <= 30;
        if (n && !listed && Number(n[1]) !== days && !/month|week/.test(q)) return bad(`your notice period is ${days} days`, days);
    }

    // Salary now (what you expect is your call).
    if (!mine && /current.*(ctc|salary|compensation|package|pay)\b|^ctc$|what'?s your ctc|cctc/.test(q) && !/expect/.test(q) && /\d/.test(a) && p.currentCtcAnnual) {
        const n = Number(a.replace(/[^0-9.]/g, "")), year = Number(p.currentCtcAnnual), month = Number(p.currentCtcMonthly || year / 12);
        if (![year, month, year / 100000].some((v) => Math.abs(v - n) < 0.05)) return bad("not your current salary", /lpa|lakh|lac/.test(q) ? year / 100000 : /month/.test(q) ? month : year);
    }
    if (/(expect|desired|minimum acceptable|current)/.test(q) && /(salary|ctc|pay|compensation)/.test(q) && /usd|dollar|\$|eur|gbp/.test(q + " " + a)) return bad("your salary figures are in rupees", undefined, true);

    // Experience: never more years than the resume shows.
    if (a.length > 60) {
        const n = a.match(/(\d+)\+?\s*(years?|yrs)\b/);
        return n && Number(n[1]) > 2 ? bad(`claims ${n[1]} years of experience`, undefined, true) : { ok: true };
    }
    const need = q.match(/(\d+)\s*(?:\+|(?:-|–|to)\s*\d+\s*\+?)?\s*(?:or more )?(?:years?|yrs)\b/);
    if (yes && need && Number(need[1]) >= 1 && !NOT_EXPERIENCE.test(q) && /exp|hands|work|develop|years? (of|in)/.test(q) && Number(need[1]) > capFor(q.replace(need[0], " "), p)) return bad(`you do not have ${need[1]} years of that`, "No");
    if (!yesNo && YEARS_Q.test(q) && !NOT_EXPERIENCE.test(q) && !/ctc|salary/.test(q)) {
        const n = claimed(a, q), cap = capFor(q, p);
        if (n !== null && n > cap) return bad(`${n} years is more than your ${cap}`, cap);
    }
    if (yes && NOT_YOURS.test(q) && !/how did you|apply|hear/.test(q)) return bad("your resume does not show that product", "No");
    // Hands-on claims: a skill the resume lacks is "No"; a claim only the AI model made, about nothing on the resume, comes to you.
    if (yes && /hands.?on|experience|have you (ever )?(worked|built|developed|used|trained|designed)|proficien|familiar|expertise|implementation/.test(q)) {
        const hits = require("./liSeed").skillsIn(p, q);
        if (hits.length && hits.every((h) => !Number(h.yrs))) return bad("your resume does not show that skill", "No");
        if (!hits.length && source === "llm") return bad("an AI model claimed experience your resume does not show", undefined, true);
    }
    return { ok: true };
}

/** The list of information forms are filled from: [{ group, rows: [[label, value, from]] }]. Pure. */
function factSheet(p) {
    const R = "Resume", Y = "You", show = (v) => (v === null || v === undefined || v === "" ? "not saved: you are asked" : String(v));
    const yn = (v) => (v === true ? "Yes" : v === false ? "No" : show(v));
    const skills = Object.entries(p.skillYears || {}).filter(([, y]) => Number(y) > 0).map(([k, y]) => `${k} ${y}`).join(", ");
    return [
        { group: "Contact", rows: [["Name", p.fullName, R], ["Email", p.email, R], ["Phone", p.phone, R], ["Dialing code", "+91 (India)", R], ["City", `${show(p.city)}, ${show(p.state)}, ${show(p.country)}`, R], ["Citizenship", "Indian (no OCI card)", Y]] },
        { group: "Links", rows: [["LinkedIn", p.linkedin, R], ["GitHub", p.github, R], ["Website / portfolio", p.portfolio, Y], ["Project link", p.projectUrl, Y]] },
        { group: "Work", rows: [["Current job", `${show(p.currentTitle)} at ${show(p.currentCompany)} (July 2026 to now)`, R], ["Past employers", (p.employers || []).join(", "), R], ["Total experience (most ever claimed)", `${show(p.totalExperienceYears)} year(s)`, R], ["Full-time experience", `${show(p.fullTimeExperienceYears)} year(s)`, Y], ["Current salary", `INR ${show(p.currentCtcAnnual)} a year`, R], ["Expected salary", `INR ${show(p.expectedCtcAnnual)} a year`, Y], ["Notice period", `${show(p.noticePeriodDays)} days`, Y], ["Serving notice", yn(p.servingNotice), Y]] },
        { group: "Education", rows: [["Degree", p.degree, R], ["University", p.university, R], ["CGPA", p.cgpa, R], ["Graduation year", p.graduationYear, Y], ["Class 12 / Class 10", `${show(p.class12Percent)}% / ${show(p.class10Percent)}%`, R], ["Master's or PhD", "No", R]] },
        { group: "Skills and certificates", rows: [["Years per skill (others are 0)", skills, R], ["Certificates (no others)", (p.certifications || []).join("; "), R]] },
        { group: "Preferences", rows: [["Relocate", yn(p.willingToRelocate), Y], ["On-site / hybrid / remote", `${yn(p.openToOnsite)} / ${yn(p.openToHybrid)} / ${yn(p.openToRemote)}`, Y], ["Needs sponsorship (India)", yn(p.needsSponsorship), Y], ["Gender", p.gender || "declined where possible", Y]] }
    ].map((g) => ({ group: g.group, rows: g.rows.map(([label, value, from]) => [label, show(value), from]) }));
}

module.exports = { factSheet, check, capFor, claimed };

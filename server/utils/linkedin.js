/*
 * LinkedIn auto-apply. Stashr decides what and when; the tablet (Stashr Hub, through its Accessibility service) searches LinkedIn,
 * opens a job and fills its Easy Apply form, asking Stashr for each page's answers (liBrain.js).
 *
 *  - The minute sweep calls tickAll(). One application at a time, at most `dailyLimit` a day, a random gap of gapMin..gapMax minutes
 *    between them, only inside the from..to window.
 *  - The tablet is shared with the WhatsApp sender and the reminders: nothing LinkedIn is queued while any WhatsApp command is waiting
 *    on the tablet or a WhatsApp message is being sent, and the tablet itself gives WhatsApp the screen first (TabletLock in the app).
 *  - A question nobody knows the answer to goes to Telegram; the job is "needs_answer" (not sent) until you answer, and is then opened
 *    and filled again from the start.
 *  - Every step is an event on the job, so the website shows exactly what happened.
 */
const mongoose = require("mongoose");
const LiSettings = require("../models/liSettings");
const LiJob = require("../models/liJob");
const LiQuestion = require("../models/liQuestion");
const LiLog = require("../models/liLog");
const WaSend = require("../models/waSend");
const Reminder = require("../models/reminder");
const HomeDevice = require("../models/homeDevice");
const automation = require("./homeAutomation");
const home = require("./home");
const brain = require("./liBrain");
const { topicOf } = require("./questionTopics");
const seed = require("./liSeed");

const TABLET_TYPES = ["send_wa", "send_whatsapp", "li_search", "li_apply", "nk_search", "nk_apply", "job_apply"];   // commands that drive the tablet's screen
const APPLY_TIMEOUT_MS = 12 * 60 * 1000;
const DUE_SOON_MS = 5 * 60 * 1000;       // don't start a multi-minute form just before a due reminder
const SEARCH_TIMEOUT_MS = 6 * 60 * 1000;
const SEARCH_EVERY_MS = 15 * 60 * 1000;    // a new search at most this often
const FRESH_SEARCH_MS = 20 * 60 * 1000;    // with a full line too: between applications, new jobs are still looked for
const DREAM_COMPANIES = ["Google", "Amazon", "Microsoft", "Myntra", "Swiggy", "Flipkart", "Zomato", "PhonePe", "Uber", "Atlassian", "Adobe"];
const COMPANY_LOW = 8;                       // fewer company forms than this in line: company-site cards are opened first
const MAX_ATTEMPTS = 3;
const MAX_EVENTS = 80;
const TARGET = ["machine", "learning", "ml", "ai", "artificial", "intelligence", "data", "analyst", "analytics", "scientist", "science", "backend", "back-end", "developer", "engineer", "python", "node", "node.js", "genai", "llm", "nlp", "software", "associate", "junior", "intern", "graduate", "trainee", "fresher", "entry", "cloud", "security", "cybersecurity", "devsecops", "soc", "infosec", "azure", "administrator", "support", "bi", "sql", "api", "mlops", "rag"];

const LOW_LINE = 7;                          // this many in line (or fewer): urgent, a whole batch of searches runs back to back (no application in between)
const BATCH_SIZE = 10;                       // an urgent refill goes on until this many more jobs joined the line
const TOPUP_FROM = 0, TOPUP_TO = 24 * 60, TOPUP_LINE = 40, TOPUP_SEARCH_MS = 3 * 60 * 1000;   // any hour outside the apply window (the Hub keeps the screen at brightness 0 from 23:00 to 06:30): the idle tablet tops the line up in bulk
const LOW_LINE_SEARCH_MS = 3 * 60 * 1000;
const EASY_LINE = 30;                         // Easy Apply jobs in line the server fills to (the company-site queue has no limit)
const GUEST_EVERY_MS = 4 * 60 * 1000, GUEST_LOW_EVERY_MS = 3 * 60 * 1000;   // line above LOW_LINE: 4 min; at or below it: 3 min (the request floor)   // server searches: one small page at a time, day and night
const MIN_FRUITFUL_RESULTS = 4;
const MIN_GOOD_QUEUE = 4;
const GOOD_MATCH_SCORE = 0.55;
const QUICK_WINDOW_MS = 30 * 60 * 1000;      // a weak search is followed at once only while fewer than QUICK_BUDGET searches ...
const QUICK_BUDGET = 8;                      // ... ran in this window: LinkedIn must not see a search every minute for hours
const COOL_ZERO_RUNS = 2;                    // a search that found nothing new this many times in a row ...
const COOL_MS = 24 * 3600 * 1000;            // ... rests for a day, so another field is searched instead

const now0 = () => Date.now();
const keyOf = (title, company) => `${String(title).toLowerCase().replace(/\s+/g, " ").trim()}|${String(company).toLowerCase().replace(/\s+/g, " ").trim()}`.slice(0, 300);
/** A stable key for one saved search (safe as a Mongo field name). */
// "India" is where a search with no place of its own looks, so both are the same search.
const searchKey = (x) => Buffer.from(`${String(x.keywords || "").toLowerCase()}|${String(x.location || "").toLowerCase().replace(/^india$/, "")}`).toString("base64url");

/**
 * LinkedIn's app returns nothing for `"A" OR "B" OR "C" OR "D"`, so a saved search is ONE job role. A combined query is split into
 * its roles (each keeps the location and the on/off of the query it came from); the same role twice is kept once. Pure.
 */
const OR_JOIN = /\s+OR\s+/;
const isCombined = (keywords) => OR_JOIN.test(String(keywords || ""));
function splitSearches(list) {
    const out = new Map();
    for (const x of Array.isArray(list) ? list : []) {
        const text = String((x && x.keywords) || "").trim();
        const roles = isCombined(text) ? text.split(OR_JOIN).map((t) => t.replace(/[“”"()]/g, " ").replace(/\s+/g, " ").trim()) : [text];
        for (const role of roles) {
            if (!role) continue;
            const one = { keywords: role.slice(0, 120), location: String(x.location || "").trim(), on: x.on !== false };
            const k = searchKey(one);
            if (!out.has(k)) out.set(k, one);
        }
    }
    return [...out.values()];
}

async function settingsOf(owner) {
    let s = await LiSettings.findOne({ owner }).lean();
    if (!s) { try { s = (await LiSettings.create({ owner })).toObject(); } catch { s = await LiSettings.findOne({ owner }).lean(); } }
    // Version 4 (and any later save of a combined query): every saved search is one job role, searched one at a time.
    if (s && (Number(s.searchesVersion || 0) < 4 || (s.searches || []).some((x) => isCombined(x.keywords)))) {
        const was = Number(s.searchesVersion || 0);
        let list = s.searches || [];
        if (was < 3) list = list.map((x) => ({ ...x, location: "" }));          // version 3: searched worldwide
        list = splitSearches(list);
        if (was < 4) {
            // One time: the saved searches gain the default roles they lack (accounts saved before the defaults grew keep theirs too).
            const have = new Set(list.map(searchKey));
            list = [...list, ...LiSettings.DEFAULT_SEARCHES.filter((x) => !have.has(searchKey(x))).map((x) => ({ ...x, on: true }))];
        }
        const upgradedMinScore = Math.max(0.35, Number(s.minScore) || 0.35);
        await LiSettings.updateOne({ owner }, { $set: { searches: list, searchesMerged: true, searchesVersion: 4, searchIndex: 0, minScore: upgradedMinScore } });
        s.searches = list;
        s.minScore = upgradedMinScore;
        s.searchIndex = 0;
        s.searchesMerged = true;
        s.searchesVersion = 4;
    }
    // Version 5: a search that read no card at all (LinkedIn answered nothing, or the tablet could not read the page) used to count as
    // "nothing new" and rested its role for a day; on 10 Dec most roles were resting. One time, every search gets its turn again.
    if (s && Number(s.searchesVersion || 0) === 4) {
        await LiSettings.updateOne({ owner }, { $set: { searchesVersion: 5, searchStats: {}, lastSearchAt: null } });
        s.searchesVersion = 5; s.searchStats = {}; s.lastSearchAt = null;
    }
    // Once: the big companies you named are searched by name as well (13 Dec 2026).
    if (s && Number(s.searchesVersion || 0) === 5) {
        const have = new Set((s.searches || []).map(searchKey));
        const add = DREAM_COMPANIES.map((c) => ({ keywords: `${c} software engineer`, location: "", on: true })).filter((x) => !have.has(searchKey(x)));
        await LiSettings.updateOne({ owner }, { $set: { searchesVersion: 6 }, $push: { searches: { $each: add } } });
        s = await LiSettings.findOne({ owner }).lean();
    }
    // Version 7: LinkedIn is searched in India (13 Dec 2026). Jobs abroad already waiting are set aside.
    if (s && Number(s.searchesVersion || 0) === 6) {
        await LiSettings.updateOne({ owner }, { $set: { searchesVersion: 7 } });
        s.searchesVersion = 7;
        const { elsewhere } = require("./jobs/discovery");
        const waiting = await LiJob.find({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] } }).select("title location").lean();
        const abroad = waiting.filter((j) => elsewhere(j.location, ["india"], j.title)).map((j) => j._id);
        if (abroad.length) await LiJob.updateMany({ _id: { $in: abroad } }, { $set: { status: "skipped", result: "Outside India" } });
    }
    return s;
}

/** The next saved search. A field that keeps finding nothing new rests for a day, so the others get their turn. Pure. */
/**
 * How far back a search looks: the last 24 hours first (the newest jobs); when a 24-hour run found nothing new in line, the next run
 * of that search looks back a week; after a week run it goes back to 24 hours. -> "day" | "week"
 */
function windowFor(s, search) {
    const st = (s.searchStats || {})[searchKey(search)];
    if (!st) return "day";
    // If the last-24-hour search produced fewer than four qualifying new jobs, widen this same query to seven days.
    return st.window !== "week" && Number(st.last) < MIN_FRUITFUL_RESULTS ? "week" : "day";
}
function pickSearch(s, searches, now = now0()) {
    const stats = s.searchStats || {};
    const live = searches.filter((x) => { const st = stats[searchKey(x)]; return !(st && st.zero >= COOL_ZERO_RUNS && now - new Date(st.at || 0).getTime() < COOL_MS); });
    // Complete a weak 24-hour query's 7-day fallback before moving to another role/location combination.
    const fallbacks = live.filter((x) => {
        const st = stats[searchKey(x)];
        return st && st.window === "day" && Number(st.last) < MIN_FRUITFUL_RESULTS;
    });
    if (fallbacks.length) return fallbacks[0];
    const eligible = new Set(live.length ? live : searches);
    const start = (Number(s.searchIndex) || 0) % Math.max(1, searches.length);
    for (let offset = 0; offset < searches.length; offset++) {
        const candidate = searches[(start + offset) % searches.length];
        if (eligible.has(candidate)) return candidate;
    }
    return searches[start] || searches[0];
}
/** Writes answered facts into the profile ({ fact: value }); answers "Yes"/"No" and numbers become booleans and numbers. */
/** Each fact keeps its type: a number fact only takes a number, a yes/no fact only yes/no (a "No" to "at least 5 years in risk
 *  management?" once became your total experience). The type comes from the resume profile's own value. -> the value, or undefined */
function factValue(key, v) {
    const base = seed.DEFAULT_PROFILE[key];
    const s = typeof v === "string" ? v.trim() : v;
    const isYes = (x) => x === true || /^yes$/i.test(x), isNo = (x) => x === false || /^no$/i.test(x);
    const NUMERIC = /years|days|ctc|cgpa|percent|year$/i;
    if (seed.NUMBER_FACTS.includes(key) || typeof base === "number" || (base === null && !seed.BOOLEAN_FACTS.includes(key) && NUMERIC.test(key))) {
        const n = typeof s === "number" ? s : Number(String(s).replace(/,/g, ""));
        return s !== "" && s !== null && typeof s !== "boolean" && Number.isFinite(n) ? n : undefined;
    }
    if (seed.BOOLEAN_FACTS.includes(key) || typeof base === "boolean" || (base === null && /^(open|can|willing|needs|authori[sz]ed|is)/.test(key))) return isYes(s) ? true : isNo(s) ? false : undefined;
    // A link fact only takes a link ("I do not use AI tools." once became the GitHub URL, from a question naming GitHub Copilot).
    if (seed.LINK_FACTS.test(key)) return seed.isLink(s) ? s : undefined;
    if (typeof s === "string" && s !== "") return s;
    return undefined;
}

async function setFacts(owner, facts) {
    const set = {};
    for (const [k, v] of Object.entries(facts)) {
        if (!/^[a-zA-Z0-9]{1,40}$/.test(k)) continue;
        const val = factValue(k, v);
        if (val === undefined) { console.log(`[linkedin] fact ${k} ignored: ${JSON.stringify(v)} is not its kind of value`); continue; }
        set[`profile.${k}`] = val;
    }
    if (!Object.keys(set).length) return;
    await LiSettings.updateOne({ owner, profile: null }, { $set: { profile: {} } });
    await LiSettings.updateOne({ owner }, { $set: set });
}
/** The resume profile with your saved facts on top; a saved value of the wrong kind (left by an older bug) is ignored. */
const profileOf = (s) => {
    const saved = Object.fromEntries(Object.entries(s.profile || {}).filter(([k, v]) => k === "skillYears" || v === null || typeof v === "object" || factValue(k, v) !== undefined));
    // Home town and where you stay now: a "do you live here?" question is Yes for both, even when an older saved list lacks one.
    const homeArea = [...new Set([...(saved.homeArea || []), ...(seed.DEFAULT_PROFILE.homeArea || [])])]
        .filter((city) => !/\b(bengaluru|bangalore|karnataka)\b/i.test(String(city)));
    return { ...seed.DEFAULT_PROFILE, ...saved, homeArea, skillYears: { ...seed.DEFAULT_PROFILE.skillYears, ...(saved.skillYears || {}) } };
};

/** Parse posting times such as "3 hours ago", "2 days ago", "1 week ago", or an absolute date. Pure. */
function postedAtOf(value, now = now0()) {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
    if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
    const raw = String(value || "").trim();
    if (!raw) return null;
    const t = raw.toLowerCase().replace(/^reposted\s+/, "").replace(/^posted\s+/, "").replace(/^about\s+/, "");
    if (/^(just now|just posted|moments ago|today|new)$/.test(t)) return now;
    if (/^yesterday$/.test(t)) return now - 86400000;
    const rel = /(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\s*(?:ago)?/i.exec(t);
    if (rel) {
        const amount = Number(rel[1]), unit = rel[2].toLowerCase();
        const factor = /^(m|min|mins|minute)/.test(unit) ? 60000
            : /^(h|hr|hrs|hour)/.test(unit) ? 3600000
            : /^(d|day)/.test(unit) ? 86400000
            : /^(w|wk|wks|week)/.test(unit) ? 7 * 86400000
            : /^(mo|mos|month)/.test(unit) ? 30 * 86400000 : 365 * 86400000;
        return now - amount * factor;
    }
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
}
const RECENT_DAY_MS = 86400000;
const RECENT_WEEK_MS = 7 * RECENT_DAY_MS;
function recencyTier(job, now = now0()) {
    const at = job && job.postedAt ? new Date(job.postedAt).getTime() : postedAtOf(job && job.posted, now);
    if (!Number.isFinite(at)) return 2;
    const age = Math.max(0, now - at);
    return age <= RECENT_DAY_MS ? 0 : age <= RECENT_WEEK_MS ? 1 : 2;
}
function rankJobsForApply(jobs, now = now0()) {
    return [...(jobs || [])].sort((a, b) => {
        const recent = recencyTier(a, now) - recencyTier(b, now);
        if (recent) return recent;
        const match = (Number(b.score) || 0) - (Number(a.score) || 0);
        if (match) return match;
        const atA = a.postedAt ? new Date(a.postedAt).getTime() : postedAtOf(a.posted, now) || 0;
        const atB = b.postedAt ? new Date(b.postedAt).getTime() : postedAtOf(b.posted, now) || 0;
        const queuedA = a.status === "queued" ? 0 : 1, queuedB = b.status === "queued" ? 0 : 1;
        return atB - atA || queuedA - queuedB || new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    });
}
function escapeRegExp(value) {
    return String(value).split("").map((c) => "-\\^$*+?.()|[]{}".includes(c) ? "\\" + c : c).join("");
}
/** Match title + listed requirements against the saved resume, not just matching job-title keywords. */
function scoreJob(job, s) {
    const title = String(job.title || "").toLowerCase();
    const roleText = require("./tenant").isFriend() ? (s.searches || []).map((x) => x.keywords).join(" ").toLowerCase() : "";
    const own = roleText.split(/[^a-z0-9.+#-]+/).filter((w) => w.length > 1);
    const bad = [...(s.avoid || []), ...(s.learnedAvoid || [])].find((word) => word && !roleText.includes(String(word).toLowerCase())
        && new RegExp("(^|[^a-z])" + escapeRegExp(word) + (String(word).endsWith(".") ? "" : "([^a-z]|$)"), "i").test(title))
        || (/\b(iii|iv|v)\b|\b[3-9]\/[3-9]\b|\b(sde|engineer|analyst|developer)[ -]?(3|4|5)\b/.test(title) ? "a senior level" : null);
    if (bad) return { score: 0, why: "title says " + bad };
    if (job.easyApply === false) return { score: 0, why: "not Easy Apply" };
    const level = String(job.experience || "").toLowerCase();
    if (/\b(mid[ -]?senior|mid[ -]?level|senior|director|executive)\b/i.test(level)) return { score: 0, why: "posting level is not fresher/associate" };
    const words = title.split(/[^a-z0-9.+#-]+/).filter(Boolean);
    if (!words.length) return { score: 0, why: "no title" };
    const roleHits = words.filter((word) => TARGET.includes(word) || own.includes(word));
    const profile = profileOf(s || {});
    const expMin = job.expMin !== undefined && job.expMin !== null && Number.isFinite(Number(job.expMin))
        ? Number(job.expMin) : expMinOf(job.experience);
    const totalYears = Number(profile.totalExperienceYears) || 0;
    if (expMin !== null && expMin > totalYears + 1) return { score: 0, why: `asks for ${expMin}+ years (resume: ${totalYears})` };
    const evidence = [job.title, job.description, Array.isArray(job.skills) ? job.skills.join(" ") : job.skills]
        .filter(Boolean).join(" ").toLowerCase();
    const skillList = Object.entries(profile.skillYears || {})
        .filter(([skill, years]) => skill.length > 1 && Number(years) > 0)
        .sort((a, b) => b[0].length - a[0].length);
    const matched = [];
    for (const entry of skillList) {
        const skill = entry[0], escaped = escapeRegExp(skill);
        if (new RegExp("(^|[^a-z0-9])" + escaped + "(?=$|[^a-z0-9])", "i").test(evidence)
            && !matched.some((item) => item === skill || item.includes(skill) || skill.includes(item))) matched.push(skill);
    }
    const roleScore = Math.min(1, roleHits.length / Math.max(2, Math.min(words.length, 4)));
    const skillScore = Math.min(1, matched.length / 5);
    let score = Math.min(1, 0.55 * roleScore + 0.45 * skillScore);
    if (/\b(fresher|entry[ -]?level|junior|associate|graduate|trainee|intern)\b/i.test(title)) score = Math.min(1, score + 0.1);
    const titleWeights = s.titleWeights || {};
    const learned = words.reduce((total, word) => total + (Number(titleWeights[word]) || 0), 0);
    if (roleHits.length) score = Math.min(1, Math.max(0, score + 0.15 * learned));
    const why = (matched.length ? "resume skills: " + matched.slice(0, 7).join(", ")
        : roleHits.length ? "role match: " + [...new Set(roleHits)].join(", ") : "weak resume match")
        + (expMin !== null && expMin > totalYears + 1 ? " · asks " + expMin + "+ years (resume: " + totalYears + ")" : "")
        + (learned ? " · learned " + (learned > 0 ? "+" : "") + Math.round(learned * 100) / 100 : "");
    return { score: Math.round(score * 100) / 100, why };
}
function event(step, note = "") { return { at: new Date(), step: String(step).slice(0, 40), note: String(note).slice(0, 300) }; }
async function addEvent(jobId, step, note, set = {}) {
    await LiJob.updateOne({ _id: jobId }, { $push: { events: { $each: [event(step, note)], $slice: -MAX_EVENTS } }, ...(Object.keys(set).length ? { $set: set } : {}) });
}

async function tabletOf(owner, now = now0()) {
    const hubs = await HomeDevice.find({ owner, kind: "hub", online: true }).lean();
    return hubs.find((d) => (d.status || {}).agent === "stashr-hub" && home.isOnline(d, now)) || null;
}

/** Active screen work and pending P1/P2 commands block another form; pending P3 sender items wait. */
function tabletBusy(tablet, now = now0()) {
    return (tablet.commands || []).some((c) => {
        if (!TABLET_TYPES.includes(c.type) || !["pending", "sent"].includes(c.status)) return false;
        if (c.status === "pending" && home.priorityOfCommand(c) >= 2) return false;
        const started = c.sentAt || c.createdAt;
        return started && now - new Date(started).getTime() < APPLY_TIMEOUT_MS;   // a browse run (li_search) may take 8 minutes, inside this
    });
}

/** A reminder or a WhatsApp message handed to the tablet goes first; one stuck in line for 10 minutes no longer holds applications. */
async function whatsappInLine(owner, now) {
    if (await WaSend.exists({ owner, status: "queued", kind: "reminder" })) return "a reminder is being sent";
    if (await WaSend.exists({ owner, status: "queued", queuedAt: { $gt: new Date(now - 10 * 60000) } })) return "a WhatsApp message is being sent";
    return null;
}

/** Only a due WhatsApp reminder (P1) pauses a new application; routine sender timing is P3. */
async function whatsappDueSoon(owner, now) {
    const { CONTACTS } = require("./reminders");
    const tg = CONTACTS.filter((c) => c.channel === "telegram").map((c) => c.key);
    if (await Reminder.exists({ owner, status: "scheduled", contact: { $nin: tg }, dueAt: { $gt: new Date(now - 60000), $lt: new Date(now + DUE_SOON_MS) } })) return "a reminder is due soon";
    return null;
}

function inWindow(s, minutes) {
    const a = automation.toMinutes(s.from), b = automation.toMinutes(s.to);
    if (a === null || b === null) return true;
    return a <= b ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}
function gapMs(s, random = Math.random) {
    const n = (v, d) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Math.max(0, Number(v)));
    const lo = n(s.gapMin, 2), hi = Math.max(lo, n(s.gapMax, lo));
    return Math.round((lo + random() * (hi - lo)) * 60000);
}

/** Minutes left in the current local calendar day's allowed apply time. */
function windowRemainingMinutes(s, minutes) {
    const a = automation.toMinutes(s.from), b = automation.toMinutes(s.to);
    if (a === null || b === null) return Infinity;
    if (a === b) return 0;
    if (a < b) return minutes >= a && minutes < b ? b - minutes : 0;
    // The daily counter resets at midnight even when the allowed window continues into tomorrow.
    if (minutes >= a) return 1440 - minutes;
    return minutes < b ? b - minutes : 0;
}

/** Keep the configured random gap whenever it fits. When the remaining window is tight,
 * cap the wait so the remaining daily target is not lost just because the configured gap is long.
 * The next job can start now; only the waits after it are spread across the remaining window.
 */
function nextApplicationGapMs(s, random = Math.random, minutesLeft = Infinity, applicationsLeft = 1) {
    const configured = gapMs(s, random);
    const remaining = Math.max(1, Math.floor(Number(applicationsLeft) || 1));
    if (remaining <= 1 || !Number.isFinite(minutesLeft)) return configured;
    const fairShareMs = Math.max(0, Number(minutesLeft)) * 60000 / (remaining - 1);
    return Math.min(configured, fairShareMs);
}

/** Whether real submissions are behind a straight-line target during the active local-time window. */
function dailyPaceBehind(s, done, minutes) {
    if (!s || s.submit !== true) return false; // A dry run must never become a real submission.
    const from = automation.toMinutes(s.from), to = automation.toMinutes(s.to);
    if (from === null || to === null || from === to) return false;
    let duration, elapsed;
    if (from < to) {
        duration = to - from;
        if (minutes < from || minutes >= to) return false;
        elapsed = minutes - from;
    } else {
        duration = 1440 - from + to;
        if (minutes >= from) elapsed = minutes - from;
        else if (minutes < to) elapsed = 1440 - from + minutes;
        else return false;
    }
    const limit = Math.max(1, Number(s.dailyLimit) || 15);
    return (limit * elapsed / duration) - Math.max(0, Number(done) || 0) >= 1;
}

/** Do not let an avoidable scheduled gap make the configured daily target impossible. */
function dailyPaceGapMs(s, random, minutesLeft, applicationsLeft, done, minutes) {
    if (dailyPaceBehind(s, done, minutes)) return 0;
    return nextApplicationGapMs(s, random, minutesLeft, applicationsLeft);
}

/** Jobs that waited for answers and now have them all go back in line. Returns how many. */
async function releaseAnswered(owner) {
    const waiting = await LiJob.find({ owner, status: "needs_answer" }).lean();
    let n = 0;
    for (const j of waiting) {
        const open = await LiQuestion.countDocuments({ _id: { $in: j.waitingFor || [] }, status: "pending" });
        if (open) continue;
        await addEvent(j._id, "answered", "All its questions are answered: it will be opened and filled again", { status: "queued", waitingFor: [] });
        n++;
    }
    return n;
}


const pendingQuestionSweepOwners = new Set();
/** Run a small, database-claimed AI sweep once per minute. It also runs when auto-apply itself is switched off,
 * so already-pending questions are cleaned up after deployment without waiting for a new application. */
function schedulePendingQuestionSweep(owner, now = now0()) {
    const ownerKey = String(owner);
    if (pendingQuestionSweepOwners.has(ownerKey)) return;
    const minute = Math.floor(now / 60000);
    void automation.claim(`li-question-ai:${ownerKey}:${minute}`).then((claimed) => {
        if (!claimed || pendingQuestionSweepOwners.has(ownerKey)) return;
        pendingQuestionSweepOwners.add(ownerKey);
        setImmediate(() => autoResolvePendingQuestions(owner, { limit: 20 })
            .catch((e) => console.log("[linkedin] pending-question AI sweep failed:", e.message))
            .finally(() => pendingQuestionSweepOwners.delete(ownerKey)));
    }).catch((e) => console.log("[linkedin] pending-question AI claim failed:", e.message));
}

/**
 * The search the tablet runs to find a job again. Jobs found by an old combined `"A" OR "B"` query kept that text, and LinkedIn
 * answers such a query with next to nothing: 149 jobs failed with "not in LinkedIn's search any more". Those are found by title. Pure.
 */
const searchToFind = (job) => (job.search && !isCombined(job.search) ? job.search : job.title);

/** A job's own page as the tablet read it, reduced to the one form it is opened with: https://www.linkedin.com/jobs/view/<id>/ (a
 *  LinkedIn link, a "comm" link or a ?currentJobId=<id> link all give the same id). Anything else (another host, no id) is "". Pure. */
function cleanJobUrl(url) {
    const u = String(url || "").trim().slice(0, 500);
    let m = u.match(/^https:\/\/(?:www\.)?linkedin\.com\/(?:comm\/)?jobs\/view\/(?:[^/?#]*-)?(\d{6,15})(?:[/?#]|$)/i);
    if (!m) m = u.match(/^https:\/\/(?:www\.)?linkedin\.com\/jobs\/(?:search|collections)[^#]*[?&]currentJobId=(\d{6,15})(?:&|#|$)/i);
    return m ? `https://www.linkedin.com/jobs/view/${m[1]}/` : "";
}

/** One minute of LinkedIn for one account. Returns what it did (for tests and logs). */
async function tickOwner(owner, now = now0(), { random = Math.random } = {}) {
    const s = await settingsOf(owner);
    const local = automation.localParts(now, s.timezone);

    // The nightly learning run (once a day, after learnAt; one server only).
    const learnAt = automation.toMinutes(s.learnAt) ?? 150;
    if (local.minutes >= learnAt && s.lastLearnDay !== local.date && await automation.claim(`li-learn:${owner}:${local.date}`)) {
        try { await learn(owner, { now }); } catch (e) { console.log("[linkedin] learning failed:", e.message); }
    }

    // A LinkedIn run the tablet never answered is a failed job, not an automatic retry.
    // Release the application gap so the next eligible LinkedIn job can run on the next sweep.
    let failedTimedOut = false;
    for (const j of await LiJob.find({ owner, platform: { $ne: "naukri" }, status: "applying" }).lean()) {
        if (now - new Date(j.updatedAt).getTime() > APPLY_TIMEOUT_MS) {
            await addEvent(j._id, "timeout", "The tablet did not finish this one", { status: "failed", result: "No answer from the tablet" });
            failedTimedOut = true;
        }
    }
    if (failedTimedOut) {
        await LiSettings.updateOne({ owner }, { $set: { nextAt: null } });
        s.nextAt = null;
    }
    await releaseAnswered(owner);
    // Jobs found before 13 Dec 2026 and not seen by a search since leave the line; one a search finds again comes back.
    const { COUNT_FROM } = require("./jobs/done");
    if (now >= COUNT_FROM) await LiJob.updateMany({ owner, platform: { $ne: "naukri" }, status: "found", lastSeenAt: null, createdAt: { $lt: COUNT_FROM } },
        { $set: { status: "skipped", result: `${PUT_ASIDE}an old search result, cleared; searching fresh` } });
    if (!s.enabled) return { idle: "off" };
    if (s.applyPausedUntil && new Date(s.applyPausedUntil).getTime() > now) {
        // Applying is paused: only the queue is filled, by the tablet's own search when Easy Apply is short.
        const free = await tabletOf(owner, now);
        if (!free || tabletBusy(free, now) || await whatsappInLine(owner, now) || await whatsappDueSoon(owner, now)) return { idle: "applying is paused" };
        const r = await searchStep(owner, s, free, now, TOPUP_SEARCH_MS);
        return r.searching ? r : { idle: "applying is paused" };
    }
    // Outside your hours the tablet is left alone: no applying and no searching ("Search now" on the website still searches).
    if (!inWindow(s, local.minutes) && !await require("./turns").grantedOutside(owner, "easy", now)) {
        // Company hours with a thin company line (the boards had nothing new): a LinkedIn company-site card is opened for its
        // apply link, so company applying goes on. Nothing is sent on LinkedIn (submit false).
        const card = await companyCardStep(owner, s, now);
        if (card) return card;
        // Whenever the tablet is free (day or night) it searches back to back until about 40 jobs are waiting.
        if (local.minutes >= TOPUP_FROM && local.minutes < TOPUP_TO) {
            const waiting = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] } });
            const night = await tabletOf(owner, now);
            // Applying comes first: while company forms are waiting inside the company hours, the tablet is theirs.
            if (waiting < TOPUP_LINE && night && !tabletBusy(night, now) && !await require("./jobs/tablet").formsWaiting(owner) && !await whatsappInLine(owner, now) && !await whatsappDueSoon(owner, now)) {
                const r = await searchStep(owner, s, night, now, TOPUP_SEARCH_MS);
                if (r.searching) return r;
            }
        }
        return { idle: "outside the time window" };
    }
    // A new day starts with fresh searches (see refreshLine): the emptier line makes the next search come sooner.
    if (s.lineDay !== local.date) await refreshLine(owner, local, now);

    // Real sending counts only applications really sent today; a dry run counts its filled forms (so it never runs all day).
    const done = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: local.date, status: { $in: s.submit ? ["applied"] : ["applied", "ready"] } });
    const dailyLimit = Math.max(1, Number(s.dailyLimit) || 15);
    const full = done >= dailyLimit;
    const applicationsLeft = Math.max(1, dailyLimit - done);
    const minutesLeft = windowRemainingMinutes(s, local.minutes);
    let inGap = Boolean(s.nextAt && new Date(s.nextAt).getTime() > now);
    if (inGap && !s.easyBrowse && dailyPaceBehind(s, done, local.minutes)) {
        await LiSettings.updateOne({ owner }, { $set: { nextAt: null } });
        s.nextAt = null;
        inGap = false;
    }
    // Refill proactively: a low total queue OR too few genuinely strong matches is considered unproductive.
    const minScore = Math.max(0.35, Number.isFinite(Number(s.minScore)) ? Number(s.minScore) : 0.35);
    // "Company sites" off: a job that applies on the company's website is never opened on the tablet (not even to read its link).
    const companyOn = (await require("./jobs/tablet").companyState(owner, now)).on;
    const easyOnly = companyOn ? {} : { easyApply: { $ne: false } };
    const inLineQuery = { owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] }, ...easyOnly };
    const inLine = await LiJob.countDocuments(inLineQuery);
    const goodInLine = await LiJob.countDocuments({ ...inLineQuery, score: { $gte: Math.max(minScore, GOOD_MATCH_SCORE) } });
    const low = inLine <= LOW_LINE || goodInLine < MIN_GOOD_QUEUE || Boolean(s.serverSearch && await easyShortOf(owner, s, now));

    if (!await require("./turns").mine(owner, "easy", now)) return { idle: "the other systems' turn" };
    const tablet = await tabletOf(owner, now);
    if (!tablet) return { idle: "tablet offline" };
    if (tabletBusy(tablet, now)) return { idle: "tablet busy" };
    // Reminders are P1 and always drain before another application. Routine sender messages are P3 and do not block LinkedIn.
    const busy = await whatsappInLine(owner, now);
    if (busy) return { idle: busy };

    const jt = require("./jobs/tablet");
    const held = await jt.formsWaiting(owner), turn = held && await jt.easyTurn(owner, now);
    if (turn === "search") return searchStep(owner, s, tablet, now, 0);
    if (held && !turn) {
        // Company forms go first, but a thin line is still refilled: else Easy Apply never gets a turn (14 Dec 2026: none all morning).
        if (low && !await whatsappDueSoon(owner, now)) {
            const r = await searchStep(owner, s, tablet, now, LOW_LINE_SEARCH_MS);
            if (r.searching) return r;
        }
        return { idle: "company application forms are waiting" };
    }
    // A due reminder is not interrupted by a new multi-minute form.
    const soon = await whatsappDueSoon(owner, now);
    if (soon) return { idle: soon };
    // One after another: a WhatsApp message that is due goes before the next application.
    if ((await require("./waSender").tickOwner(owner, now)).did === "queued") return { idle: "a WhatsApp message goes first" };

    // Easy Apply without a queue: the tablet searches and applies there and then. Every third turn a LinkedIn company-site card
    // goes instead, while company forms are few.
    let easyFilter = easyOnly;
    if (s.easyBrowse && !full) {
        const card = companyOn && (Number(s.searchIndex) || 0) % 3 === 2
            && await LiJob.exists({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] }, easyApply: false })
            && await require("../models/jobApplication").countDocuments({ owner, status: "ready_to_apply" }) < COMPANY_LOW;
        if (!card) return inGap ? { idle: "waiting for the gap" } : browseStep(owner, s, tablet, now);
        easyFilter = { easyApply: false };
        await LiSettings.updateOne({ owner }, { $inc: { searchIndex: 1 } });
    }

    const LI = { platform: { $ne: "naukri" } };
    const candidates = await LiJob.find({
        owner, ...LI, ...easyFilter,
        $or: [{ status: "queued" }, { status: "found", score: { $gte: minScore } }]
    }).sort({ postedAt: -1, score: -1, createdAt: -1 }).limit(300).lean();
    // A role already applied to (any city, either side) leaves the line.
    const jobsDone = require("./jobs/done");
    const applied = await jobsDone.doneKeys(owner);
    const twice = candidates.filter((j) => applied.has(jobsDone.keyFor(j.company, j.title)));
    if (twice.length) await LiJob.updateMany({ _id: { $in: twice.map((j) => j._id) } }, { $set: { status: "skipped", result: "Already applied to this role at this company" } });
    let open = candidates.filter((j) => !twice.includes(j));
    // Company-site cards are opened for their apply link; with few company forms in line they go first, and they still are after
    // today's Easy Apply limit (then nothing is sent from them).
    const forms = await require("../models/jobApplication").countDocuments({ owner, status: "ready_to_apply" });
    const companyCards = open.filter((j) => j.easyApply === false);
    if (full) open = companyCards;
    else if (forms < COMPANY_LOW && companyCards.length) open = companyCards;
    // At most a few per company per day, and a company not yet applied to goes first (many companies, not one again and again).
    const sentBy = new Map();
    for (const r of await LiJob.find({ owner, platform: { $ne: "naukri" }, status: "applied", day: local.date }).select("company").lean()) sentBy.set(String(r.company || "").toLowerCase(), (sentBy.get(String(r.company || "").toLowerCase()) || 0) + 1);
    const times = (j) => sentBy.get(String(j.company || "").toLowerCase()) || 0;
    const ranked = rankJobsForApply(open.filter((j) => j.easyApply === false || times(j) < jobsDone.PER_COMPANY_DAY), now);
    const next = ranked.sort((a, b) => times(a) - times(b))[0] || null;
    // Between applications the tablet looks for new jobs: often with a thin line, every 20 minutes with a full one.
    // Never in the middle of applying: with a healthy line the gap between two applications stays idle; only a line of 7 or fewer
    // is refilled (urgent, in a batch of searches back to back).
    if (inGap) {
        if (!low) return { idle: "waiting for the gap" };
        const r = await searchStep(owner, s, tablet, now, LOW_LINE_SEARCH_MS);
        return r.searching ? r : { idle: "waiting for the gap" };
    }
    if (s.batchRefill !== false && low && next && !full) {
        const r = await searchStep(owner, s, tablet, now, LOW_LINE_SEARCH_MS);
        if (r.searching) return r;
    }
    if (full) {
        const r = await searchStep(owner, s, tablet, now, FRESH_SEARCH_MS);
        if (r.searching || !next) return r.searching ? r : { idle: "daily limit reached" };
    }
    if (!next) return searchStep(owner, s, tablet, now, low ? LOW_LINE_SEARCH_MS : SEARCH_EVERY_MS);

    // One server per minute takes it ("Try again" sets attempts back to 0, so attempts alone would match an old claim for ever).
    if (!await automation.claim(`li-apply:${next._id}:${next.attempts}:${Math.floor(now / 60000)}`)) return { idle: "another server took it" };
    const entry = await automation.queue(tablet, "li_apply", { jobId: String(next._id), title: next.title, company: next.company, search: searchToFind(next), location: next.searchLocation || "India", url: next.jobUrl || "", submit: s.submit === true && !full, companySite: next.easyApply === false });
    if (!entry) return { idle: "the tablet's queue is full" };
    await LiJob.updateOne({ _id: next._id }, { $set: { status: "applying", commandId: entry.id }, $inc: { attempts: 1 }, $push: { events: { $each: [event("sent_to_tablet", s.submit ? "Opening it on the tablet" : "Opening it on the tablet (dry run: it stops before Submit)")], $slice: -MAX_EVENTS } } });
    await LiSettings.updateOne({ owner }, { $set: { nextAt: new Date(now + dailyPaceGapMs(s, random, minutesLeft, applicationsLeft, done, local.minutes)) } });
    return { applying: String(next._id) };
}

async function companyCardStep(owner, s, now) {
    const jt = require("./jobs/tablet");
    const c = await jt.companyState(owner, now);
    if (!c.on || !c.open || !c.room || c.applyOn !== "tablet") return null;
    if (await require("../models/jobApplication").countDocuments({ owner, status: "ready_to_apply" }) >= COMPANY_LOW) return null;
    const tablet = await tabletOf(owner, now);
    if (!tablet || tabletBusy(tablet, now) || await whatsappInLine(owner, now) || await whatsappDueSoon(owner, now)) return null;
    const next = await LiJob.findOne({ owner, platform: { $ne: "naukri" }, easyApply: false, attempts: { $lt: MAX_ATTEMPTS }, $or: [{ status: "queued" }, { status: "found", score: { $gte: Math.max(0.35, Number(s.minScore) || 0.35) } }] }).sort({ postedAt: -1, score: -1 }).lean();
    if (!next || !await automation.claim(`li-card:${owner}:${Math.floor(now / 120000)}`)) return null;   // one card in 2 minutes at most
    const entry = await automation.queue(tablet, "li_apply", { jobId: String(next._id), title: next.title, company: next.company, search: searchToFind(next), location: next.searchLocation || "India", url: next.jobUrl || "", submit: false, companySite: true });
    if (!entry) return null;
    await LiJob.updateOne({ _id: next._id }, { $set: { status: "applying", commandId: entry.id }, $inc: { attempts: 1 }, $push: { events: { $each: [event("sent_to_tablet", "Opening it on the tablet for the company's apply link")], $slice: -MAX_EVENTS } } });
    return { applying: String(next._id) };
}

/** Jobs set aside at the start of a day are marked with this; today's search brings such a job back (saveFound). */
const PUT_ASIDE = "Put aside: ";
/**
 * The first run of each day puts aside the LinkedIn jobs still waiting from earlier days (not seen or touched today), so the day
 * starts with fresh searches: by the next day most of them are no longer in LinkedIn's search, and opening them failed as "The job
 * was not in LinkedIn's search any more" (12 Dec 2026: 23 of the day's first failures). Jobs you queued yourself, or whose questions
 * you answered, stay in line. A job put aside that today's search finds again goes back in line. -> how many were put aside, or
 * null when another server did it.
 */
async function refreshLine(owner, local, now) {
    if (!await automation.claim(`li-line:${owner}:${local.date}`)) return null;
    const dayStart = new Date(now - local.minutes * 60000 - (now % 60000));
    // By when a search last saw it, not by when anything last touched it (the nightly learning touches every job).
    const r = await LiJob.updateMany({ owner, platform: { $ne: "naukri" }, status: "found", $or: [{ lastSeenAt: { $lt: dayStart } }, { lastSeenAt: null, createdAt: { $lt: dayStart } }] }, {
        $set: { status: "skipped", result: `${PUT_ASIDE}found before ${local.date} and not applied that day; today starts with fresh searches` },
        $push: { events: { $each: [event("put_aside", "A new day: put aside for today's fresh searches (it comes back if a search finds it again)")], $slice: -MAX_EVENTS } }
    });
    await LiSettings.updateOne({ owner }, { $set: { lineDay: local.date } });
    await runLog(owner, null, "dispatch", `New day: ${r.modifiedCount} job(s) from earlier days put aside; searching fresh`, { putAside: r.modifiedCount });
    return r.modifiedCount;
}

/** Sends the next saved search to the tablet, unless one was sent less than `every` ms ago. -> { searching } or { idle } */
/** The searches to rotate through: those your resumes ask for first, then the saved ones (no repeats). */
async function searchesFor(owner, s) {
    const profile = require("./jobs/profile");
    const mine = profile.resumeSearches(await profile.resumeList(owner).catch(() => []));
    const seen = new Set(mine.map(searchKey));
    return [...mine, ...(s.searches || []).filter((x) => x.on !== false && x.keywords && !seen.has(searchKey(x)))];
}

async function easyShortOf(owner, s, now) {
    const easy = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] }, easyApply: { $ne: false } });
    const paused = s.guestPausedUntil && new Date(s.guestPausedUntil).getTime() > now;
    // At night (outside the apply window) the tablet fills up to the full line too, beside the server.
    const night = !inWindow(s, automation.localParts(now, s.timezone).minutes);
    return easy <= LOW_LINE || Boolean((paused || night) && easy < EASY_LINE);
}

/** In the apply window, with what is in line already covering what today's limit still allows, nothing more is searched for. */
async function limitCovered(owner, s, now) {
    const local = automation.localParts(now, s.timezone);
    if (!inWindow(s, local.minutes) || (s.applyPausedUntil && new Date(s.applyPausedUntil).getTime() > now)) return false;
    const done = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: local.date, status: { $in: s.submit ? ["applied"] : ["applied", "ready"] } });
    const left = Math.max(0, Math.max(1, Number(s.dailyLimit) || 15) - done);
    const easy = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] }, easyApply: { $ne: false } });
    return left > 0 && easy >= left;
}

async function searchStep(owner, s, tablet, now, every) {
    if (s.tabletSearch === false) return { idle: "the tablet does not fill the queue (your switch)" };
    if (await limitCovered(owner, s, now)) return { idle: "the line already covers today's limit" };
    // Server searching: the tablet searches (the old way, title + company) only when Easy Apply runs low, or, while LinkedIn
    // has the server paused, until the Easy Apply line is full.
    const easyShort = s.serverSearch && !s.easyBrowse ? await easyShortOf(owner, s, now) : false;
    if (s.serverSearch && !easyShort) return { idle: "jobs are searched by the server" };
    const searches = await searchesFor(owner, s);
    if (!searches.length) return { idle: "no searches set" };
    if (s.lastSearchAt && now - new Date(s.lastSearchAt).getTime() < every) return { idle: "searched recently" };
    const pick = pickSearch(s, searches, now);
    // One server per minute sends it. The key carries the last search's time, so a weak search followed at once by the next
    // role (lastSearchAt cleared by saveFound) is not blocked by the 3- or 15-minute window the previous one fell in.
    const lastMs = s.lastSearchAt ? new Date(s.lastSearchAt).getTime() : 0;
    if (!await automation.claim(`li-search:${owner}:${lastMs}:${Math.floor(now / 60000)}`)) return { idle: "another server searches" };
    const window = windowFor(s, pick);
    // Every other search is without the Easy Apply filter, so jobs that apply on the company's own site are found too.
    // With few company forms in line every search is one: its cards are both kinds, so Easy Apply is still fed.
    const forms = await require("../models/jobApplication").countDocuments({ owner, status: "ready_to_apply" });
    const companyOn = (await require("./jobs/tablet").companyState(owner, now)).on;
    const companySite = !easyShort && companyOn && (forms < COMPANY_LOW || (Number(s.searchIndex) || 0) % 2 === 1);   // Easy short: Easy Apply searches
    const entry = await automation.queue(tablet, "li_search", { keywords: pick.keywords, location: pick.location || "India", window, companySite });
    if (!entry) return { idle: "the tablet's queue is full" };
    await LiSettings.updateOne({ owner }, { $set: { searchIndex: Math.max(0, searches.indexOf(pick)) + 1, lastSearchAt: new Date(now) } });
    return { searching: pick.keywords, window };
}

/** One small server search when it is due (until TOPUP_LINE jobs wait). The tablet is not touched, so it runs with applying off too. */
async function serverFill(owner, now = now0(), { force = false, fetchImpl } = {}) {
    const s = await settingsOf(owner);
    if (!s.serverSearch) return null;
    if (s.guestPausedUntil && new Date(s.guestPausedUntil).getTime() > now) return { idle: "LinkedIn search paused" };
    const waiting = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] } });
    // Easy Apply in line is held at EASY_LINE; company-site jobs have no cap, so their searches go on at the same pace.
    const easyWaiting = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] }, easyApply: { $ne: false } });
    const easyFull = easyWaiting >= EASY_LINE;
    const every = waiting <= LOW_LINE ? GUEST_LOW_EVERY_MS : GUEST_EVERY_MS;
    if (!force && s.guestAt && now - new Date(s.guestAt).getTime() < every) return null;
    const searches = await searchesFor(owner, s);
    if (!searches.length) return { idle: "no searches set" };
    if (!await automation.claim(`li-guest:${owner}:${Math.floor(now / 60000)}`)) return null;
    const pick = pickSearch(s, searches, now);
    const window = windowFor(s, pick);
    const easy = !s.easyBrowse && !easyFull && (Number(s.guestTurn) || 0) % 2 === 0;
    const r = await require("./liGuest").search({ keywords: pick.keywords, location: pick.location || "India", window, easy }, { now, ...(fetchImpl ? { fetchImpl } : {}) });
    if (r.wait) return null;
    if (r.blocked) {
        const minutes = require("./liGuest").nextBackoff(Number(s.guestBackoff) || 0);
        await LiSettings.updateOne({ owner }, { $set: { guestAt: new Date(now), guestBackoff: minutes, guestPausedUntil: new Date(now + minutes * 60000) } });
        await runLog(owner, null, "search", `LinkedIn refused the job search (${r.blocked}): no more requests for ${minutes} minutes`, null, "warn");
        return { blocked: r.blocked, minutes };
    }
    await LiSettings.updateOne({ owner }, { $set: { searchIndex: Math.max(0, searches.indexOf(pick)) + 1, guestAt: new Date(now), guestTurn: (Number(s.guestTurn) || 0) + 1, guestBackoff: 0, guestPausedUntil: null } });
    const saved = await saveFound(owner, { keywords: pick.keywords, location: pick.location || "India", window, companySite: !easy, source: "server", jobs: r.jobs.map((j) => ({ ...j, easyApply: easy })) });
    return { searched: pick.keywords, easy, ...saved };
}

/* ---------------- Easy Apply straight from the search (easyBrowse) ---------------- */

/** The years a description asks for ("3+ years of experience"), or null. Pure. */
function jdYears(text) {
    const m = /(\d{1,2})\s*(?:\+|(?:-|–|to)\s*\d{1,2}\+?)?\s*(?:years?|yrs?)\b[^.\n]{0,40}?experience/i.exec(String(text || ""));
    return m ? Number(m[1]) : null;
}

/** The tablet has a job open: apply to it now? Title, company and description decide. -> { apply, jobId } | { apply: false, why, stop? } */
async function consider(owner, { title = "", company = "", location = "", description = "", keywords = "", submit = true, easy = true, platform = "linkedin" } = {}, now = now0()) {
    if (platform === "naukri") return considerNaukri(owner, { title, company, location, description, keywords, submit }, now);
    title = String(title).trim().slice(0, 200); company = String(company).trim().slice(0, 200);
    if (!title || !company) return { apply: false, why: "no title or company" };
    const s = await settingsOf(owner);
    const no = (why, stop = false) => ({ apply: false, why, stop });
    if (!s.enabled) return no("applying is off", true);
    if (submit && s.applyPausedUntil && new Date(s.applyPausedUntil).getTime() > now) return no("applying is paused", true);
    const local = automation.localParts(now, s.timezone);
    const sent = await LiJob.find({ owner, platform: { $ne: "naukri" }, status: "applied", day: local.date }).select("company").lean();
    if (submit && sent.length >= Math.max(1, Number(s.dailyLimit) || 15)) return no("today's limit is reached", true);
    const jobsDone = require("./jobs/done");
    if ((await jobsDone.doneKeys(owner)).has(jobsDone.keyFor(company, title))) return no("already applied to this role");
    if (sent.filter((j) => String(j.company || "").toLowerCase() === company.toLowerCase()).length >= jobsDone.PER_COMPANY_DAY) return no("enough for this company today");
    const key = keyOf(title, company);
    const had = await LiJob.findOne({ owner, key }).lean();
    if (had && (["applied", "applying", "needs_answer", "external"].includes(had.status) || (had.status === "failed" && had.attempts >= MAX_ATTEMPTS))) return no(`this job is ${had.status}`);
    const sc = scoreJob({ title, description: String(description).slice(0, 20000), expMin: jdYears(description), easyApply: true }, s);   // a company-site job is opened too, for its link
    if (sc.score < Math.max(0.35, Number(s.minScore) || 0.35)) return no(sc.why);
    const commandId = `browse-${new mongoose.Types.ObjectId()}`;
    const job = await LiJob.findOneAndUpdate({ owner, key }, {
        $setOnInsert: { owner, key, platform: "linkedin", source: "tablet", title, company, location: placeOf(location), search: String(keywords).slice(0, 120) },
        $set: { ...(description ? { about: String(description).slice(0, 6000) } : {}), status: "applying", commandId, score: sc.score, scoreWhy: sc.why, easyApply: easy !== false, lastSeenAt: new Date(now) },
        $inc: { attempts: 1 },
        $push: { events: { $each: [event("opened_from_search", `Matches (${sc.why}): applying from the search`)], $slice: -MAX_EVENTS } }
    }, { upsert: true, returnDocument: "after" });
    return { apply: true, jobId: String(job._id), why: sc.why };
}

/** Naukri, applied from the results list: the same question ("is this job one to apply to?") with Naukri's own limit, settings and job rows. */
async function considerNaukri(owner, { title, company, location, description, keywords, submit }, now) {
    title = String(title).trim().slice(0, 200); company = String(company).trim().slice(0, 200);
    if (!title || !company) return { apply: false, why: "no title or company" };
    const no = (why, stop = false) => ({ apply: false, why, stop });
    const nk = await require("./naukri").settingsOf(owner);
    if (!nk.enabled) return no("Naukri applying is off", true);
    const s = await settingsOf(owner);
    const local = automation.localParts(now, nk.timezone || s.timezone);
    const done = await LiJob.countDocuments({ owner, platform: "naukri", day: local.date, status: { $in: submit ? ["applied"] : ["applied", "ready"] } });
    if (done >= Math.max(1, Number(nk.dailyLimit) || 15)) return no("today's Naukri limit is reached", true);
    const jobsDone = require("./jobs/done");
    if ((await jobsDone.doneKeys(owner)).has(jobsDone.keyFor(company, title))) return no("already applied to this role");
    const key = keyOf(title, company);
    const had = await LiJob.findOne({ owner, key }).lean();
    if (had && (["applied", "applying", "needs_answer", "external", "skipped"].includes(had.status) || (had.status === "failed" && had.attempts >= MAX_ATTEMPTS))) return no(`this job is ${had.status}`);
    // The title must be one of the roles searched ("Cashiering Analyst" and "Assistant Professor" are not).
    const roles = (nk.searches || []).filter((x) => x.on !== false && x.keywords).map((x) => x.keywords);
    // A job turned down here is kept as skipped, so the tablet passes its card next time without opening it.
    const rejectNaukri = async (why) => {
        await LiJob.updateOne({ owner, key }, { $setOnInsert: { owner, key, platform: "naukri", source: "tablet", title, company, location: placeOf(location), search: String(keywords).slice(0, 120), status: "skipped" }, $set: { lastSeenAt: new Date(now), scoreWhy: String(why).slice(0, 200) } }, { upsert: true }).catch(() => {});
        return no(why);
    };
    if (!require("./jobs/discovery").roleFits(title, roles)) return rejectNaukri("not one of your roles");
    const sc = scoreJob({ title, description: String(description).slice(0, 20000), expMin: jdYears(description), easyApply: true }, s);
    if (sc.score < Math.max(0.35, Number(nk.minScore) || 0.35)) return rejectNaukri(sc.why);
    const commandId = `browse-${new mongoose.Types.ObjectId()}`;
    const job = await LiJob.findOneAndUpdate({ owner, key }, {
        $setOnInsert: { owner, key, platform: "naukri", source: "tablet", title, company, location: placeOf(location), search: String(keywords).slice(0, 120) },
        $set: { status: "applying", commandId, score: sc.score, scoreWhy: sc.why, easyApply: true, lastSeenAt: new Date(now) },
        $inc: { attempts: 1 },
        $push: { events: { $each: [event("opened_from_search", `Matches (${sc.why}): applying from the Naukri list`)], $slice: -MAX_EVENTS } }
    }, { upsert: true, returnDocument: "after" });
    return { apply: true, jobId: String(job._id), why: sc.why };
}

/** What happened to a job applied from the search (the same words as a li_apply answer). */
async function outcome(owner, { jobId, message = "", submit = true } = {}, now = now0()) {
    if (!mongoose.isValidObjectId(jobId)) return false;
    const job = await LiJob.findOne({ _id: jobId, owner, status: "applying" }).lean();
    if (!job) return false;
    await onAck({ owner, commands: [{ id: job.commandId, type: job.platform === "naukri" ? "nk_apply" : "li_apply", args: { submit } }] }, { id: job.commandId, ok: true, message: String(message).slice(0, 600) }, now);
    const s = await settingsOf(owner);
    // Naukri says the day's apply quota is over: Naukri stops until the next day, the other systems carry on.
    if (job.platform === "naukri" && /^limit/i.test(String(message))) {
        const next = (Math.floor((now + 19800000) / 86400000) + 1) * 86400000 - 19800000 + 10 * 60000;   // 00:10 IST tomorrow
        await require("../models/nkSettings").updateOne({ owner }, { $set: { dryUntil: new Date(next), lastStatus: "Naukri apply quota is over for today" } });
        await LiJob.updateOne({ _id: job._id }, { $set: { status: "found" } });
    }
    if (/^applied:/.test(message) && job.platform !== "naukri") {
        const local = automation.localParts(now, s.timezone);
        const done = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, day: local.date, status: "applied" });
        const gap = browseGap(windowRemainingMinutes(s, local.minutes), (Number(s.dailyLimit) || 15) - done, s.gapMin, Math.random, s.gapMax);
        await LiSettings.updateOne({ owner }, { $set: { nextAt: new Date(now + gap * 60000) } });
    }
    return true;
}

/** Minutes to the next application: the time left shared over the applications left, then 50% to 150% of that at random, so no two
 *  gaps are alike. At least gapMin (1); no upper limit, so a few applications spread over the whole window. */
function browseGap(minutesLeft, applicationsLeft, gapMin = 1, random = Math.random, gapMax = 0) {
    // The gap you set (gapMin..gapMax, random), not the whole window shared over the limit (that made 6 to 20 minutes between
    // applications: 12 in 4 hours, 17 Dec 2026).
    const lo = Math.max(1, Number(gapMin) || 1), hi = Math.max(lo, Number(gapMax) || lo);
    return lo + random() * (hi - lo);
}

/**
 * A test of the whole LinkedIn apply flow (for an applicant's page and app): the tablet searches the first role, opens an opening that
 * fits, and fills its Easy Apply form to the end WITHOUT sending it. -> { queued } or throws a message for the person.
 */
async function testRun(owner, count = 1, now = now0()) {
    const s = await settingsOf(owner);
    const tablet = await tabletOf(owner, now);
    if (!tablet) { const e = new Error("Your tablet is not online. Open Stashr Hub on it and try again."); e.status = 409; throw e; }
    if (tabletBusy(tablet, now)) { const e = new Error("The tablet is busy right now. Try again in a few minutes."); e.status = 409; throw e; }
    // One search run fills one application; the roles take turns, as in real applying.
    const want = Math.max(1, Math.min(10, Math.floor(Number(count)) || 1));
    const roles = await searchesFor(owner, s);
    let queued = 0, first = "";
    for (let i = 0; i < want; i++) {
        const pick = roles.length ? roles[i % roles.length] : { keywords: "software engineer", location: "India" };
        const entry = await automation.queue(tablet, "li_search", { keywords: pick.keywords, location: pick.location || "India", window: "week", browse: true, submit: false, easyOnly: true });
        if (!entry) break;
        queued++; first = first || pick.keywords;
    }
    if (!queued) { const e = new Error("The tablet's queue is full. Try again in a minute."); e.status = 409; throw e; }
    await LiSettings.updateOne({ owner }, { $set: { testAt: new Date(now), testRole: first, testCount: queued } });
    await runLog(owner, null, "test", `Test started: ${queued} application${queued > 1 ? "s" : ""} to fill, none sent`, null);
    return { queued, role: first };
}

const TEST_STEPS = { test: 1, opened: 1, easy_apply: 1, page: 1, next: 1, result: 1, search_result: 1, submitting: 1 };
/** What the test did so far, in plain lines. */
async function testView(owner, now = now0()) {
    const s = await settingsOf(owner);
    if (!s.testAt) return null;
    const at = new Date(s.testAt);
    const rows = await require("../models/liLog").find({ owner, at: { $gte: at } }).sort({ at: 1 }).limit(300).lean();
    const lines = rows.filter((r) => TEST_STEPS[r.step]).map((r) => ({ at: r.at, level: r.level, text: String(r.msg || "").replace(/^(RESULT: )/, "").slice(0, 160) }))
        .filter((l, i, a) => !/^page read:/.test(l.text) && !(i > 0 && a[i - 1].text === l.text)).slice(-30);
    const asked = Math.max(1, Number(s.testCount) || 1);
    const ran = rows.filter((r) => r.step === "search_result").length;
    const results = rows.filter((r) => r.step === "result" && r.src === "server");
    const filled = results.filter((r) => /^(ready|applied)/i.test(String(r.msg || ""))).length;
    const failed = results.filter((r) => /^failed/i.test(String(r.msg || ""))).length;
    const finished = ran >= asked;
    const running = !finished && now - at.getTime() < Math.min(60, 10 * asked) * 60000;
    const end = running || !rows.length ? now : new Date(rows[rows.length - 1].at).getTime();
    const seconds = Math.max(0, Math.round((end - at.getTime()) / 1000));
    return { at, role: s.testRole || "", asked, filled, failed, seconds, perApp: filled ? Math.round(seconds / filled) : null, running, finished, ok: finished ? filled > 0 : null, lines };
}

/** Sends the tablet to search the next role and apply to what matches. */
async function browseStep(owner, s, tablet, now) {
    const searches = await searchesFor(owner, s);
    if (!searches.length) return { idle: "no searches set" };
    // Every role in turn, so each one is looked at; none is rested.
    const pick = searches[(Number(s.searchIndex) || 0) % searches.length];
    if (!await automation.claim(`li-browse:${owner}:${Math.floor(now / 60000)}`)) return { idle: "another server searches" };
    const entry = await automation.queue(tablet, "li_search", { keywords: pick.keywords, location: pick.location || "India", window: "week", browse: true, submit: s.submit === true,
        // For the friend every other turn searches all jobs, newest first: those without Easy Apply go to the company's own site.
        easyOnly: !(require("./tenant").isFriend() && Math.floor((Number(s.searchIndex) || 0) / searches.length) % 2 === 1) });
    if (!entry) return { idle: "the tablet's queue is full" };
    await LiSettings.updateOne({ owner }, { $set: { searchIndex: (Number(s.searchIndex) || 0) + 1, lastSearchAt: new Date(now) } });
    return { searching: pick.keywords };
}

/** "Search now" from the website: sends the next saved search to the tablet at once (no 25-minute wait), to see whether searching works. */
async function searchNow(owner, now = now0()) {
    const refuse = (status, message) => Object.assign(new Error(message), { status });
    const s = await settingsOf(owner);
    const searches = await searchesFor(owner, s);
    if (!searches.length) throw refuse(400, "No searches are set. Add some under Settings.");
    if (s.serverSearch) {
        const r = await serverFill(owner, now, { force: true });
        if (!r || !r.searched) throw refuse(409, "The server searched LinkedIn a moment ago or is paused. Try again later.");
        return { searching: r.searched, location: "", window: "day" };
    }
    const tablet = await tabletOf(owner, now);
    if (!tablet) throw refuse(409, "The tablet is offline.");
    if (tabletBusy(tablet, now)) throw refuse(409, "The tablet is busy with another job or a WhatsApp message. Try again in a few minutes.");
    const pick = pickSearch(s, searches, now);
    const window = windowFor(s, pick);
    const entry = await automation.queue(tablet, "li_search", { keywords: pick.keywords, location: pick.location || "India", window });
    if (!entry) throw refuse(409, "The tablet has too much queued already.");
    await LiSettings.updateOne({ owner }, { $set: { searchIndex: Math.max(0, searches.indexOf(pick)) + 1, lastSearchAt: new Date(now) } });
    await runLog(owner, null, "dispatch", `Search now (asked on the website): “${pick.keywords}” in ${pick.location || "any place"}, posted in the last ${window === "week" ? "week" : "24 hours"}`);
    return { searching: pick.keywords, location: pick.location || "", window };
}

const lastStatus = new Map();      // owner -> the last status written (so a tick writes only when it changes)
async function tickAll(now = now0()) {
    for (const owner of await LiSettings.distinct("owner")) {
        try {
            schedulePendingQuestionSweep(owner, now);
            await serverFill(owner, now).catch((e) => console.log("[linkedin] server search failed:", e.message));
            const r = await tickOwner(owner, now);
            const text = r.idle ? r.idle : r.applying ? "applying" : r.searching ? `searching “${r.searching}”` : "";
            if (text && text !== "another server took it" && text !== "another server searches" && lastStatus.get(String(owner)) !== text) {
                lastStatus.set(String(owner), text);
                await LiSettings.updateOne({ owner }, { $set: { lastStatus: text, lastStatusAt: new Date(now) } });
                // The page only keeps the latest status; the log keeps every change, so a quiet morning can be explained afterwards.
                await runLog(owner, null, "dispatch", text);
            }
        } catch (e) { console.log("[linkedin] tick failed:", e.message); }
    }
}

/* ---------------- what the tablet sends while it works ---------------- */

/** A card's place line, or "" when LinkedIn's banner or other text was read in its place ("You’re now using AI-powered job search…"). */
function placeOf(v) {
    const t = String(v || "").trim();
    if (!t || t.length > 80 || /AI-powered|job search|filters|Learn more|You[’']re now/i.test(t)) return "";
    return t;
}

/** One server-side line of the run log (never throws). */
async function runLog(owner, job, step, msg, data = null, level = "info") {
    require("./eventLog").record("linkedin", `${step}: ${msg}`, level);
    try { await LiLog.create({ owner, job: job || undefined, src: "server", level, step, msg: String(msg).slice(0, 1000), data }); } catch (e) { /* the log never breaks a run */ }
}

/** The tablet's lines for one run (sent at the end of every run). -> lines kept */
async function tabletLog(owner, jobId, lines = []) {
    const job = mongoose.isValidObjectId(jobId) ? new mongoose.Types.ObjectId(String(jobId)) : undefined;
    const docs = (Array.isArray(lines) ? lines : []).slice(0, 400).map((l) => ({
        owner, job, src: "tablet", level: ["info", "warn", "error"].includes(l && l.level) ? l.level : "info",
        step: String((l && l.step) || "").slice(0, 40), msg: String((l && l.msg) || "").slice(0, 1500),
        at: l && l.at && Number.isFinite(Number(l.at)) ? new Date(Number(l.at)) : new Date()
    }));
    for (const d of docs) require("./eventLog").record("tablet", `${d.step}: ${d.msg}`, d.level);
    for (const d of docs) await require("./formFailures").record(owner, "linkedin", d.msg);
    if (docs.length) await LiLog.insertMany(docs, { ordered: false }).catch(() => {});
    return docs.length;
}

/** What happened in the last days: results by kind, the most common failures and the questions that waited for you. */
async function logSummary(owner, days = 7, now = now0()) {
    const since = new Date(now - days * 24 * 3600 * 1000);
    const jobs = await LiJob.find({ owner, updatedAt: { $gte: since } }).select("company title status result attempts updatedAt").lean();
    const byStatus = jobs.reduce((m, j) => ((m[j.status] = (m[j.status] || 0) + 1), m), {});
    const fails = {};
    for (const j of jobs.filter((x) => x.status === "failed" || /^failed|Could not|Stuck/.test(x.result || ""))) {
        const k = String(j.result || "").replace(/“[^”]*”/g, "“…”").replace(/\d+\/\d+ pages/g, "N/M pages").slice(0, 120);
        (fails[k] = fails[k] || []).push(`${j.company} | ${j.title}`.slice(0, 80));
    }
    const warn = await LiLog.aggregate([{ $match: { owner, at: { $gte: since }, level: { $in: ["warn", "error"] } } }, { $group: { _id: "$step", n: { $sum: 1 }, last: { $last: "$msg" } } }, { $sort: { n: -1 } }, { $limit: 20 }]);
    const asked = await LiQuestion.find({ owner, updatedAt: { $gte: since }, source: { $in: ["telegram", "web"] } }).select("text answer status").limit(100).lean();
    return { days, since, jobs: jobs.length, byStatus, failures: Object.entries(fails).map(([why, list]) => ({ why, n: list.length, jobs: list.slice(0, 8) })).sort((a, b) => b.n - a.n), warnings: warn.map((w) => ({ step: w._id, n: w.n, last: w.last })), askedYou: asked.map((q) => ({ q: q.text.slice(0, 160), a: q.answer, status: q.status })) };
}

/** The jobs a search found. -> { added, kept } */
/** "0-2 Yrs", "3-6 years" -> the lower bound, or null. Pure. */
function expMinOf(v) { const m = /(\d+)\s*(?:-|to|–)\s*\d+\s*y|(\d+)\+?\s*y/i.exec(String(v || "")); return m ? Number(m[1] || m[2]) : null; }

async function saveFound(owner, { keywords = "", location = "", jobs = [], platform = "linkedin", window = "", companySite = false, source = "tablet" } = {}) {
    const s = await settingsOf(owner);
    const naukri = platform === "naukri";
    const minScore = naukri ? Math.max(0.35, Number((await require("./naukri").settingsOf(owner)).minScore ?? 0.35)) : Math.max(0.35, Number(s.minScore) || 0.35);
    const years = Number(profileOf(s).totalExperienceYears) || 0;
    let added = 0, easy = 0, fresh = 0;
    for (const raw of (Array.isArray(jobs) ? jobs : []).slice(0, 60)) {
        const title = String(raw.title || "").trim().slice(0, 200), company = String(raw.company || "").trim().slice(0, 200);
        if (!title || !company || /AI-powered job search/i.test(company)) continue;   // the page's banner, not a company
        const expMin = expMinOf(raw.experience);
        let sc = scoreJob({ title, description: raw.description, skills: raw.skills, experience: raw.experience, expMin, easyApply: !naukri || companySite || raw.easyApply !== false }, s);
        // Naukri says the experience it wants ("3-6 Yrs"): more than a year above yours is skipped.
        if (naukri && expMin !== null && expMin > years + 1) sc = { score: 0, why: `asks for ${expMin}+ years (you have ${years})` };
        // Naukri: companies in Gurgaon first (your choice). Other cities are not refused, they just wait behind.
        if (naukri && sc.score > 0) {
            const place = String(raw.location || "");
            if (/gurgaon|gurugram/i.test(place)) sc = { score: Math.min(1, Math.round((sc.score + 0.3) * 100) / 100), why: `${sc.why}; in Gurgaon` };
            else if (place) sc = { score: Math.max(0.01, Math.round((sc.score - 0.15) * 100) / 100), why: `${sc.why}; not in Gurgaon (${place.slice(0, 40)})` };
        }
        const key = (naukri ? "nk|" : "") + keyOf(title, company);
        const posted = String(raw.posted || "").slice(0, 60);
        const postedAt = postedAtOf(posted);
        const jobUrl = naukri ? "" : cleanJobUrl(raw.url);
        const r = await LiJob.updateOne({ owner, key }, {
            $setOnInsert: { owner, key, platform, source: ["server", "laptop", "tablet"].includes(source) ? source : "tablet", title, company, location: placeOf(raw.location), search: String(keywords).slice(0, 120), searchLocation: String(location).slice(0, 120), status: sc.score >= minScore ? "found" : "skipped", events: [event("found", `${naukri ? "Naukri" : "LinkedIn"} search “${keywords}” in ${location || "any place"}: ${sc.why} (score ${sc.score})`)] },
            $set: { score: sc.score, scoreWhy: sc.why, lastSeenAt: new Date(), easyApply: raw.easyApply !== false, expMin, posted, ...(raw.description ? { about: String(raw.description).slice(0, 6000) } : {}), ...(postedAt ? { postedAt: new Date(postedAt) } : {}), ...(jobUrl ? { jobUrl } : {}) }
        }, { upsert: true });
        if (r.upsertedCount) { added++; if (sc.score >= minScore) fresh++; }
        else if (sc.score >= minScore && !naukri) {
            // Put aside at the start of the day (refreshLine) and found again by today's search: it is still on LinkedIn, back in line.
            const back = await LiJob.updateOne({ owner, key, status: "skipped", result: { $regex: `^${PUT_ASIDE}` } }, {
                $set: { status: "found", result: "", search: String(keywords).slice(0, 120), searchLocation: String(location).slice(0, 120) },
                $push: { events: { $each: [event("found", `Found again by today's search “${keywords}”: back in line`)], $slice: -MAX_EVENTS } }
            });
            if (back.modifiedCount) fresh++;
        }
        if (r.matchedCount && companySite && sc.score >= minScore) {
            // A company-site card scored out earlier (not by you, and never tried): this search wants it, so it is back in line.
            const back = await LiJob.updateOne({ owner, key, status: "skipped", result: { $in: ["", null] }, "events.step": { $ne: "skipped" } }, {
                $set: { status: "found" },
                $push: { events: { $each: [event("found", `Found again by the company-site search “${keywords}”: back in line`)], $slice: -MAX_EVENTS } }
            });
            if (back.modifiedCount) fresh++;
        }
        if (raw.easyApply !== false) easy++;
    }
    const total = Array.isArray(jobs) ? jobs.length : 0;
    await runLog(owner, null, "search", `${naukri ? "Naukri" : "LinkedIn"} search “${keywords}” in ${location || "any place"}: ${total} cards read, ${easy} Easy Apply, ${added} new, ${fresh} of them in line${window ? ` (posted in the last ${window === "week" ? "week" : "24 hours"})` : ""}`, { platform, total, easy, added, fresh, window });
    {
        // What this search yielded: a field that keeps finding nothing new is rested by pickSearch (LinkedIn and Naukri alike).
        const Model = naukri ? require("../models/nkSettings") : LiSettings;
        const cur = naukri ? await require("./naukri").settingsOf(owner) : s;
        const key = searchKey({ keywords, location });
        const prior = ((cur.searchStats || {})[key] || {}).zero || 0;
        // Runs in a row with nothing new in line. A 24-hour run that finds nothing only moves the search to a week (windowFor);
        // the search rests only when its week runs keep finding nothing too.
        const win = window === "week" || window === "day" ? window : "";
        // A search that read no card at all says nothing about the role (the page did not load, LinkedIn answered nothing): it is neither
        // a run with nothing new nor a good one, so the role keeps its count and is not rested for it.
        const read = Array.isArray(jobs) ? jobs.length : 0;
        const zero = read === 0 ? prior : fresh < MIN_FRUITFUL_RESULTS ? prior + 1 : 0;
        // A role that gave too little: the next search (LinkedIn: its week fallback, then the next role; Naukri: the next role)
        // starts on the next minute's tick instead of waiting out the usual 3 to 15 minutes. A good result keeps the usual pace.
        let moveOn = false;
        if (read > 0) {
            // Weak result, or an urgent batch still short of BATCH_SIZE new jobs: the next search follows at once.
            const lineNow = naukri ? BATCH_SIZE + LOW_LINE : await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, status: { $in: ["found", "queued"] } });
            const refilling = lineNow < LOW_LINE + BATCH_SIZE && lineNow <= LOW_LINE + fresh;
            // Outside the apply window the bulk top-up goes on until about 40 are waiting.
            const lp = automation.localParts(Date.now(), cur.timezone);
            const topUp = !naukri && !inWindow(cur, lp.minutes) && lp.minutes >= TOPUP_FROM && lp.minutes < TOPUP_TO && lineNow < TOPUP_LINE;
            if (fresh < MIN_FRUITFUL_RESULTS || refilling || topUp) {
                // The log line of this very search is already written, so it counts: at most QUICK_BUDGET searches per half hour.
                const recent = await LiLog.countDocuments({ owner, step: "search", "data.platform": platform, at: { $gte: new Date(Date.now() - QUICK_WINDOW_MS) } });
                moveOn = recent <= QUICK_BUDGET;
            }
        }
        await Model.updateOne({ owner }, { $set: { [`searchStats.${key}`]: { zero, at: new Date(), last: fresh, window: win }, ...(moveOn ? { lastSearchAt: null } : {}) } });
    }
    return { added, seen: jobs.length };
}

/** Runs fn over the items, `limit` at a time; the results keep the items' order. */
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) { const k = next++; out[k] = await fn(items[k], k); }
    }));
    return out;
}

/** The answers for one page of a form. -> { answers: [{ i, answer }], missing: [label] } and, when something is missing, the job waits. */
const ANSWER_WAIT_MS = 45 * 1000;   // an older Hub gives up at 60 s; the check of the answers runs after this
// A newer Hub says how long it keeps the page open: the local models get that time, then Groq, and only then the question waits.
const waitFor = (ms) => Math.max(ANSWER_WAIT_MS, Math.min(210 * 1000, (Number(ms) || 0) - 60 * 1000));

async function answerPage(owner, jobId, { page = "", fields = [], waitMs = 0 } = {}, opts = {}) {
    const { complete } = opts;
    const job = await LiJob.findOne({ _id: jobId, owner });
    if (!job) { const e = new Error("Unknown job"); e.status = 404; throw e; }
    const s = await settingsOf(owner);
    const profile = profileOf(s);
    const bank = await LiQuestion.find({ owner }).lean();
    const answers = [], missing = [], waiting = [];
    // The questions of the page are answered together (4 at a time): a page of boxes the model must answer used to wait for each
    // call in turn (average 4.7 s, up to 28 s a page; the tablet gives up at 60 s). answerField only reads, so the order does not matter.
    const prepared = fields.slice(0, 40).map((raw) => { const f = raw || {}; return { label: String(f.label || "").slice(0, 400), kind: ["text", "number", "choice", "select", "check", "multi"].includes(f.kind) ? f.kind : "text", options: Array.isArray(f.options) ? f.options.slice(0, 500).map(String) : [], required: f.required !== false, value: String(f.value || "").slice(0, 300) }; });
    // The form stays open on the tablet for 60 s: what the models (Groq, then the local one) have not answered by ANSWER_WAIT_MS is
    // left pending, the job waits in line, and it is applied again (found by title and company) once the answer is there.
    const until = Date.now() + (opts.waitMs || waitFor(waitMs));
    const inTime = (work) => new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve({ pending: true }), Math.max(0, until - Date.now()));
        work.then(resolve, reject).finally(() => clearTimeout(t));
    });
    const results = await mapLimit(prepared, 4, (field) => inTime(brain.answerField(field, { profile, bank, complete, localMs: waitMs ? Math.max(0, until - Date.now() - 30000) : undefined })));
    // The local models read the page of answers once more against your facts; an answer they call wrong is left for you, not sent.
    try {
        const v = await brain.verifyAnswers(prepared.map((f, i) => ({ label: f.label, value: results[i] && !results[i].skip && !results[i].pending ? results[i].answer : "" })), profile);
        for (const label of v.bad) { const i = prepared.findIndex((f) => f.label === label); if (i >= 0) results[i] = { skip: true, discard: true, reason: "The models doubted this answer against your resume, so it was not sent." }; }
    } catch { /* the rule checks already ran */ }
    for (let i = 0; i < prepared.length; i++) {
        const field = prepared[i];
        const r = results[i];
        if (r.skip && r.discard) {
            const q = await brain.remember(owner, field, {
                status: "ignored", answer: "", source: "profile", confidence: 0,
                ignoredReason: String(r.reason || "No resume-grounded answer is available.").slice(0, 240),
                suggestion: ""
            });
            await clearQuestionMessage(owner, q);
            continue;
        }
        if (r.skip) continue;
        if (r.pending) {
            let q = await brain.remember(owner, field, { fact: r.fact || null });
            // An answer the resume rules saved earlier that the model no longer trusts (a fixed rule): the question is open again,
            // or the job would be released at once and ask the same thing for ever.
            if (q.status === "answered" && (q.source === "seed" || q.source === "profile")) {
                q = await LiQuestion.findOneAndUpdate({ _id: q._id }, { $set: { status: "pending", answer: "", source: "telegram", confidence: 0 }, $unset: { answeredAt: 1 } }, { returnDocument: "after" });
            }
            if (q.status === "pending") {
                await LiQuestion.updateOne({ _id: q._id }, { $addToSet: { jobs: job._id } });
                waiting.push(q);
            }
            missing.push(field.label);
            continue;
        }
        answers.push({ i, answer: r.answer, source: r.source });
        job.answers.push({ q: field.label.slice(0, 200), a: String(r.answer).slice(0, 200), source: r.source });
        // The model's answers and the prebuilt ones go into the bank too, so the nightly run can learn from those that went out.
        if (r.source === "llm" || r.source === "seed") {
            const q = await brain.remember(owner, field, {});
            const stale = q.status === "answered" && q.source === "seed" && r.source === "seed" && q.answer !== String(r.answer);   // a rule answer that changed
            if (q.status !== "answered" || stale) await LiQuestion.updateOne({ _id: q._id }, { $set: { answer: String(r.answer), status: "answered", source: r.source, aiProvider: r.provider || "", ignoredReason: "", confidence: r.source === "seed" ? 0.8 : 0.6, answeredAt: new Date() }, $unset: { autoResolvingAt: "" } });
            // If this field was already waiting in Telegram from an earlier run, remove its stale prompt now.
            await clearQuestionMessage(owner, q);
        }
        await LiQuestion.updateOne({ owner, norm: brain.norm(field.label), kind: field.kind }, { $inc: { uses: 1 }, $set: { lastUsedAt: new Date() } });
    }
    if (job.answers.length > 120) job.answers = job.answers.slice(-120);
    job.events.push(event("page", `${page || "A page"}: ${answers.length} answered${missing.length ? `, ${missing.length} unknown` : ""}`));
    if (missing.length) {
        job.status = "needs_answer";
        job.waitingFor = [...new Set([...(job.waitingFor || []).map(String), ...waiting.map((q) => String(q._id))])].map((x) => new mongoose.Types.ObjectId(x));
        job.events.push(event("needs_answer", `Not sent: waiting for your answer to ${missing.map((m) => `“${m.slice(0, 80)}”`).join(", ")}`));
    }
    if (job.events.length > MAX_EVENTS) job.events = job.events.slice(-MAX_EVENTS);
    await job.save();
    await runLog(owner, job._id, "page", `${page || "A page"}: ${answers.length} answered, ${missing.length} unknown`, {
        fields: fields.slice(0, 40).map((f, i) => ({ label: String((f || {}).label || "").slice(0, 160), kind: (f || {}).kind, options: ((f || {}).options || []).slice(0, 12), value: String((f || {}).value || "").slice(0, 80), answer: (answers.find((a) => a.i === i) || {}).answer, source: (answers.find((a) => a.i === i) || {}).source })),
        missing });
    // The tablet gets its answers now; the local model's suggestions and the Telegram questions follow without holding it up.
    const ask = waiting.length ? (async () => {
        for (const q of waiting) {
            try {
                if (!q.suggestion) {
                    const g = await brain.suggest({ label: q.text, kind: q.kind, options: q.options }, profile, bank, { complete });
                    if (g) await LiQuestion.updateOne({ _id: q._id, status: "pending" }, { $set: { suggestion: String(g).slice(0, 300) } });
                }
                await askInTelegram(owner, q, job);
            } catch (e) { console.log("[linkedin] telegram ask failed:", e.message); }
        }
    })() : Promise.resolve();
    if (opts.waitForAsks) await ask;
    return { answers, missing };
}

/** A step the tablet reports (opened, page 2/4, pressed Next, submitted...). */
async function tabletEvent(owner, jobId, { step, note } = {}) {
    if (!mongoose.isValidObjectId(jobId)) return false;
    // The job's own link, copied from the tablet's ⋮ → Share menu: kept so a later apply can open the job directly.
    if (step === "link") {
        const u = cleanJobUrl(note);
        if (u) await LiJob.updateOne({ _id: jobId, owner, $or: [{ jobUrl: "" }, { jobUrl: null }, { jobUrl: { $exists: false } }] }, { $set: { jobUrl: u } });
        return Boolean(u);
    }
    const r = await LiJob.updateOne({ _id: jobId, owner }, { $push: { events: { $each: [event(step || "step", note || "")], $slice: -MAX_EVENTS } } });
    return r.matchedCount > 0;
}

/**
 * The tablet's answer for a LinkedIn command. The message starts with what happened:
 *   "applied: ..."  "ready: ..." (dry run, stopped before Submit)  "needs_answer: ..."  "yield: ..." (WhatsApp needed the tablet)
 *   "external: ..." (no Easy Apply)  "not_found: ..."  anything else is a failure.
 */
/** A failure that is the tablet's, not the job's: LinkedIn's search did not open, nothing was on screen, the run timed out. Pure. */
const tabletTrouble = (msg) => /did not open|\(screen:\s*\)|^failed: Took too long/i.test(String(msg || ""));

/** Two searches in a row that brought nothing good (no job applied to, none worth applying to in line): Easy Apply rests 25 minutes and the other systems get the tablet. */
async function noteEasySearch(owner, cmd, now) {
    const s = await settingsOf(owner);
    const since = new Date(new Date(cmd.sentAt || cmd.createdAt || now).getTime() - 60000);
    const minScore = Math.max(0.35, Number(s.minScore) || 0.35);
    const good = await LiJob.countDocuments({ owner, platform: { $ne: "naukri" }, updatedAt: { $gte: since }, $or: [{ status: "applied" }, { status: { $in: ["found", "queued"] }, score: { $gte: minScore } }] });
    const empty = good ? 0 : (Number(s.emptyRuns) || 0) + 1;
    await LiSettings.updateOne({ owner }, { $set: empty >= 2 ? { emptyRuns: 0, dryUntil: new Date(now + 25 * 60000) } : { emptyRuns: empty } });
}

async function onAck(device, ack, now = now0()) {
    const cmd = (device.commands || []).find((c) => c.id === ack.id && ["li_apply", "li_search", "nk_apply", "nk_search"].includes(c.type));
    if (!cmd) return null;
    const msg = String(ack.message || "");
    if (cmd.type === "li_search" || cmd.type === "nk_search") {
        // The tablet repeats its recent answers with every report: log each search's outcome once. Without this a search that
        // failed on the tablet ("search did not open", not signed in) left no trace anywhere, and nothing new ever reached the line.
        if (await automation.claim(`li-search-ack:${ack.id}`)) {
            const kw = cmd.args && cmd.args.keywords ? ` “${String(cmd.args.keywords).slice(0, 60)}”` : "";
            await runLog(device.owner, null, "search_result", `${cmd.type === "nk_search" ? "Naukri" : "LinkedIn"} search${kw} on the tablet: ${ack.ok ? "" : "FAILED: "}${msg.slice(0, 400)}`, { ok: Boolean(ack.ok) }, ack.ok ? "info" : "warn");
        }
        if (cmd.type === "nk_search" && cmd.args && cmd.args.browse) await require("./naukri").noteBrowse(device.owner, msg, ack.ok, now);
        if (cmd.type === "li_search") await noteEasySearch(device.owner, cmd, now);
        return { search: msg };
    }
    // Once per command: the tablet repeats its recent answers with every report, and each repeat had sent "Applied" to
    // Telegram again (every minute). Only the job still applying under this command takes the answer, and it takes it atomically.
    const job = await LiJob.findOneAndUpdate({ commandId: ack.id, owner: device.owner, status: "applying" }, { $set: { status: "acked" } }, { returnDocument: "before" }).lean();
    if (!job) return null;
    await runLog(device.owner, job._id, "result", msg.slice(0, 600), { ok: Boolean(ack.ok), submit: Boolean(cmd.args && cmd.args.submit), attempts: job.attempts }, ack.ok && /^(applied|ready)/.test(msg) ? "info" : "warn");
    const s = await settingsOf(device.owner);
    const local = automation.localParts(now, s.timezone);
    const kind = ack.ok ? (/^(\w+):/.exec(msg) || [])[1] || "applied" : (/^(\w+):/.exec(msg) || [])[1] || "failed";
    const note = msg.replace(/^\w+:\s*/, "");
    if (kind === "applied" || kind === "applied_before") await require("./jobs/done").remember(device.owner, { company: job.company, title: job.title, location: job.location, via: job.platform || "linkedin", url: job.jobUrl, ref: job._id, at: new Date(now) });
    if (kind === "applied") {
        await addEvent(job._id, "applied", note || "Application sent", { status: "applied", day: local.date, appliedAt: new Date(now), result: note });
        // The answers that went out count for the nightly learning.
        for (const a of job.answers || []) await LiQuestion.updateOne({ owner: device.owner, norm: brain.norm(a.q) }, { $inc: { sentUses: 1 } });
        await notify(device.owner, `✅ <b>Applied on ${job.platform === "naukri" ? "Naukri" : "LinkedIn"}</b>\n${esc(job.title)} at ${esc(job.company)}`);
    } else if (kind === "ready") {
        await addEvent(job._id, "ready", note || "Every page filled; stopped before Submit (dry run)", { status: "ready", day: local.date, result: note });
    } else if (kind === "needs_answer") {
        if (job.status !== "needs_answer") await addEvent(job._id, "needs_answer", note || "Waiting for an answer", { status: "needs_answer" });
    } else if (kind === "yield") {
        await addEvent(job._id, "paused", note || "WhatsApp needed the tablet; it will be tried again", { status: "queued" });
        await LiJob.updateOne({ _id: job._id }, { $inc: { attempts: -1 } });
    } else if (kind === "limit") {
        // LinkedIn's daily Easy Apply limit: the job goes back in line untouched and applying pauses for 12 hours.
        await addEvent(job._id, "paused", note || "LinkedIn's daily Easy Apply limit", { status: "found" });
        await LiJob.updateOne({ _id: job._id }, { $inc: { attempts: -1 } });
        await LiSettings.updateOne({ owner: device.owner }, { $set: { nextAt: new Date(now + 12 * 3600 * 1000) } });
        await notify(device.owner, "⏸ <b>LinkedIn's daily Easy Apply limit reached</b>\nApplying pauses for 12 hours; searching goes on.");
    } else if (kind === "skipped") {
        await addEvent(job._id, "skipped", note || "Not a fit", { status: "skipped", result: note });
    } else if (kind === "external" || kind === "not_found" || kind === "applied_before") {
        // The company's own link, as the tablet read it from the page LinkedIn opened: Jobs Autopilot picks it up (importLinkedIn).
        const link = kind === "external" ? (/https:\/\/[^\s"<>]+/.exec(note) || [])[0] : "";
        if (link) await LiJob.updateOne({ _id: job._id }, { $set: { applyUrl: link.slice(0, 1000) } });
        if (kind === "external") await LiSettings.updateOne({ owner: device.owner }, { $set: { nextAt: null } });   // nothing was applied: no gap
        await addEvent(job._id, kind, note, { status: kind === "applied_before" ? "applied" : kind === "external" ? "external" : "failed", result: note });
        if (kind === "not_found" && job.platform !== "naukri") {
            await LiSettings.updateOne({ owner: device.owner }, { $set: { nextAt: null } });
        }
    } else {
        // LinkedIn failures are terminal for this automatic run. The website's Try again action
        // can still requeue one manually. Naukri keeps its existing three-attempt retry policy.
        const linkedInFailure = job.platform !== "naukri";
        // The tablet could not even open LinkedIn (screen off or locked, LinkedIn's error page, nothing on screen): not this job's
        // fault. It goes back in line (twice at most) and applying waits 5 minutes for the tablet to recover.
        if (linkedInFailure && tabletTrouble(msg) && job.attempts < 3) {
            await addEvent(job._id, "paused", `The tablet could not open LinkedIn (${note.slice(0, 100)}); it will be tried again in a few minutes`, { status: "found" });
            await LiSettings.updateOne({ owner: device.owner }, { $set: { nextAt: new Date(now + 5 * 60 * 1000) } });
            return { job: String(job._id), kind: "retry" };
        }
        await addEvent(job._id, "failed", note || "The tablet could not finish", {
            status: linkedInFailure || job.attempts >= MAX_ATTEMPTS ? "failed" : "queued",
            result: note
        });
        if (linkedInFailure) {
            await LiSettings.updateOne({ owner: device.owner }, { $set: { nextAt: null } });
        }
    }
    return { job: String(job._id), kind };
}

/* ---------------- Telegram ---------------- */

const esc = (t) => String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function notify(owner, html) {
    // Learning summaries are job updates; keep them on Stashr and answer only to /jobs.
    return false;
}

// Few questions at a time: at most this many unanswered in the chat, and this many in a day. The rest wait their turn.
const MAX_OPEN = 3, MAX_A_DAY = 10;
const STARTED = Date.now();

/** Sends one question to Telegram with the answer box open under it (again only if it was asked more than a day ago). */
async function askInTelegram(owner, q, job, heading = "LinkedIn needs your answer", { blocking = false } = {}) {
    // Job-related prompts and questions remain on the Stashr Jobs page in silent mode.
    return false;
    const fresh = await LiQuestion.findById(q._id).lean();
    if (!fresh || fresh.status !== "pending") return false;
    if (fresh.askedAt && Date.now() - new Date(fresh.askedAt).getTime() < 24 * 3600 * 1000) return false;
    const dayStart = new Date(`${new Date(Date.now() + 19800000).toISOString().slice(0, 10)}T00:00:00+05:30`);
    const asked = await LiQuestion.find({ owner, _id: { $ne: fresh._id }, askedAt: { $gte: new Date(Date.now() - 24 * 3600 * 1000) } }).select("status text norm askedAt").lean();
    const open = asked.filter((x) => x.status === "pending");
    // A question that holds back a filled company form is not held back by the day's limit (it still waits for room in the chat).
    if (open.length >= (blocking ? MAX_OPEN + 1 : MAX_OPEN) || (!blocking && asked.filter((x) => new Date(x.askedAt) >= dayStart).length >= MAX_A_DAY)) return false;
    // The same thing is already in the chat: one answer will settle both.
    const topic = topicOf(fresh.text);
    if (open.some((x) => (topic && topicOf(x.text) === topic) || brain.similarity(x.norm, fresh.norm) >= 0.72)) return false;
    const User = require("../models/schema");
    const tb = require("./telegramBot");
    const user = await User.findById(owner).select("telegram telegramHookId dataKey name");
    if (!user) return false;
    const state = await tb.readState(user);
    if (!state || !state.chatId || !state.botToken) return false;
    const opts = fresh.options || [];
    const sug = String(fresh.suggestion || "");
    const list = opts.slice(0, 30).map((o, i) => `${i + 1}) ${esc(o.slice(0, 80))}${o.toLowerCase() === sug.toLowerCase() ? " ⭐" : ""}`).join("\n");
    const text = `💼 <b>${esc(heading)}</b>\n${esc(job.title)} at ${esc(job.company)}\n\n❓ <b>${esc(fresh.text)}</b>` +
        (fresh.kind === "number" ? "\n(a number)" : "") + (list ? `\n${list}` : "") + (sug ? `\n\n🤖 Suggested: <b>${esc(sug.slice(0, 200))}</b>` : "") +
        `\n\n✍️ Type your answer in the box below${opts.length ? " (the number or the words)" : ""}${sug ? ", or send <b>ok</b> to use the suggestion" : ""}. It is used for every job that asks this.`;
    const r = await tb.send(state.botToken, state.chatId, text, { reply_markup: { force_reply: true, input_field_placeholder: opts.length ? "Number or answer" : "Your answer" } });
    const mid = r && r.ok && r.result && r.result.message_id;
    await LiQuestion.updateOne({ _id: fresh._id }, { $set: { askedAt: new Date(), ...(mid ? { tgMessageId: mid } : {}) } });
    return Boolean(mid);
}

/** The next waiting question (the one most jobs wait for first), when there is room in the chat. */
async function askNext(owner) {
    const waiting = await LiQuestion.find({ owner, status: "pending" }).lean();
    const JobApplication = require("../models/jobApplication");
    const forms = await JobApplication.find({ owner, status: "needs_input" }).select("title company pendingQuestions").lean();
    const formOf = (q) => forms.find((a) => (a.pendingQuestions || []).some((p) => String(p.questionId) === String(q._id)));
    waiting.sort((a, b) => Boolean(formOf(b)) - Boolean(formOf(a)) || (b.jobs || []).length - (a.jobs || []).length || new Date(a.createdAt) - new Date(b.createdAt));
    for (const q of waiting) {
        // The models get their turn first: a question goes to you only once they have failed it (the sweep then sets its next try
        // hours ahead), or after ten minutes without them.
        const failed = q.autoResolvingAt && new Date(q.autoResolvingAt).getTime() > Date.now() + 60000;
        if (!failed && Date.now() - new Date(q.createdAt).getTime() < 3 * 3600000) continue;   // the models get three hours before anything is asked of you
        const form = formOf(q);
        if (form) { if (await askInTelegram(owner, q, form, "A company application needs your answer", { blocking: true })) return true; continue; }
        const job = await LiJob.findOne({ _id: { $in: q.jobs || [] } }).select("title company").lean()
            || await JobApplication.findOne({ owner, "pendingQuestions.questionId": q._id }).select("title company").lean();
        if (job && await askInTelegram(owner, q, job)) return true;
    }
    return false;
}

/** Once a question is answered (on the website or in Telegram), its question message leaves the chat too. Never throws. */
async function clearQuestionMessage(owner, q) {
    try {
        if (!q || !q.tgMessageId) return;
        const User = require("../models/schema");
        const user = await User.findById(owner);
        if (user && await require("./telegramBot").deleteMessageFor(user, q.tgMessageId)) await LiQuestion.updateOne({ _id: q._id }, { $set: { tgMessageId: null } });
    } catch { /* the chat is optional */ }
}

/** You answered in Telegram (a reply to the question, or a button). -> the text to answer with, or null when it was not about LinkedIn. */
async function answerFromTelegram(owner, { replyToId, text, questionId, optionIndex, useSuggestion } = {}) {
    let q = null;
    if (questionId && mongoose.isValidObjectId(questionId)) q = await LiQuestion.findOne({ _id: questionId, owner });
    else if (replyToId) q = await LiQuestion.findOne({ owner, tgMessageId: Number(replyToId) });
    if (!q) return null;
    let answer = useSuggestion ? q.suggestion || undefined : optionIndex !== undefined ? q.options[Number(optionIndex)] : String(text || "").trim();
    // Typed in the box: "2" picks the second option, "ok" takes the suggestion.
    const opts = q.options || [], typed = String(text || "").trim().toLowerCase();
    if (typed && !opts.some((o) => o.toLowerCase() === typed)) {
        if (q.suggestion && /^(ok|okay|yes use it)$/.test(typed)) answer = q.suggestion;
        else if (opts.length && /^\d{1,2}\)?$/.test(typed) && opts[parseInt(typed, 10) - 1] !== undefined) answer = opts[parseInt(typed, 10) - 1];
    }
    if (answer === undefined) return "That option is gone.";
    const r = await brain.teach(owner, q._id, answer, "telegram");
    if (!r || r.error) return `❌ ${esc((r && r.error) || "Could not save that.")}`;
    await clearQuestionMessage(owner, q);
    for (const o of r.also || []) await clearQuestionMessage(owner, o);
    if (q.fact) await setFacts(owner, { [q.fact]: r.question.answer });
    const released = await releaseAnswered(owner);
    await askNext(owner).catch(() => {});
    return `✅ Saved: “${esc(q.text.slice(0, 80))}” → <b>${esc(r.question.answer)}</b>.` + ((r.also || []).length ? ` Also used for ${r.also.length} similar question${r.also.length > 1 ? "s" : ""}.` : "") + (released ? ` ${released} job${released > 1 ? "s" : ""} will be opened and filled again.` : "");
}


/**
 * Revisit questions already waiting from older runs. Resume rules and the full configured AI chain are retried; a question
 * is either answered, or moved out of the question queue as ignored when no truthful resume-backed answer exists. Never invents facts.
 */
const JUNK_Q = /^\s*(company|from|to|job description|description|town|postcode|post code|zip( code)?|vorname|nachname)\s*\*?\s*:?\s*$|\b(hast du|wie bist du|gewünschter|gehaltsvorstellung|arbeitserlaubnis|starttermin)\b/i;
async function autoResolvePendingQuestions(owner, { limit = 5, complete } = {}) {
    const cap = Math.max(1, Math.min(20, Number(limit) || 20));   // a batch of up to 20 questions, answered from your resume and saved answers
    const JobApplication = require("../models/jobApplication");
    const JobPosting = require("../models/jobPosting");

    // Not questions at all: a bare section word of a page ("From", "To", "Company"), or a form in German for a job you would not take. They are dropped, never asked.
    await LiQuestion.updateMany({ owner, status: "pending", text: { $regex: JUNK_Q } }, { $set: { status: "ignored", ignoredReason: "Not a real question (page label or foreign-language form)." } });
    // Migrate future timestamps used as retry markers by older releases. A real lease is a recent timestamp.
    await LiQuestion.updateMany({
        owner, status: "pending", autoResolvingAt: { $gt: new Date(Date.now() + 5 * 60 * 1000) }
    }, { $unset: { autoResolvingAt: "" } });

    const free = () => ({
        $and: [
            { $or: [{ autoRetryAt: null }, { autoRetryAt: { $lte: new Date(Date.now()) } }] },
            { $or: [{ autoResolvingAt: null }, { autoResolvingAt: { $lt: new Date(Date.now() - 10 * 60 * 1000) } }] }
        ]
    });
    const pending = await LiQuestion.find({ owner, status: "pending", ...free() })
        .sort({ autoRetryAt: 1, createdAt: 1 }).limit(cap).lean();
    if (!pending.length) {
        return {
            processed: 0, answered: 0, ignored: 0,
            remaining: await LiQuestion.countDocuments({ owner, status: "pending" }), released: 0
        };
    }

    const settings = await settingsOf(owner);
    const profile = profileOf(settings);
    let answered = 0, ignored = 0, processed = 0;

    // A batch is capped at twenty. Sequential inference avoids overloading the local Ollama service.
    for (const row of pending) {
        const leaseAt = new Date();
        const leased = await LiQuestion.findOneAndUpdate({
            _id: row._id, owner, status: "pending", ...free()
        }, { $set: { autoResolvingAt: leaseAt } }, { returnDocument: "after" }).lean();
        if (!leased) continue;

        const field = { label: leased.text, kind: leased.kind || "text", options: leased.options || [], required: true, value: "" };
        let result, form = null, job = null;
        try {
            const bank = await LiQuestion.find({ owner }).lean();
            form = await JobApplication.findOne({ owner, "pendingQuestions.questionId": leased._id })
                .select("posting company title location country").lean();
            if (form) {
                const posting = form.posting ? await JobPosting.findOne({ _id: form.posting, owner })
                    .select("description location country").lean() : null;
                job = {
                    company: form.company, title: form.title,
                    location: form.location || (posting && posting.location) || "",
                    country: form.country || (posting && posting.country) || "",
                    description: (posting && posting.description) || ""
                };
            } else if ((leased.jobs || []).length) {
                const linked = await LiJob.findOne({ _id: { $in: leased.jobs }, owner })
                    .select("title company location searchLocation").lean();
                if (linked) job = {
                    title: linked.title, company: linked.company,
                    location: linked.location || linked.searchLocation || ""
                };
            }
            result = await brain.answerField(field, { profile, bank, complete, stories: Boolean(form), job: job || undefined });
        } catch (e) {
            await LiQuestion.updateOne({ _id: leased._id, owner, status: "pending" }, {
                $set: { autoRetryAt: new Date(Date.now() + 5 * 60 * 1000) },
                $unset: { autoResolvingAt: "" },
                $inc: { autoResolveAttempts: 1 }
            });
            console.log("[linkedin] auto-answer failed for question:", e.message);
            continue;
        }

        if (result && result.answer !== undefined && result.answer !== null && String(result.answer).trim()) {
            const source = result.source === "bank" ? "learned" : result.source || "llm";
            const saved = await LiQuestion.updateOne({ _id: leased._id, owner, status: "pending" }, {
                $set: {
                    status: "answered", answer: String(result.answer).slice(0, 1000), source,
                    aiProvider: result.provider || "", confidence: source === "seed" ? 0.8 : 0.85,
                    answeredAt: new Date(), suggestion: "", ignoredReason: "", autoResolveAttempts: 0
                },
                $unset: { autoResolvingAt: "", autoRetryAt: "" }
            });
            if (saved.modifiedCount) {
                answered++; processed++;
                await clearQuestionMessage(owner, leased);
                if (leased.fact) await setFacts(owner, { [leased.fact]: result.answer });
            }
        } else if (result && (result.discard || result.skip) && (leased.askedAt || leased.tgMessageId || form)) {
            // Questions that need your personal answer remain pending, but are retried only after a backoff.
            await LiQuestion.updateOne({ _id: leased._id, owner, status: "pending" }, {
                $set: { autoRetryAt: new Date(Date.now() + 6 * 3600000) },
                $unset: { autoResolvingAt: "" },
                $inc: { autoResolveAttempts: 1 }
            });
        } else if (result && (result.discard || result.skip)) {
            const saved = await LiQuestion.updateOne({ _id: leased._id, owner, status: "pending" }, {
                $set: {
                    status: "ignored", answer: "", source: "profile", aiProvider: "", confidence: 0,
                    suggestion: "", ignoredReason: String(result.reason || "No truthful resume-backed answer is available.").slice(0, 240)
                },
                $unset: { autoResolvingAt: "", autoRetryAt: "" }
            });
            if (saved.modifiedCount) {
                ignored++; processed++;
                await clearQuestionMessage(owner, leased);
            }
        } else {
            // UNKNOWN / empty model answers back off so the same first item cannot starve the other saved questions.
            await LiQuestion.updateOne({ _id: leased._id, owner, status: "pending" }, {
                $set: { autoRetryAt: new Date(Date.now() + 15 * 60 * 1000) },
                $unset: { autoResolvingAt: "" },
                $inc: { autoResolveAttempts: 1 }
            });
        }
    }

    const released = await releaseAnswered(owner);
    await askNext(owner).catch(() => {});
    const remaining = await LiQuestion.countDocuments({ owner, status: "pending" });
    return { processed, answered, ignored, remaining, released };
}

/* ---------------- the nightly learning ---------------- */

/**
 * Writes what the local model should learn: your current facts and every question with a known answer (yours, the website's,
 * learned ones), to LI_TRAIN_FILE (default ~/stashr/li-train.json on the server). The weekly retrain on the Mac
 * (ml/qwen/retrain.sh) pulls it, fine-tunes the model and puts it back only when it scores better. -> rows written
 */
async function exportTraining(owner, profile, file = process.env.LI_TRAIN_FILE || require("path").join(require("os").homedir(), "stashr", "li-train.json")) {
    if (require("./tenant").isFriend()) return 0;   // his answers never enter your training file
    const rows = (await LiQuestion.find({ owner, status: "answered", source: { $in: ["telegram", "web", "learned"] } }).lean())
        .map((q) => ({ q: q.text, kind: q.kind, options: q.options || [], label: q.answer, source: q.source }));
    // Also what company forms were sent with after the models checked them and the site took them: only forms that were really submitted.
    try {
        const sent = await require("../models/jobApplication").find({ owner, status: "submitted", "answerCache.0": { $exists: true } }).sort({ appliedAt: -1 }).limit(300).select("answerCache").lean();
        const seen = new Set(rows.map((r) => String(r.q).toLowerCase()));
        for (const a of sent) for (const c of a.answerCache || []) {
            const k = String(c.label || "").toLowerCase();
            if (!k || !String(c.value || "").trim() || seen.has(k) || String(c.value).length > 400) continue;
            seen.add(k); rows.push({ q: c.label, kind: "text", options: [], label: String(c.value), source: "submitted" });
        }
    } catch { /* the export of your own answers still stands */ }
    const fs = require("fs");
    fs.mkdirSync(require("path").dirname(file), { recursive: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify({ at: new Date().toISOString(), profile, rows }, null, 0));
    fs.renameSync(file + ".tmp", file);
    return rows.length;
}

async function learn(owner, { now = now0() } = {}) {
    const s = await settingsOf(owner);
    const bank = await LiQuestion.find({ owner }).lean();
    const plan = brain.learnPlan(bank, profileOf(s));
    for (const m of plan.merged) {
        await LiQuestion.updateOne({ _id: m.keep }, { $inc: { uses: m.uses } });
        await LiQuestion.deleteOne({ _id: m.drop, owner });
    }
    if (plan.promoted.length) await LiQuestion.updateMany({ _id: { $in: plan.promoted }, owner }, { $set: { source: "learned", confidence: 0.9 } });
    await setFacts(owner, plan.facts);
    // Titles: learned from every job's outcome, then the jobs still in line are scored again with what was learned.
    const jobs = await LiJob.find({ owner }).select("title status events easyApply").lean();
    const titles = brain.learnTitles(jobs, TARGET);
    await LiSettings.updateOne({ owner }, { $set: { titleWeights: titles.weights, learnedAvoid: titles.avoid } });
    const fresh = { ...s, titleWeights: titles.weights, learnedAvoid: titles.avoid };
    let rescored = 0;
    for (const j of await LiJob.find({ owner, $or: [{ status: "found" }, { status: "skipped", result: { $in: ["", null] } }] }).lean()) {
        if (j.status === "skipped" && (j.events || []).some((e) => e.step === "skipped")) continue;     // your own skips stay skipped
        // A company-site card is in line for its apply link: the Easy Apply rule must not score it out of the line.
        const sc = scoreJob({ ...j, easyApply: true }, fresh);
        const status = sc.score >= (Number(s.minScore) || 0.25) ? "found" : "skipped";
        if (sc.score !== j.score || status !== j.status) { await LiJob.updateOne({ _id: j._id }, { $set: { score: sc.score, scoreWhy: sc.why, status } }); rescored++; }
    }
    const local = automation.localParts(now, s.timezone);
    const stats = { titleWords: Object.keys(titles.weights).length, learnedAvoid: titles.avoid, rescored, at: new Date(now), questions: bank.length - plan.merged.length, answered: bank.filter((q) => q.status === "answered").length, pending: bank.filter((q) => q.status === "pending").length, merged: plan.merged.length, promoted: plan.promoted.length, facts: Object.keys(plan.facts) };
    stats.trainingRows = await exportTraining(owner, profileOf({ ...s, profile: { ...(s.profile || {}), ...plan.facts } })).catch((e) => { console.log("[linkedin] training export failed:", e.message); return 0; });
    await LiSettings.updateOne({ owner }, { $set: { lastLearnDay: local.date, lastLearn: stats } });
    // Pending questions not asked for a day are asked again, a few at a time, so nothing waits forever unseen.
    for (let i = 0; i < MAX_OPEN; i++) if (!await askNext(owner).catch(() => false)) break;
    if (stats.merged || stats.promoted || stats.facts.length || stats.rescored || stats.learnedAvoid.length) await notify(owner, `🧠 <b>LinkedIn model learned tonight</b>\n${stats.answered} answers known, ${stats.pending} waiting for you. Merged ${stats.merged} duplicate questions, trusted ${stats.promoted} of its own answers that went out${stats.facts.length ? `, profile: ${stats.facts.join(", ")}` : ""}. Titles: ${stats.titleWords} words weighted, ${stats.rescored} jobs re-scored${stats.learnedAvoid.length ? `, now avoiding ${stats.learnedAvoid.join(", ")}` : ""}.`);
    return stats;
}

/** "/linkedin" in Telegram: today's count and the questions waiting for an answer. */
async function statusText(owner) {
    const s = await settingsOf(owner);
    const local = automation.localParts(now0(), s.timezone);
    const [today, waiting, found, pending] = await Promise.all([
        LiJob.find({ owner, day: local.date, status: { $in: ["applied", "ready"] } }).lean(),
        LiJob.countDocuments({ owner, status: "needs_answer" }),
        LiJob.countDocuments({ owner, status: { $in: ["found", "queued"] } }),
        LiQuestion.find({ owner, status: "pending" }).limit(10).lean()
    ]);
    const lines = [`💼 <b>LinkedIn auto-apply</b> — ${s.enabled ? (s.submit ? "on" : "on (dry run: stops before Submit)") : "off"}`,
        `Today: ${today.filter((j) => j.status === "applied").length} applied${today.some((j) => j.status === "ready") ? `, ${today.filter((j) => j.status === "ready").length} filled (dry run)` : ""} of ${s.dailyLimit}.`,
        `In line: ${found}. Waiting for your answers: ${waiting}.`];
    for (const j of today.slice(-5)) lines.push(`• ${esc(j.title)} — ${esc(j.company)}`);
    if (pending.length) { lines.push("", "<b>Questions waiting</b> (reply to the question message to answer):"); for (const q of pending) lines.push(`❓ ${esc(q.text.slice(0, 100))}`); }
    return lines.join("\n");
}

module.exports = { testRun, testView, browseGap, consider, outcome, jdYears, serverFill, whatsappInLine, splitSearches, isCombined, searchToFind, cleanJobUrl, tabletTrouble, QUICK_BUDGET, windowFor, LOW_LINE, LOW_LINE_SEARCH_MS, MIN_FRUITFUL_RESULTS, MIN_GOOD_QUEUE, GOOD_MATCH_SCORE, clearQuestionMessage, schedulePendingQuestionSweep, autoResolvePendingQuestions, pickSearch, searchKey, placeOf, expMinOf, postedAtOf, recencyTier, rankJobsForApply, tabletOf, whatsappDueSoon, runLog, tabletLog, logSummary, exportTraining, setFacts, factValue, statusText, settingsOf, profileOf, scoreJob, tabletBusy, inWindow, gapMs, windowRemainingMinutes, nextApplicationGapMs, dailyPaceBehind, dailyPaceGapMs, tickOwner, tickAll, searchNow, saveFound, answerPage, tabletEvent, onAck, askInTelegram, askNext, answerFromTelegram, learn, releaseAnswered, keyOf, TABLET_TYPES };

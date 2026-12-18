/*
 * The discovery engine: reads every enabled JobSource (utils/jobs/sources.js), keeps the postings that fit the preferences,
 * de-duplicates them (same source id; same opening on another source), reads their requirements and scores them against the
 * candidate (utils/jobs/match.js). Each source run updates that source's health, so a broken feed is visible at once.
 *
 *   runSource(owner, source, { candidate, settings })  -> { found, kept, added, updated, closed, ms }
 *   runDue(owner, { force })                            -> per-source results (only sources whose interval has passed, unless force)
 *   search(owner, filters)                              -> postings from the database (manual search over everything discovered)
 */
const JobSource = require("../../models/jobSource");
const JobPosting = require("../../models/jobPosting");
const JobAutopilotSettings = require("../../models/jobAutopilotSettings");
const { fetchSource, atsOfUrl } = require("./sources");
const { fingerprint, countryOf, lower, normTitle, normCompany } = require("./text");
const { parseJobDescription } = require("./jdParse");
const { matchJob } = require("./match");
const { candidateOf, candidateFinder } = require("./profile");

const HISTORY = 30;
const runDueLocks = new Map();             // serialize scheduled and urgent refreshes per account

/** Default feeds: companies hiring in India for AI/ML, backend and data roles (all checked live on 12 Dec 2026). */
const DEFAULT_SOURCES = [
    { type: "greenhouse", board: "mongodb", company: "MongoDB" },
    { type: "greenhouse", board: "databricks", company: "Databricks" },
    { type: "greenhouse", board: "rubrik", company: "Rubrik" },
    { type: "greenhouse", board: "gitlab", company: "GitLab" },
    { type: "greenhouse", board: "razorpaysoftwareprivatelimited", company: "Razorpay" },
    { type: "greenhouse", board: "groww", company: "Groww" },
    { type: "greenhouse", board: "stripe", company: "Stripe" },
    { type: "lever", board: "paytm", company: "Paytm" },
    { type: "lever", board: "meesho", company: "Meesho" },
    { type: "lever", board: "zeta", company: "Zeta" },
    { type: "lever", board: "cred", company: "CRED" },
    { type: "ashby", board: "sarvam", company: "Sarvam AI" },
    { type: "ashby", board: "openai", company: "OpenAI" },
    { type: "smartrecruiters", board: "Freshworks", company: "Freshworks" },
    { type: "workday", url: "https://salesforce.wd12.myworkdayjobs.com/External_Career_Site", company: "Salesforce", searchText: "India" }
];
/** Added later (each had India openings when checked on 12 Dec 2026); existing accounts get them once. */
const MORE_SOURCES = [
    ...[["inmobi", "InMobi"], ["druva", "Druva"], ["twilio", "Twilio"], ["datadog", "Datadog"], ["elastic", "Elastic"], ["okta", "Okta"], ["coinbase", "Coinbase"], ["airbnb", "Airbnb"], ["figma", "Figma"], ["zscaler", "Zscaler"], ["hackerrank", "HackerRank"], ["observeai", "Observe.AI"], ["commvault", "Commvault"], ["newrelic", "New Relic"], ["sumologic", "Sumo Logic"], ["samsara", "Samsara"]].map(([board, company]) => ({ type: "greenhouse", board, company })),
    { type: "lever", board: "fampay", company: "FamPay" },
    ...[["notion", "Notion"], ["atlan", "Atlan"], ["smallest", "Smallest AI"], ["composio", "Composio"], ["supabase", "Supabase"]].map(([board, company]) => ({ type: "ashby", board, company })),
    ...[["hevodata", "Hevo Data"], ["nium", "Nium"]].map(([board, company]) => ({ type: "lever", board, company })),
    ...[["NielsenIQ", "NielsenIQ"], ["LinkedIn3", "LinkedIn"], ["Sutherland", "Sutherland"], ["Experian", "Experian"], ["BoschGroup", "Bosch"], ["WesternDigital", "Western Digital"]].map(([board, company]) => ({ type: "smartrecruiters", board, company })),
    ...[["contentstack", "Contentstack"], ["smartsheet", "Smartsheet"], ["sambanovasystems", "SambaNova"], ["yext", "Yext"], ["coupang", "Coupang"]].map(([board, company]) => ({ type: "greenhouse", board, company })),
    ...[["bolna", "Bolna"], ["plane", "Plane"], ["ema", "Ema"], ["signoz", "SigNoz"]].map(([board, company]) => ({ type: "ashby", board, company })),
    // Added 13 Dec 2026, each with an early-career India opening that day.
    ...[["sigmoid", "Sigmoid"], ["purestorage", "Pure Storage"], ["starburst", "Starburst"], ["fivetran", "Fivetran"]].map(([board, company]) => ({ type: "greenhouse", board, company })),
    { type: "lever", board: "mindtickle", company: "Mindtickle" },
    // Added 13 Dec 2026 (second round): big tech on open boards, each with a target-role India opening that day.
    ...[["cloudflare", "Cloudflare"], ["netskope", "Netskope"], ["anthropic", "Anthropic"], ["coursera", "Coursera"]].map(([board, company]) => ({ type: "greenhouse", board, company })),
    ...[["snowflake", "Snowflake"], ["kong", "Kong"], ["tekion", "Tekion"], ["clickhouse", "ClickHouse"]].map(([board, company]) => ({ type: "ashby", board, company })),
    // Added 14 Dec 2026: open boards with India openings that day.
    ...[["highradius", "HighRadius"], ["roblox", "Roblox"], ["towerresearchcapital", "Tower Research Capital"], ["doordashusa", "DoorDash"], ["duolingo", "Duolingo"], ["block", "Block"]].map(([board, company]) => ({ type: "greenhouse", board, company })),
    // Amazon's own career site (public search feed). Applying needs an Amazon sign-in, so its matches are listed for you.
    ...["software engineer", "data", "machine learning"].map((q) => ({ type: "amazon", board: q, company: "Amazon", searchText: q })),
    // The tablet cannot open this form yet, so its matches are listed for you.
    { type: "smartrecruiters", board: "Swiggy", company: "Swiggy" }
];
// 14 Dec 2026: boards checked live that list jobs in India (the first number is how many), added to every account.
const FRESHER_SOURCES = [
    ...["anaplan", "zenoti", "nice", "five9", "6sense", "zuora", "flexport", "mixpanel", "braze", "fastly", "scaleai", "salesloft"].map((board) => ({ type: "greenhouse", board, company: board === "6sense" ? "6sense" : board.charAt(0).toUpperCase() + board.slice(1) })),
    ...[["harvey", "Harvey"], ["temporal", "Temporal"], ["zapier", "Zapier"]].map(([board, company]) => ({ type: "ashby", board, company })),
    { type: "workday", url: "https://accenture.wd103.myworkdayjobs.com/AccentureCareers", company: "Accenture", searchText: "India" },
    // Added later on 14 Dec 2026: more tech / product boards that list India jobs (checked live).
    ...[["bitwarden", "Bitwarden"], ["singlestore", "SingleStore"], ["yugabyte", "Yugabyte"], ["neo4j", "Neo4j"], ["launchdarkly", "LaunchDarkly"], ["yubico", "Yubico"]].map(([board, company]) => ({ type: "greenhouse", board, company })),
    ...[["bureau", "Bureau"], ["anyscale", "Anyscale"], ["redis", "Redis"]].map(([board, company]) => ({ type: "ashby", board, company })),
    ...[["saviynt", "Saviynt"], ["pocketfm", "Pocket FM"]].map(([board, company]) => ({ type: "lever", board, company }))
    ,
    // 14 Dec 2026, third check: a few more boards with India openings.
    ...[["togetherai", "Together AI"], ["turing", "Turing"], ["truefoundry", "TrueFoundry"], ["devrev", "DevRev"]].map(([board, company]) => ({ type: "greenhouse", board, company })),
    ...[["spotdraft", "SpotDraft"], ["mindbody", "Mindbody"]].map(([board, company]) => ({ type: "ashby", board, company }))
];
// 15 Dec 2026: reputed employers with India openings on Workday (each checked live: the board answered with jobs for "India").
const REPUTED_SOURCES = [
    ["https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite", "NVIDIA"], ["https://adobe.wd5.myworkdayjobs.com/external_experienced", "Adobe"],
    ["https://ms.wd5.myworkdayjobs.com/External", "Morgan Stanley"], ["https://paypal.wd1.myworkdayjobs.com/jobs", "PayPal"], ["https://hp.wd5.myworkdayjobs.com/ExternalCareerSite", "HP"],
    ["https://motorolasolutions.wd5.myworkdayjobs.com/Careers", "Motorola Solutions"], ["https://wf.wd1.myworkdayjobs.com/WellsFargoJobs", "Wells Fargo"], ["https://pwc.wd3.myworkdayjobs.com/Global_Experienced_Careers", "PwC"],
    ["https://cisco.wd5.myworkdayjobs.com/Cisco_Careers", "Cisco"], ["https://workday.wd5.myworkdayjobs.com/Workday", "Workday"]
].map(([url, company]) => ({ type: "workday", url, company, searchText: "India" }));
const REMOTE_SOURCES = [
    { type: "remoteok", board: "all", company: "Remote OK" },
    { type: "jobicy", board: "all", company: "Jobicy" },
    { type: "arbeitnow", board: "all", company: "Arbeitnow" },
    { type: "remotive", board: "all", company: "Remotive", everyMin: 360 }
];
const SOURCES_VERSION = 16;
/** Where you want to work (your instruction of 14 Dec 2026): India and these abroad, nowhere else. */
const MY_COUNTRIES = ["india", "united states", "united kingdom", "united arab emirates", "canada", "germany"];
const addSources = async (owner, list) => { for (const d of list) await JobSource.updateOne({ owner, type: d.type, board: d.board || "", url: d.url || "" }, { $setOnInsert: { owner, ...d, board: d.board || "", url: d.url || "" } }, { upsert: true }).catch(() => {}); };

async function settingsOf(owner) {
    let s = await JobAutopilotSettings.findOne({ owner });
    if (!s) {
        s = await JobAutopilotSettings.findOneAndUpdate({ owner }, { $setOnInsert: { owner } }, { upsert: true, returnDocument: "after" });
        // A new account starts with the default feeds (they can be switched off or removed on the website).
        await addSources(owner, [...DEFAULT_SOURCES, ...MORE_SOURCES, ...FRESHER_SOURCES, ...REPUTED_SOURCES, ...REMOTE_SOURCES]);
        // Fresh accounts receive the same explicit country scope as upgraded accounts.
        s.preferences.countries = MY_COUNTRIES;
        s.sourcesVersion = SOURCES_VERSION;
        await s.save();
    } else if ((s.sourcesVersion || 0) < SOURCES_VERSION) {
        await addSources(owner, [...MORE_SOURCES, ...FRESHER_SOURCES, ...REPUTED_SOURCES, ...REMOTE_SOURCES]);
        // Once: jobs outside India are wanted too (your instruction of 13 Dec 2026).
        await JobAutopilotSettings.updateOne({ owner }, { $set: { sourcesVersion: SOURCES_VERSION }, ...((s.sourcesVersion || 0) < 7 ? { $addToSet: { "preferences.countries": "anywhere" } } : {}) });
        // Once: more openings are queued, from a match of 45 instead of 55 (13 Dec 2026: "apply to as many as show up").
        if ((s.sourcesVersion || 0) < 9) await JobAutopilotSettings.updateOne({ owner, minScore: 55 }, { $set: { minScore: 45 } });
        // Once: only the chosen countries, no longer "anywhere" (14 Dec 2026).
        if ((s.sourcesVersion || 0) < 14) await JobAutopilotSettings.updateOne({ owner }, { $set: { "preferences.countries": MY_COUNTRIES } });
        s = await JobAutopilotSettings.findOne({ owner });
    }
    return s;
}

/** Is this a place outside your countries? "Remote - Colombia" is; plain "Remote", "Remote - APAC" and an Indian city are not. Pure. */
const FOREIGN_IN_TITLE = /\b(japan|singapore|australia|new zealand|korea|china|taiwan|philippines|indonesia|vietnam|united states|usa|us only|canada|latam|brazil|mexico|americas|united kingdom|uk|ireland|germany|france|europe|emea|israel)\b/i;
function elsewhere(location, countries = ["india"], title = "") {
    // "Engineer (Japan, Singapore)" posted as "Remote, APAC": the title says where you must live.
    const named = (String(title).match(/\([^)]*\)|\[[^\]]*\]/g) || []).join(" ");
    const here = /\b(india|bengaluru|bangalore|gurugram|gurgaon|delhi|ncr|noida|mumbai|pune|hyderabad|chennai)\b/i;
    if (countries.map(lower).includes("india") && !countries.map(lower).includes("anywhere") && FOREIGN_IN_TITLE.test(named) && !here.test(`${location} ${title}`)) return true;
    const wanted = countries.map(lower), found = countryOf(location);
    if (wanted.includes("anywhere")) return false;              // abroad is fine too (your choice)
    if (found) return !wanted.includes(found);
    const rest = lower(location).replace(/\b(fully|remote|hybrid|on-?site|work from home|wfh|anywhere|global|worldwide|distributed|flexible|multiple locations?|in|or|and|the|office|apac|asia( pacific)?|emea)\b/g, " ").replace(/[^a-z]+/g, " ").trim();
    if (!rest) return false;
    return !/\b(india|bengaluru|bangalore|gurugram|gurgaon|delhi|ncr|noida|mumbai|pune|hyderabad|chennai|kolkata|ahmedabad|jaipur|chandigarh|kochi|indore)\b/.test(rest);
}

// Words that alone say nothing about the role: "analyst" or "engineer" is in every third job title.
const COMMON_WORDS = new Set(["developer", "engineer", "engineering", "analyst", "software", "associate", "junior", "senior", "intern", "trainee", "specialist", "scientist", "i", "ii"]);
/** Is the title one of your roles: every word of a role, or all of its telling words ("backend" for "Backend Developer")? Pure. */
function roleFits(title, roles) {
    const t = normTitle(title);
    if (!(roles || []).length) return true;
    const in_ = (w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(t);
    return roles.some((r) => {
        const words = normTitle(r).split(" ").filter(Boolean), telling = words.filter((w) => !COMMON_WORDS.has(w));
        return words.length && (words.every(in_) || (telling.length && telling.every(in_)));
    });
}

/**
 * An opening for a fresher, whatever its title: the title or the first lines of the description say so (fresher, entry level, new grad,
 * graduate / campus / trainee, "0-1 years", 2025 / 2026 batch), it is a technical role, and it asks for at most one year. Pure.
 */
const FRESHER_SIGNAL = /\b(freshers?|entry[- ]level|new[- ]?grads?|recent graduates?|graduate (engineer|program|trainee|role)|campus|trainee|apprentice|early career|early talent|junior|associate (software|engineer|developer|analyst|data)|(software|engineer|developer) i\b|sde[- ]?(1|i)\b|0\s*(-|to|–)\s*[12]\s*(years?|yrs?)|(2025|2026|2027) (batch|graduates?|passouts?)|no (prior )?experience (is )?(required|needed))\b/i;
const TECH_ROLE = /\b(engineer|developer|programmer|analyst|scientist|sde|software|data|machine learning|ml|ai|python|backend|full[- ]?stack|devops|cloud|qa|test|automation|research|technology|technical|support engineer|trainee)\b/i;
const NOT_TECH = /\b(sales|account executive|business development|recruiter|talent acquisition|marketing|customer success|hr\b|human resources|finance|accountant|legal|counsel|content writer|designer)\b/i;
function fresherOpening(p) {
    const title = String(p.title || ""), head = String(p.description || "").slice(0, 1500);
    if (NOT_TECH.test(title) || !TECH_ROLE.test(title)) return false;
    if (/\b(senior|sr\.?|lead|principal|staff|manager|director|architect|head of|vp)\b/i.test(title)) return false;
    const yrs = [...`${title} ${head}`.matchAll(/(\d{1,2})\s*\+?\s*(?:-|to|–)?\s*(\d{1,2})?\s*(?:years?|yrs?)\b/gi)].map((m) => Number(m[1]));
    if (yrs.length && Math.min(...yrs) > 1) return false;
    return FRESHER_SIGNAL.test(title) || FRESHER_SIGNAL.test(head);
}

/** Does the description demand US citizenship or a security clearance? Only for jobs outside India. Pure. */
const CITIZEN_ONLY = /\b(requires?|required|requiring|must (be|have|hold|possess)|only|restricted to)\b.{0,60}\b(us|united states) (citizen(ship)?|persons?)\b|\b(requires?|must (have|hold|possess|obtain)|active)\b.{0,60}\bsecurity clearance\b|\b(us|united states) citizen(ship)?( is)? (required|only|mandatory)\b|\bsecurity clearance( is)? (required|mandatory)\b/i;
function citizensOnly(description, location = "") {
    if (countryOf(location) === "india") return false;
    return String(description || "").replace(/\bU\.\s?S\.(A\.)?/g, "US").split(/[.;!?\n•]+/)
        .some((s) => CITIZEN_ONLY.test(s) && !/\b(not|no|without|regardless|discriminat\w*|preferred|a plus|nice to have)\b/i.test(s));
}

/** Does a posting fit the preferences at all (before scoring)? -> "" or the reason it was left out. */
function prefilter(p, prefs, maxAgeDays, now = Date.now()) {
    const title = lower(p.title);
    if (!title) return "no title";
    if ((prefs.excludedCompanies || []).some((c) => c && normCompany(c) === normCompany(p.company))) return "excluded company";
    if (p.postedAt && now - new Date(p.postedAt).getTime() > maxAgeDays * 86400000) return "too old";
    if ((prefs.countries || []).length && elsewhere(p.location, prefs.countries, p.title)) return `outside your countries (${p.location})`;
    if (citizensOnly(p.description, p.location)) return "needs US citizenship or a security clearance";
    if (!roleFits(p.title, prefs.targetRoles) && !fresherOpening(p)) return "title is not a target role";
    if ((prefs.workplaces || []).length && p.workplace !== "unknown" && !prefs.workplaces.includes(p.workplace)) return `${p.workplace} not wanted`;
    if ((prefs.employmentTypes || []).length && p.employmentType && !prefs.employmentTypes.some((t) => lower(p.employmentType).includes(lower(t)))) return "employment type";
    return "";
}

function scorePosting(p, candidate, settings) {
    const requirements = parseJobDescription({ title: p.title, description: p.description });
    const match = matchJob(requirements, candidate, { weights: settings.weights, posting: { title: p.title, location: p.location, workplace: p.workplace }, prefs: settings.preferences });
    const avoid = (settings.preferences.avoidTitleWords || []).find((w) => w && new RegExp(`(^|[^a-z])${lower(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(lower(p.title)));
    if (avoid) match.flags.push({ kind: "avoided_title", text: `Title contains "${avoid}" (in your avoid list).` });
    return { requirements, match: { ...match, profileHash: candidate.hash, at: new Date() } };
}

function noteHealth(src, { ok, found = 0, added = 0, ms = 0, error = "", code = "" }) {
    const set = { lastRunAt: new Date(), lastMs: ms };
    const hist = { at: new Date(), ok, found, added, ms, error: String(error).slice(0, 160) };
    if (ok) {
        Object.assign(set, { lastOkAt: new Date(), lastError: "", lastErrorCode: "", consecutiveFailures: 0, lastFound: found, lastNew: added, emptyRuns: found ? 0 : (src.emptyRuns || 0) + 1 });
        set.health = set.emptyRuns >= 3 ? "degraded" : "ok";
    } else {
        const fails = (src.consecutiveFailures || 0) + 1;
        Object.assign(set, { lastError: String(error).slice(0, 300), lastErrorCode: code, consecutiveFailures: fails, health: fails >= 3 ? "failing" : "degraded" });
    }
    return JobSource.updateOne({ _id: src._id }, { $set: set, $push: { history: { $each: [hist], $slice: -HISTORY } } });
}

async function runSource(owner, src, { candidate, settings, fetchImpl, now = Date.now() } = {}) {
    const started = Date.now();
    let list;
    try { list = await fetchSource(src, { fetchImpl }); }
    catch (e) {
        await noteHealth(src, { ok: false, ms: Date.now() - started, error: e.message, code: e.code || "" });
        return { source: String(src._id), type: src.type, board: src.board || src.url, ok: false, error: e.message, code: e.code || "" };
    }
    // The job titles on your resumes count as target roles too, and each job is scored with the resume that would be sent.
    const resumes = await require("./profile").resumeList(owner);
    const roles = resumes.filter((r) => r.enabled !== false).flatMap((r) => r.categories || []);
    const base = settings.preferences && settings.preferences.toObject ? settings.preferences.toObject() : settings.preferences || {};
    const prefs = roles.length && (base.targetRoles || []).length ? { ...base, targetRoles: [...base.targetRoles, ...roles] } : base;
    const candidateFor = await candidateFinder(owner, settings.resumeCategories);
    const maxAge = (settings.discovery && settings.discovery.maxAgeDays) || 30;
    let kept = 0, added = 0, updated = 0;
    const seenIds = [];
    const skipped = {};
    for (const p of list) {
        seenIds.push(p.sourceJobId);
        const why = prefilter(p, prefs, maxAge, now);
        if (why) { skipped[why] = (skipped[why] || 0) + 1; continue; }
        kept++;
        const fp = fingerprint(p);
        const scored = scorePosting(p, candidateFor(p), settings);
        const doc = {
            board: p.board, sourceRef: src._id, ats: p.ats || atsOfUrl(p.applyUrl || p.url), company: p.company, title: p.title, location: p.location,
            country: countryOf(p.location), workplace: ["remote", "hybrid", "onsite"].includes(p.workplace) ? p.workplace : "unknown",
            employmentType: p.employmentType || "", experienceLevel: p.experienceLevel || "", description: String(p.description || "").slice(0, 60000),
            salary: p.salary || null, postedAt: p.postedAt || null, postedAtKind: p.postedAtKind || "", url: p.url || "", applyUrl: p.applyUrl || p.url || "",
            lastSeenAt: new Date(now), closedAt: null, fingerprint: fp, requirements: scored.requirements, match: scored.match, matchScore: scored.match.score
        };
        const res = await JobPosting.findOneAndUpdate(
            { owner, source: p.source, sourceJobId: p.sourceJobId },
            { $set: doc, $setOnInsert: { owner, source: p.source, sourceJobId: p.sourceJobId, discoveredAt: new Date(now) } },
            { upsert: true, returnDocument: "after", includeResultMetadata: true }
        );
        const saved = res.value;
        if (res.lastErrorObject && res.lastErrorObject.upserted) {
            added++;
            // Cross-source duplicate: the first posting with this fingerprint is the one kept; this one points at it.
            const first = await JobPosting.findOne({ owner, fingerprint: fp, _id: { $ne: saved._id }, dupOf: null }).sort({ discoveredAt: 1 }).select("_id").lean();
            if (first) await JobPosting.updateOne({ _id: saved._id }, { $set: { dupOf: first._id } });
        } else updated++;
    }
    // Postings of this source that left its feed are closed (kept for the tracker, no longer offered).
    const closed = await JobPosting.updateMany({ owner, sourceRef: src._id, closedAt: null, sourceJobId: { $nin: seenIds } }, { $set: { closedAt: new Date(now) } });
    const ms = Date.now() - started;
    await noteHealth(src, { ok: true, found: list.length, added, ms });
    return { source: String(src._id), type: src.type, board: src.board || src.url, ok: true, found: list.length, kept, added, updated, closed: closed.modifiedCount || 0, skipped, ms };
}

const WORKDAY_GAP_MS = 10 * 60 * 1000;
// Boards are never read all together: a scheduled pass takes a few (longest unread first) with a pause between them.
const PASS_LIMIT = 5, SOURCE_GAP_MS = 3000, WORKDAY_FORCE_GAP_MS = 30 * 1000;
async function runDueUnlocked(owner, { force = false, fetchImpl, now = Date.now(), only = null, staleMin = null } = {}) {
    const settings = await settingsOf(owner);
    const candidate = await candidateOf(owner);
    const q = { owner, enabled: true };
    if (only) q._id = only;
    const sources = await JobSource.find(q).sort({ _id: 1 }).lean();      // oldest source first: the canonical copy of a duplicate is stable
    const out = [];
    // Workday answers 429 to many boards read back to back (11 of 12 were failing, 16 Dec 2026): one Workday board per
    // WORKDAY_GAP_MS, the one read longest ago first; a board that was refused waits its full 6 hours.
    const last = (x) => (x.lastRunAt ? new Date(x.lastRunAt).getTime() : 0);
    const due = (x) => force || !x.lastRunAt || now - last(x) >= (x.lastErrorCode === "rate_limited" ? 360 : Math.max(30, staleMin || x.everyMin || 360)) * 60000;
    const workdays = sources.filter((x) => x.type === "workday");
    const resting = !force && !only && workdays.some((x) => now - last(x) < WORKDAY_GAP_MS);
    const nextWorkday = resting ? null : workdays.filter(due).sort((a, b) => last(a) - last(b))[0];
    const batch = new Set(sources.filter((x) => x.type !== "workday" && due(x)).sort((a, b) => last(a) - last(b))
        .slice(0, nextWorkday ? PASS_LIMIT - 1 : PASS_LIMIT).map((x) => String(x._id)));
    if (nextWorkday) batch.add(String(nextWorkday._id));
    for (const src of sources) {
        if (!force && !only && !batch.has(String(src._id))) continue;
        const requestedEvery = staleMin || src.everyMin || settings.discovery.everyMin || 360;
        const everyMinutes = src.type === "remotive"
            ? Math.max(360, Number(src.everyMin) || 360, Number(staleMin) || 0)
            : Math.max(requestedEvery, 30);
        const every = everyMinutes * 60000;
        if (!force && src.lastRunAt && now - new Date(src.lastRunAt).getTime() < every) continue;
        // A forced run reads every board, but still one after another with a pause (longer between Workday boards).
        if (out.length && !fetchImpl) await new Promise((done) => setTimeout(done, src.type === "workday" ? WORKDAY_FORCE_GAP_MS : SOURCE_GAP_MS));
        out.push(await runSource(owner, src, { candidate, settings, fetchImpl, now }));
    }
    await JobAutopilotSettings.updateOne({ owner }, { $set: { "discovery.lastRunAt": new Date(now) } });
    return out;
}

/**
 * A low-queue pre-apply refresh can arrive while the regular scheduler is already scanning.
 * Serialize runs per account so the urgent pass runs after the active pass and source freshness is re-checked.
 */
async function runDue(owner, options = {}) {
    const key = String(owner);
    const previous = runDueLocks.get(key) || Promise.resolve();
    let release;
    const lock = new Promise((resolve) => { release = resolve; });
    runDueLocks.set(key, lock);
    try {
        await previous;
        return await runDueUnlocked(owner, options);
    } finally {
        release();
        if (runDueLocks.get(key) === lock) runDueLocks.delete(key);
    }
}

/** Recomputes the scores made with an older profile (after a resume upload or a profile change). */
async function rescore(owner, { limit = 2000 } = {}) {
    const settings = await settingsOf(owner);
    const candidate = await candidateOf(owner);
    const candidateFor = await candidateFinder(owner, settings.resumeCategories);
    const rows = await JobPosting.find({ owner, closedAt: null }).limit(limit).lean();
    let n = 0;
    for (const p of rows) {
        const who = candidateFor(p);
        if (p.match && p.match.profileHash === who.hash) continue;
        n++;
        const scored = scorePosting(p, who, settings);
        await JobPosting.updateOne({ _id: p._id }, { $set: { requirements: scored.requirements, match: scored.match, matchScore: scored.match.score } });
    }
    return { rescored: n, profileHash: candidate.hash };
}

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Manual search over everything discovered. Filters: q (title/company words), company, location, workplace (remote|hybrid|onsite),
 * employmentType, experience (max years required), salaryMin, postedWithinDays, entryLevel (interns/freshers), minScore, status,
 * includeClosed, includeDuplicates, sort (score|recent).
 */
async function search(owner, f = {}, { page = 1, pageSize = 25 } = {}) {
    const q = { owner };
    if (!f.includeDuplicates) q.dupOf = null;
    if (!f.includeClosed) q.closedAt = null;
    if (f.q) q.$and = String(f.q).split(/\s+/).filter(Boolean).slice(0, 6).map((w) => ({ $or: [{ title: new RegExp(esc(w), "i") }, { company: new RegExp(esc(w), "i") }] }));
    if (f.company) q.company = new RegExp(esc(f.company), "i");
    if (f.location) q.location = new RegExp(esc(f.location), "i");
    if (f.workplace) q.workplace = { $in: String(f.workplace).split(",") };
    if (f.employmentType) q.employmentType = new RegExp(esc(f.employmentType), "i");
    if (f.status) q.status = { $in: String(f.status).split(",") };
    if (f.minScore !== undefined && f.minScore !== "") q.matchScore = { $gte: Number(f.minScore) || 0 };
    if (f.postedWithinDays) q.postedAt = { $gte: new Date(Date.now() - Number(f.postedWithinDays) * 86400000) };
    if (f.experience !== undefined && f.experience !== "") q.$or = [{ "requirements.minYears": null }, { "requirements.minYears": { $lte: Number(f.experience) } }];
    if (f.entryLevel === "1" || f.entryLevel === true) q["requirements.entryLevel"] = true;
    if (f.internship === "1" || f.internship === true) q.title = /intern/i;
    if (f.salaryMin) q.$and = [...(q.$and || []), { $or: [{ "salary.max": { $gte: Number(f.salaryMin) } }, { "salary.min": { $gte: Number(f.salaryMin) } }] }];
    const sort = f.sort === "recent" ? { postedAt: -1, discoveredAt: -1 } : { matchScore: -1, postedAt: -1 };
    const size = Math.min(100, Math.max(1, Number(pageSize) || 25));
    const total = await JobPosting.countDocuments(q);
    const pages = Math.max(1, Math.ceil(total / size));
    const pg = Math.min(pages, Math.max(1, Number(page) || 1));
    const rows = await JobPosting.find(q).sort(sort).skip((pg - 1) * size).limit(size).select("-description").lean();
    return { postings: rows, total, page: pg, pages, pageSize: size };
}

/** A posting added by hand (a URL you found elsewhere): its ATS is detected; description optional. */
async function addManual(owner, { url, company = "", title = "", location = "", description = "" }) {
    const { canonicalUrl } = require("./text");
    const clean = canonicalUrl(url);
    if (!clean) throw Object.assign(new Error("A valid job URL is needed."), { status: 400 });
    const settings = await settingsOf(owner);
    const candidate = await candidateOf(owner);
    const p = { source: "manual", sourceJobId: require("./text").sha(clean).slice(0, 24), company: company || new URL(clean).hostname, title: title || "Untitled role", location, description, url: clean, applyUrl: clean, workplace: require("./text").workplaceOf(location, title, description) };
    const scored = scorePosting(p, candidate, settings);
    const doc = await JobPosting.findOneAndUpdate({ owner, source: "manual", sourceJobId: p.sourceJobId },
        { $set: { ats: atsOfUrl(clean), company: p.company, title: p.title, location, country: countryOf(location), workplace: p.workplace, description: String(description).slice(0, 60000), url: clean, applyUrl: clean, fingerprint: fingerprint(p), requirements: scored.requirements, match: scored.match, matchScore: scored.match.score, lastSeenAt: new Date() },
          $setOnInsert: { owner, source: "manual", sourceJobId: p.sourceJobId, discoveredAt: new Date() } }, { upsert: true, returnDocument: "after" });
    return doc;
}

// Where companies take applications themselves: their hiring systems, or their own domain. Job boards, aggregators and form
// farms that LinkedIn also links to are not applied on (LinkedIn and Naukri's own Apply go through their tablet flows).
const HIRING_SYSTEMS = /(^|\.)(greenhouse\.io|grnh\.se|recruit\.zoho\.(com|in|eu)|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workdayjobs\.com|smartrecruiters\.com|icims\.com|successfactors\.(com|eu)|oraclecloud\.com|taleo\.net|eightfold\.ai|darwinbox\.(in|com)|keka\.com|freshteam\.com|zohorecruit\.(com|in)|workable\.com|recruitee\.com|teamtailor\.com|bamboohr\.com|phenompeople\.com)$/;
const NOT_PORTALS = /(^|\.)(linkedin\.com|naukri\.com|lnkd\.in|indeed\.com|glassdoor\.[a-z.]+|instahyre\.com|hirist\.(com|tech)|foundit\.in|shine\.com|internshala\.com|wellfound\.com|cutshort\.io|google\.com|forms\.gle|bit\.ly)$/;
const NOT_A_JOB = /\/(poster|strategy|people-and-culture|our-culture|privacy|terms|cookies?|eeo[a-z-]*|accessibility|about(-us)?)(\/|-|\.|$)/i;

function isCareerPortal(host, company) {
    if (NOT_PORTALS.test(host)) return false;
    if (HIRING_SYSTEMS.test(host)) return true;
    // The company's own site: a part of the host name is the company's name ("careers.acme.com" for "Acme Labs").
    const words = String(company || "").toLowerCase().replace(/\b(pvt|private|ltd|limited|inc|llc|technologies|technology|solutions|labs|india|global|group|the)\b/g, " ").match(/[a-z0-9]+/g) || [];
    const name = words.join("");
    // Only the domain itself counts, not a sub-domain someone else can name ("acme.somesite.com").
    const domain = (host.replace(/\.(co|com|net|org)\.[a-z]{2}$/, ".tld").split(".").slice(-2, -1)[0] || "").replace(/[^a-z0-9]/g, "");
    return [domain].some((l) => l.length > 2 && (name === l || (words[0] && words[0].length > 2 && l.startsWith(words[0])) || (name.length > 3 && l.includes(name))));
}

/**
 * A LinkedIn job whose Apply button leads to the company's own site (LiJob status "external", applyUrl set) becomes a posting of this
 * pipeline (source "linkedin"). LinkedIn shows no description to the tablet, so the posting keeps LinkedIn's own match as sourceScore
 * (0-1) for autoQueue. -> the posting, or null for a URL that is not a company page.
 */
async function addFromLinkedIn(owner, j, { candidate, settings } = {}) {
    const { canonicalUrl, sha, workplaceOf } = require("./text");
    const clean = canonicalUrl(j.applyUrl);
    if (!clean) return null;
    const host = new URL(clean).hostname.toLowerCase();
    if (!isCareerPortal(host, j.company)) return null;
    // Naukri's "company website" link is often only the careers home page (legistify.com/careers, clerrotech.com/careers/): no job to apply to there.
    if (String(j.platform || "") === "naukri" && /^\/(careers?|jobs?|join-us|work-with-us|openings?|opportunities)\/?$/i.test(new URL(clean).pathname)) return null;
    // A link read off the company's page that is not a job there (an "Equal Opportunity" poster, a culture page).
    const { pathname, search } = new URL(clean);
    if (NOT_A_JOB.test(pathname) && !/job|position|opening|vacanc|requisition/i.test(pathname + search)) return null;
    settings = settings || await settingsOf(owner);
    candidate = candidate || await candidateOf(owner);
    const location = String(j.location || "").slice(0, 200);
    const p = { source: "linkedin", sourceJobId: sha(clean).slice(0, 24), company: String(j.company || host).slice(0, 200), title: String(j.title || "Untitled role").slice(0, 300), location, description: "", url: clean, applyUrl: clean, workplace: workplaceOf(location, j.title || "", "") };
    const scored = scorePosting(p, candidate, settings);
    return JobPosting.findOneAndUpdate({ owner, source: "linkedin", sourceJobId: p.sourceJobId },
        { $set: { ats: atsOfUrl(clean), company: p.company, title: p.title, location, country: countryOf(location) || "india", workplace: p.workplace, url: clean, applyUrl: clean, fingerprint: fingerprint(p), requirements: scored.requirements, match: scored.match, matchScore: scored.match.score, sourceScore: Number.isFinite(Number(j.score)) ? Number(j.score) : null, lastSeenAt: new Date() },
          $setOnInsert: { owner, source: "linkedin", sourceJobId: p.sourceJobId, discoveredAt: new Date() } }, { upsert: true, returnDocument: "after" });
}

module.exports = { citizensOnly, elsewhere, roleFits, fresherOpening, FRESHER_SOURCES, REPUTED_SOURCES, DEFAULT_SOURCES, MORE_SOURCES, REMOTE_SOURCES, settingsOf, prefilter, scorePosting, runSource, runDue, rescore, search, addManual, addFromLinkedIn, isCareerPortal };

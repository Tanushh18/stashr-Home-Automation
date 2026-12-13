/*
 * Job discovery sources: the public job-board APIs each ATS publishes for its customers' career pages. No scraping of logged-in
 * pages, no LinkedIn dependency, no anti-bot workarounds: these are the same JSON feeds the companies' own career sites read.
 *
 *   greenhouse       GET  https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true
 *   lever            GET  https://api.lever.co/v0/postings/{board}?mode=json
 *   ashby            GET  https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true
 *   smartrecruiters  GET  https://api.smartrecruiters.com/v1/companies/{board}/postings (+ one GET per posting for the description)
 *   workday          POST https://{host}/wday/cxs/{tenant}/{site}/jobs (+ one GET per posting for the description)
 *
 * Every adapter returns normalised postings:
 *   { source, sourceJobId, board, company, title, location, workplace, employmentType, description, salary, postedAt, url, applyUrl, ats }
 * and never fills a field the feed did not give (salary, posting date... stay null).
 */
const { htmlToText, squash, workplaceOf } = require("./text");

const UA = "StashrJobs/1.0 (personal job discovery; contact via stashr.tanush.qd.je)";
const TIMEOUT_MS = 20000;
const DETAIL_LIMIT = 40;            // descriptions fetched per run for the two feeds that need one request per posting
const DETAIL_GAP_MS = 250;          // polite gap between those requests
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, { method = "GET", body = null, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
    const r = await fetchImpl(url, {
        method,
        headers: { "User-Agent": UA, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs)
    });
    if (r.status === 404) throw Object.assign(new Error("Board not found (404)."), { code: "not_found", status: 404 });
    if (r.status === 429) throw Object.assign(new Error("Rate limited by the job board (429)."), { code: "rate_limited", status: 429 });
    if (!r.ok) throw Object.assign(new Error(`Job board answered ${r.status}.`), { code: "http_error", status: r.status });
    try { return await r.json(); }
    catch { throw Object.assign(new Error("Job board returned invalid JSON."), { code: "bad_json" }); }
}

const date = (v) => { if (v === null || v === undefined || v === "") return null; const d = new Date(typeof v === "number" && v < 1e12 ? v * 1000 : v); return Number.isNaN(d.getTime()) ? null : d; };
const unescapeHtml = (s) => String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/* ───────── Greenhouse ───────── */
async function greenhouse(src, { fetchImpl } = {}) {
    const j = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(src.board)}/jobs?content=true`, { fetchImpl });
    return (j.jobs || []).map((x) => {
        const description = htmlToText(unescapeHtml(x.content));
        const location = squash(x.location && x.location.name);
        return {
            source: "greenhouse", sourceJobId: String(x.id), board: src.board, company: src.company || squash(x.company_name) || src.board,
            title: squash(x.title), location, workplace: workplaceOf(location, x.title), employmentType: "", description,
            salary: null, postedAt: date(x.first_published) || date(x.updated_at), postedAtKind: x.first_published ? "published" : "updated",
            // Apply through Greenhouse's own embeddable form for this job: the same application a company careers page loads in a frame,
            // and it works when the company's page is fully custom (e.g. Stripe). The company page stays the link you read.
            url: x.absolute_url, applyUrl: `https://job-boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(src.board)}&token=${encodeURIComponent(String(x.id))}`, ats: "greenhouse"
        };
    });
}

/* ───────── Lever ───────── */
async function lever(src, { fetchImpl } = {}) {
    const list = await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(src.board)}?mode=json`, { fetchImpl });
    return (Array.isArray(list) ? list : []).map((x) => {
        const c = x.categories || {};
        const lists = (x.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join("\n\n");
        const description = [x.descriptionPlain || htmlToText(x.description), lists, x.additionalPlain || ""].filter(Boolean).join("\n\n").trim();
        const s = x.salaryRange;
        return {
            source: "lever", sourceJobId: String(x.id), board: src.board, company: src.company || src.board,
            title: squash(x.text), location: squash(c.location || (c.allLocations || []).join(", ")),
            workplace: x.workplaceType && x.workplaceType !== "unspecified" ? String(x.workplaceType).replace("on-site", "onsite") : workplaceOf(c.location, x.text),
            employmentType: squash(c.commitment), description,
            salary: s && (s.min || s.max) ? { min: s.min || null, max: s.max || null, currency: s.currency || "", period: s.interval || "", text: "" } : null,
            postedAt: date(x.createdAt), postedAtKind: "created",
            url: x.hostedUrl, applyUrl: x.applyUrl || (x.hostedUrl ? `${x.hostedUrl}/apply` : ""), ats: "lever"
        };
    });
}

/* ───────── Ashby ───────── */
async function ashby(src, { fetchImpl } = {}) {
    const j = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(src.board)}?includeCompensation=true`, { fetchImpl });
    return (j.jobs || []).filter((x) => x.isListed !== false).map((x) => {
        const comp = x.compensation || {};
        const location = squash([x.location, ...((x.secondaryLocations || []).map((l) => l.location))].filter(Boolean).join(", "));
        return {
            source: "ashby", sourceJobId: String(x.id), board: src.board, company: src.company || src.board,
            title: squash(x.title), location,
            workplace: x.workplaceType ? String(x.workplaceType).toLowerCase().replace("onsite", "onsite") : x.isRemote ? "remote" : workplaceOf(location),
            employmentType: squash(x.employmentType), description: x.descriptionPlain || htmlToText(x.descriptionHtml),
            salary: comp.compensationTierSummary ? { min: null, max: null, currency: "", period: "", text: squash(comp.compensationTierSummary) } : null,
            postedAt: date(x.publishedAt), postedAtKind: "published",
            url: x.jobUrl, applyUrl: x.applyUrl || (x.jobUrl ? `${x.jobUrl}/application` : ""), ats: "ashby"
        };
    });
}

/* ───────── SmartRecruiters ───────── */
async function smartrecruiters(src, { fetchImpl, query = "" } = {}) {
    const q = query || src.searchText || "";
    const j = await getJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(src.board)}/postings?limit=100${q ? `&q=${encodeURIComponent(q)}` : ""}`, { fetchImpl });
    const out = [];
    let details = 0;
    for (const x of j.content || []) {
        const loc = x.location || {};
        const location = squash([loc.city, loc.region, loc.country && String(loc.country).toUpperCase()].filter(Boolean).join(", "));
        let description = "";
        if (details < DETAIL_LIMIT && x.ref) {
            details++;
            try {
                const d = await getJson(x.ref, { fetchImpl });
                const sec = (d.jobAd && d.jobAd.sections) || {};
                description = ["jobDescription", "qualifications", "additionalInformation"].map((k) => sec[k] && `${sec[k].title || ""}\n${htmlToText(sec[k].text)}`).filter(Boolean).join("\n\n");
            } catch { /* the posting stays, without its description */ }
            await sleep(DETAIL_GAP_MS);
        }
        out.push({
            source: "smartrecruiters", sourceJobId: String(x.id), board: src.board, company: src.company || squash(x.company && x.company.name) || src.board,
            title: squash(x.name), location, workplace: loc.remote ? "remote" : loc.hybrid ? "hybrid" : workplaceOf(location),
            employmentType: squash(x.typeOfEmployment && x.typeOfEmployment.label), experienceLevel: squash(x.experienceLevel && x.experienceLevel.label), description,
            salary: null, postedAt: date(x.releasedDate), postedAtKind: "released",
            url: `https://jobs.smartrecruiters.com/${encodeURIComponent(src.board)}/${encodeURIComponent(x.id)}`,
            applyUrl: `https://jobs.smartrecruiters.com/${encodeURIComponent(src.board)}/${encodeURIComponent(x.id)}`, ats: "smartrecruiters"
        });
    }
    return out;
}

/* ───────── Workday (the CXS JSON the career site itself calls) ───────── */
/** "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite" -> { host, tenant, site, base } */
function workdaySite(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    if (!/\.myworkdayjobs\.com$|\.myworkdaysite\.com$/i.test(u.hostname)) return null;
    const parts = u.pathname.split("/").filter(Boolean).filter((p) => !/^[a-z]{2}-[A-Z]{2}$/.test(p));
    const tenant = u.hostname.split(".")[0];
    const site = parts[0] === "recruiting" ? parts[2] : parts[0];
    if (!site) return null;
    return { host: u.hostname, tenant, site, base: `https://${u.hostname}/${site}` };
}
const WD_DAYS = (s) => { const m = /posted (today|yesterday|(\d+)\+? days? ago)/i.exec(String(s || "")); if (!m) return null; return /today/i.test(m[1]) ? 0 : /yesterday/i.test(m[1]) ? 1 : Number(m[2]); };

async function workday(src, { fetchImpl, query = "", now = Date.now() } = {}) {
    const site = workdaySite(src.url || src.board);
    if (!site) throw Object.assign(new Error("Not a Workday careers URL (expected https://<tenant>.wdN.myworkdayjobs.com/<site>)."), { code: "bad_config" });
    const api = `https://${site.host}/wday/cxs/${site.tenant}/${site.site}`;
    const searchText = query || src.searchText || "";
    const out = [];
    let details = 0;
    for (let offset = 0; offset < 100; offset += 20) {
        const page = await getJson(`${api}/jobs`, { method: "POST", body: { appliedFacets: {}, limit: 20, offset, searchText }, fetchImpl });
        const list = page.jobPostings || [];
        for (const x of list) {
            if (!x.externalPath) continue;
            let info = {};
            if (details < DETAIL_LIMIT) {
                details++;
                try { info = (await getJson(`${api}${x.externalPath}`, { fetchImpl })).jobPostingInfo || {}; } catch { /* listed without a description */ }
                await sleep(DETAIL_GAP_MS);
            }
            const days = WD_DAYS(x.postedOn);
            const url = info.externalUrl || `${site.base}${x.externalPath}`;
            out.push({
                source: "workday", sourceJobId: String(info.jobReqId || x.bulletFields?.[0] || x.externalPath), board: `${site.tenant}/${site.site}`,
                company: src.company || site.tenant, title: squash(info.title || x.title), location: squash(info.location || x.locationsText),
                workplace: workplaceOf(info.location || x.locationsText, info.remoteType || ""), employmentType: squash(info.timeType),
                description: htmlToText(info.jobDescription), salary: null,
                postedAt: date(info.startDate) || (days !== null ? new Date(now - days * 86400000) : null), postedAtKind: info.startDate ? "start" : days !== null ? "relative" : "",
                url, applyUrl: `${url.replace(/\/$/, "")}/apply`, ats: "workday"
            });
        }
        if (list.length < 20 || offset + 20 >= (page.total || 0)) break;
    }
    return out;
}

/* ───────── Amazon (amazon.jobs, the search the career site itself calls) ───────── */
async function amazon(src, { fetchImpl, query = "" } = {}) {
    const q = query || src.searchText || "";
    const j = await getJson(`https://www.amazon.jobs/en/search.json?base_query=${encodeURIComponent(q)}&normalized_country_code%5B%5D=IND&result_limit=100&sort=recent`, { fetchImpl });
    return (j.jobs || []).map((x) => {
        const location = squash(x.normalized_location || x.location);
        const url = `https://www.amazon.jobs${x.job_path}`;
        return {
            source: "amazon", sourceJobId: String(x.id_icims || x.id), board: src.board, company: "Amazon",
            title: squash(x.title), location: location.replace(/\bIND\b/, "India"), workplace: workplaceOf(location, x.title), employmentType: "",
            description: htmlToText([x.description, x.basic_qualifications, x.preferred_qualifications].filter(Boolean).join("<br/><br/>")),
            salary: null, postedAt: date(x.posted_date), postedAtKind: "published", url, applyUrl: url, ats: "amazon"
        };
    });
}

const ADAPTERS = { greenhouse, lever, ashby, smartrecruiters, workday, amazon };

/** The ATS that serves an apply URL (also used by the laptop worker to pick its adapter). */
function atsOfUrl(url) {
    const s = String(url || "").toLowerCase();
    if (/greenhouse\.io|gh_jid=/.test(s)) return "greenhouse";
    if (/jobs\.lever\.co|lever\.co\//.test(s)) return "lever";
    if (/ashbyhq\.com/.test(s)) return "ashby";
    if (/myworkdayjobs\.com|myworkdaysite\.com|workday\.com/.test(s)) return "workday";
    if (/smartrecruiters\.com/.test(s)) return "smartrecruiters";
    if (/icims\.com/.test(s)) return "icims";
    if (/taleo\.net/.test(s)) return "taleo";
    if (/oraclecloud\.com|\/hcmui\/candidateexperience/.test(s)) return "oracle";
    if (/successfactors|jobs\.sap\.com|career\d*\.sapsf/.test(s)) return "successfactors";
    if (/bamboohr\.com/.test(s)) return "bamboohr";
    if (/jobvite\.com/.test(s)) return "jobvite";
    if (/amazon\.jobs/.test(s)) return "amazon";
    if (/naukri\.com/.test(s)) return "naukri";
    if (/linkedin\.com/.test(s)) return "linkedin";
    return "custom";
}

async function fetchSource(src, opts = {}) {
    const fn = ADAPTERS[src.type];
    if (!fn) throw Object.assign(new Error(`Unknown source type "${src.type}".`), { code: "bad_config" });
    return fn(src, opts);
}

module.exports = { fetchSource, ADAPTERS, workdaySite, atsOfUrl, getJson, UA };

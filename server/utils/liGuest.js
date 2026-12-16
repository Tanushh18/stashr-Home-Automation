/*
 * LinkedIn's public job search (the list it shows without signing in): each card carries the job's link, title and company together.
 * The server reads it to fill the line; the tablet only opens the link and applies. No account or cookie is sent.
 * One request per call, never closer than MIN_GAP_MS; an answer of "too many requests" pauses all requests (longer each time).
 */
const BASE = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search";
const MIN_GAP_MS = 3 * 60 * 1000;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
const decode = (v) => String(v || "").replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ").trim();

/** The cards of one result page. Pure. */
function parse(html) {
    const parts = String(html || "").split(/data-entity-urn="urn:li:jobPosting:(\d{6,15})"/);
    const jobs = [];
    for (let i = 1; i < parts.length; i += 2) {
        const c = parts[i + 1] || "";
        const pick = (re) => decode((re.exec(c) || [])[1]);
        const title = pick(/base-search-card__title[^>]*>([\s\S]*?)<\/h3>/);
        const company = pick(/base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/);
        if (!title || !company) continue;
        jobs.push({
            url: `https://www.linkedin.com/jobs/view/${parts[i]}/`, title, company,
            location: pick(/job-search-card__location[^>]*>([\s\S]*?)<\/span>/),
            posted: pick(/<time[^>]*>([\s\S]*?)<\/time>/)
        });
    }
    return jobs;
}

function searchUrl({ keywords, location, window, easy }) {
    const q = new URLSearchParams({ keywords, location: location || "India", f_TPR: window === "week" ? "r604800" : "r86400", f_E: "1,2,3", start: "0" });
    if (easy) q.set("f_AL", "true");
    return `${BASE}?${q}`;
}

/** Minutes to stop asking after a refusal: 30, 60, 120, 240, then 360. Pure. */
const nextBackoff = (previous) => Math.min(360, previous ? previous * 2 : 30);

let lastRequestAt = 0;
/** -> { jobs } | { blocked: status } | { wait: true } (asked too soon). Other errors are thrown. */
async function search(query, { fetchImpl = fetch, now = Date.now() } = {}) {
    if (now - lastRequestAt < MIN_GAP_MS) return { wait: true };
    lastRequestAt = now;
    const res = await fetchImpl(searchUrl(query), { headers: { "User-Agent": "Mozilla/5.0 (compatible; Stashr)" }, signal: AbortSignal.timeout(20_000) });
    if ([403, 429, 999].includes(res.status)) return { blocked: res.status };
    if (!res.ok) throw new Error(`LinkedIn job search answered ${res.status}`);
    return { jobs: parse(await res.text()) };
}

module.exports = { parse, searchUrl, nextBackoff, search, MIN_GAP_MS, _reset: () => { lastRequestAt = 0; } };

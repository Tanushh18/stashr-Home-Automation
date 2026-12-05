/*
 * Live web search for Stashr Chat: today's facts (new seasons, releases, news, scores, prices) the models cannot know.
 *
 * Free and keyless by default, all asked at once and merged:
 *   - Google News (RSS search, India edition): fresh news with dates
 *   - Wikipedia (search API): what a show, film, person or thing is, kept up to date by its editors
 *   - DuckDuckGo (HTML results): the general web
 * Optional, used first when their key is set: TAVILY_API_KEY (Tavily), BRAVE_SEARCH_KEY (Brave Search), and the old Google
 * Programmable Search (GOOGLE_CSE_KEY + GOOGLE_CSE_CX) while Google still serves it.
 * Every source has its own short timeout; a failing one is skipped. Results are cached for 10 minutes per query.
 * Only the search query leaves the server (the chat route never searches for a message that has a secret or personal data).
 */
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const BOT_UA = "StashrChat/1.0 (self-hosted chat assistant; live answers)";   // Wikipedia wants an honest name, not a browser's
const TIMEOUT = 6000;
const SEARCH_DEADLINE_MS = 2500;   // the chat answers with what came in by then

/* ---------- does this question need today's information? ---------- */
const FRESH = new RegExp([
    // English
    "\\b(?:latest|newest|recent(?:ly)?|current(?:ly)?|today|tonight|yesterday|tomorrow|right now|this (?:week|month|year)|upcoming|next)\\b",
    "\\b(?:news|headlines?|update[sd]?|releas(?:e|ed|es|ing)|launch(?:ed|es)?|announc(?:e|ed|ement)|trailer|premiere|season|episode|box office)\\b",
    "\\b(?:score|match|won|winner|wins|result|results|election|polls?|price|prices|rate|stock|share price|weather|temperature|ipl|world cup)\\b",
    "\\b(?:who is the (?:ceo|president|prime minister|pm|cm|chief minister|captain)|is .{2,40} (?:dead|alive|married))\\b",
    "\\b20(?:2[4-9]|3\\d)\\b",
    // Hinglish
    "\\b(?:kab (?:aa|aay|aaye|aayega|aaega|aaegi|aayegi|aaenge|release|hoga|hogi|hai|tha|thi)|aaj|abhi|kal|naya|nayi|naye|agla|agli|agle|taaza|taza|khabar|kitne ka|kitne ki|kitne mein|bhav|daam|kaun jeeta|jeeta|haara)\\b",
    "\\b(?:search|google|internet|web) (?:karo|kar|kr|kro|pe|par|se)\\b", "\\b(?:search|look (?:it )?up|google it|check online|on the web)\\b",
    // Hindi
    "ताज़ा|ताजा|आज|अभी|नया|नई|नए|अगला|अगली|खबर|ख़बर|समाचार|रिलीज़|रिलीज|कब आएगा|कब आएगी|कीमत|भाव|स्कोर|चुनाव"
].join("|"), "i");

const needsFresh = (question) => FRESH.test(String(question || "").slice(0, 800));

/* A plain search query from a chat message, when no model is there to write one: Hinglish filler out, a few words in English. */
const HINGLISH = { agla: "next", agli: "next", agle: "next", naya: "new", nayi: "new", naye: "new", aaj: "today", abhi: "now", khabar: "news", taaza: "latest", taza: "latest", jeeta: "won", kab: "when", kaun: "who", kitne: "price", daam: "price", bhav: "price" };
const FILLER = new Set("kya kyaa hai hain ho hoga hogi tha thi the ka ki ke ko se me mein mai aur bhi to toh na yaar bhai bro please plz pls batao bata bataiye btao btado batado karo kro kar kr dekh dekho search google web internet pe par aaega aayega aaegi aayegi aaenge release ho gaya gayi kitna wala wali ye yeh woh wo vo is us".split(" "));
function plainQuery(text) {
    const words = String(text || "").toLowerCase().replace(/https?:\/\/\S+/g, " ").split(/[^\p{L}\p{N}.+#-]+/u).filter(Boolean);
    const out = [];
    for (const w of words) { if (HINGLISH[w]) out.push(HINGLISH[w]); else if (!FILLER.has(w)) out.push(w); }
    return [...new Set(out)].join(" ").slice(0, 160) || String(text || "").slice(0, 160);
}

/* ---------- small helpers ---------- */
const decode = (s) => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<\/?(?:b|i|em|strong|span|mark|wbr)\b[^>]*>/gi, "").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#0?39;|&#x27;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/\s+/g, " ").trim();
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return ""; } };
const isoDay = (d) => { const t = Date.parse(d); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : ""; };
const item = (source, { title, url, snippet, date }) => ({ source, title: decode(title).slice(0, 180), url: String(url || ""), host: hostOf(url), snippet: decode(snippet).slice(0, 320), date: date ? isoDay(date) : "" });

async function get(fetchImpl, url, opts = {}) {
    const { bot, ...rest } = opts;
    const r = await fetchImpl(url, { ...rest, headers: { "User-Agent": opts.bot ? BOT_UA : UA, "Accept-Language": "en-IN,en;q=0.9,hi;q=0.8", ...(rest.headers || {}) }, signal: AbortSignal.timeout(TIMEOUT) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r;
}

/* ---------- the sources ---------- */
async function googleNews(q, fetchImpl) {
    const xml = await (await get(fetchImpl, `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`)).text();
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 6).map(([, it]) => {
        const tag = (n) => (it.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`)) || [])[1] || "";
        const source = decode(tag("source"));
        const title = decode(tag("title")).replace(new RegExp(`\\s+-\\s+${source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), "");
        return { ...item("news", { title, url: decode(tag("link")), snippet: title, date: decode(tag("pubDate")) }), host: source.slice(0, 60) || "Google News" };
    }).filter((x) => x.title && /^https:\/\//.test(x.url));
}

async function wikipedia(q, fetchImpl) {
    const j = await (await get(fetchImpl, `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=3&format=json&utf8=1`, { bot: true })).json();
    const hits = (j.query && j.query.search) || [];
    const out = hits.map((h) => item("wikipedia", { title: h.title, url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(h.title.replace(/ /g, "_")), snippet: h.snippet, date: h.timestamp }));
    if (hits[0]) {   // the top article's opening, which usually says the latest season, release or office
        const e = await (await get(fetchImpl, `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exchars=900&titles=${encodeURIComponent(hits[0].title)}&format=json&utf8=1`, { bot: true })).json().catch(() => ({}));
        const page = Object.values((e.query && e.query.pages) || {})[0];
        if (page && page.extract) out[0].snippet = decode(page.extract).slice(0, 900);
    }
    return out;
}

async function duckDuckGo(q, fetchImpl) {
    const html = await (await get(fetchImpl, "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q) + "&kl=in-en")).text();
    const out = [];
    for (const [block] of html.matchAll(/<div class="result results_links[\s\S]*?<div class="clear"><\/div>/g)) {
        const a = block.match(/class="result__a" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
        if (!a || /result--ad|y\.js\?ad_/.test(block)) continue;
        let url = decode(a[1]);
        const real = url.match(/[?&]uddg=([^&]+)/);
        if (real) url = decodeURIComponent(real[1]);
        if (url.startsWith("//")) url = "https:" + url;
        const snip = (block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/) || [])[1] || "";
        out.push(item("web", { title: a[2], url, snippet: snip }));
        if (out.length >= 6) break;
    }
    return out.filter((x) => /^https:\/\//.test(x.url));
}

async function tavily(q, fetchImpl) {
    const j = await (await get(fetchImpl, "https://api.tavily.com/search", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.TAVILY_API_KEY },
        body: JSON.stringify({ query: q, max_results: 6, search_depth: "basic", topic: "general" }) })).json();
    return (j.results || []).map((r) => item("web", { title: r.title, url: r.url, snippet: r.content, date: r.published_date }));
}

async function brave(q, fetchImpl) {
    const j = await (await get(fetchImpl, `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=6&country=IN`, { headers: { Accept: "application/json", "X-Subscription-Token": process.env.BRAVE_SEARCH_KEY } })).json();
    return ((j.web && j.web.results) || []).map((r) => item("web", { title: r.title, url: r.url, snippet: r.description, date: r.page_age }));
}

async function googleCse(q, fetchImpl) {
    return (await require("./aiAssistant").web(q, { fetchImpl, count: 6 })).map((r) => item("web", { title: r.title, url: r.link, snippet: r.snippet }));
}

/** The sources asked for a query, in the order their results are trusted: keyed ones first, then the free ones. */
function sources() {
    const list = [];
    if (process.env.TAVILY_API_KEY) list.push(["tavily", tavily]);
    if (process.env.BRAVE_SEARCH_KEY) list.push(["brave", brave]);
    if (require("./aiAssistant").webReady()) list.push(["google", googleCse]);
    list.push(["duckduckgo", duckDuckGo], ["googlenews", googleNews], ["wikipedia", wikipedia]);
    return list;
}

/* ---------- search ---------- */
const cache = new Map();   // query -> { at, hits }

/** Today's results for a query: [{ source, title, url, host, snippet, date }], at most `max`. Never throws: [] when nothing answered. */
async function search(query, { fetchImpl = fetch, max = 10, now = Date.now(), deadlineMs = SEARCH_DEADLINE_MS } = {}) {
    const q = String(query || "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!q) return [];
    const hit = cache.get(q.toLowerCase());
    if (hit && now - hit.at < 10 * 60000) return hit.hits;
    // all sources at once; whatever has answered by the deadline is used (an answer in 3-4 seconds matters more than a slow source)
    const lists = sources().map(() => []);
    await Promise.race([
        Promise.all(sources().map(([, fn], i) => fn(q, fetchImpl).then((l) => { lists[i] = l; }, () => {}))),
        new Promise((resolve) => setTimeout(resolve, deadlineMs).unref())
    ]);
    // take turns between the sources so each is heard, and drop repeats (the same page, or the same headline)
    const seen = new Set(), hits = [];
    for (let i = 0; hits.length < max && lists.some((l) => l[i]); i++) {
        for (const l of lists) {
            const x = l[i];
            if (!x || hits.length >= max) continue;
            const k1 = x.url.replace(/[?#].*$/, ""), k2 = x.title.toLowerCase().slice(0, 60);
            if (seen.has(k1) || seen.has(k2)) continue;
            seen.add(k1); seen.add(k2); hits.push(x);
        }
    }
    if (hits.length) {
        cache.set(q.toLowerCase(), { at: now, hits });
        if (cache.size > 200) cache.delete(cache.keys().next().value);
    }
    return hits;
}

/** The results as notes for a model. */
const notes = (hits, today) => hits.length
    ? `Web search results (fetched ${today}):\n` + hits.map((h, i) => `[${i + 1}] ${h.title} (${h.host}${h.date ? ", " + h.date : ""}): ${h.snippet}`).join("\n")
    : "";

/** A short "Sources" list for the end of an answer (Markdown links). */
const sourceList = (hits, n = 4) => hits.length
    ? "\n\n**Sources:** " + hits.slice(0, n).map((h) => `[${(h.host || h.source).replace(/[[\]]/g, "")}](${h.url.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/ /g, "%20")})`).join(" · ")
    : "";

module.exports = { needsFresh, plainQuery, search, notes, sourceList, googleNews, wikipedia, duckDuckGo, sources, _cache: cache };

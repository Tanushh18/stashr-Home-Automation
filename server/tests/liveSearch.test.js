const { describe, test, beforeEach } = require("node:test");
const expect = require("./expect");
delete process.env.TAVILY_API_KEY; delete process.env.BRAVE_SEARCH_KEY; delete process.env.GOOGLE_CSE_KEY; delete process.env.GOOGLE_CSE_CX;
const live = require("../utils/liveSearch");

const NEWS = `<?xml version="1.0"?><rss><channel><title>x</title>
<item><title>Panchayat Season 5 review: Phulera is back - GQ India</title><link>https://news.google.com/rss/articles/abc?oc=5</link><pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate><source url="https://gqindia.com">GQ India</source></item>
<item><title>Same story &amp; more - NDTV</title><link>https://news.google.com/rss/articles/def?oc=5</link><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate><source url="https://ndtv.com">NDTV</source></item>
</channel></rss>`;
const DDG = `<div class="result results_links results_links_deep web-result "><h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.com%2Fpanchayat-5&amp;rut=1">Panchayat <b>Season 5</b> release date</a></h2><a class="result__snippet" href="x">Season 5 arrives on <b>2 December</b>.</a><div class="clear"></div>
<div class="result results_links results_links_deep result--ad "><a class="result__a" href="https://ads.example/y.js?ad_x">Buy now</a><a class="result__snippet" href="x">ad</a><div class="clear"></div>`;
const WIKI_SEARCH = { query: { search: [{ title: "Panchayat (TV series)", snippet: "an <span>Indian</span> series", timestamp: "2026-12-04T20:48:36Z" }] } };
const WIKI_EXTRACT = { query: { pages: { 1: { extract: "Panchayat is an Indian series. As of December 2026, five seasons have aired." } } } };

function fakeFetch(seen, { failing = [] } = {}) {
    return async (url, opts = {}) => {
        seen.push({ url, ua: opts.headers["User-Agent"] });
        for (const f of failing) if (url.includes(f)) return new Response("busy", { status: 429 });
        if (url.includes("news.google.com")) return new Response(NEWS);
        if (url.includes("duckduckgo")) return new Response(DDG);
        if (url.includes("prop=extracts")) return Response.json(WIKI_EXTRACT);
        if (url.includes("wikipedia")) return Response.json(WIKI_SEARCH);
        return new Response("no", { status: 404 });
    };
}

describe("live web search for Stashr Chat", () => {
    beforeEach(() => live._cache.clear());

    test("which questions are about today", () => {
        for (const q of ["panchayat ka agla season kab aaega", "latest iPhone price", "aaj ka score kya hai", "who won the election", "पंचायत का नया सीजन कब आएगा", "google karo: mirzapur 4", "petrol ka bhav"])
            expect(live.needsFresh(q)).toBe(true);
        for (const q of ["write a haiku about rain", "what is recursion", "mujhe ek email likh do", "explain photosynthesis"])
            expect(live.needsFresh(q)).toBe(false);
    });

    test("a Hinglish question becomes a plain query", () => {
        expect(live.plainQuery("panchayat ka agla season kab aaega")).toBe("panchayat next season when");
    });

    test("the three free sources are read and merged, taking turns, with dates and publisher names", async () => {
        const seen = [];
        const hits = await live.search("panchayat next season", { fetchImpl: fakeFetch(seen) });
        expect(hits.map((h) => h.source)).toEqual(["web", "news", "wikipedia", "news"]);   // the ad is dropped
        expect(hits[0]).toMatchObject({ url: "https://www.example.com/panchayat-5", host: "example.com", title: "Panchayat Season 5 release date", snippet: "Season 5 arrives on 2 December." });
        expect(hits[1]).toMatchObject({ title: "Panchayat Season 5 review: Phulera is back", host: "GQ India", date: "2026-12-02" });
        expect(hits[2].snippet).toContain("five seasons have aired");                        // the article's opening, not the search snippet
        expect(hits[3].title).toBe("Same story & more");
        // Wikipedia is asked with an honest name; the others with a browser's
        expect(seen.find((s) => s.url.includes("wikipedia")).ua).toContain("StashrChat");
        expect(seen.find((s) => s.url.includes("duckduckgo")).ua).toContain("Mozilla");
    });

    test("a source that fails is skipped, and results are cached for ten minutes", async () => {
        const seen = [];
        const hits = await live.search("q one", { fetchImpl: fakeFetch(seen, { failing: ["duckduckgo", "wikipedia"] }) });
        expect(hits.map((h) => h.source)).toEqual(["news", "news"]);
        const n = seen.length;
        await live.search("q one", { fetchImpl: fakeFetch(seen) });
        expect(seen.length).toBe(n);                                                           // from the cache
        expect(await live.search("q two", { fetchImpl: async () => { throw new Error("offline"); } })).toEqual([]);
    });

    test("notes for the model and a sources line for the answer", () => {
        const hits = [{ source: "news", title: "T", url: "https://x.example/a", host: "GQ India", snippet: "S", date: "2026-12-02" }];
        expect(live.notes(hits, "5 December 2026")).toBe("Web search results (fetched 5 December 2026):\n[1] T (GQ India, 2026-12-02): S");
        expect(live.sourceList(hits)).toBe("\n\n**Sources:** [GQ India](https://x.example/a)");
        expect(live.notes([], "x")).toBe("");
    });
});

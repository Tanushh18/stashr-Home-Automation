/**
 * Fresh facts from the web for Jarvis (docs/JARVIS_PLAN.md phase 1, the OpenJarvis web_search tool): Google Programmable Search when
 * GOOGLE_CSE_KEY/CX are set, otherwise DuckDuckGo's plain HTML page (no key). Only the search words leave the server.
 */
const ai = require("./aiAssistant");

const decode = (s) => String(s || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/** DuckDuckGo's HTML results -> [{ title, link, snippet }]. Pure. */
function parseDuck(html, count = 5) {
    const out = [];
    const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<\/div>\s*<\/div>)/g;
    let m;
    while ((m = re.exec(html)) && out.length < count) {
        let link = m[1];
        const u = /[?&]uddg=([^&]+)/.exec(link);
        if (u) link = decodeURIComponent(u[1]);
        if (link.startsWith("//")) link = "https:" + link;
        if (!/^https?:\/\//.test(link) || /duckduckgo\.com\/y\.js/.test(link)) continue;     // ads
        out.push({ title: decode(m[2]).slice(0, 160), link, snippet: decode(m[3]).slice(0, 300) });
    }
    return out;
}

async function search(query, { count = 5, fetchImpl = fetch } = {}) {
    const q = String(query || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200);
    if (!q) return [];
    if (ai.webReady()) {
        const g = await ai.web(q, { fetchImpl, count }).catch(() => []);
        if (g.length) return g.map((x) => ({ title: x.title, link: x.link, snippet: x.snippet }));
    }
    const r = await fetchImpl("https://html.duckduckgo.com/html/", {
        method: "POST", signal: AbortSignal.timeout(12000),
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Mozilla/5.0 (StashrJarvis)" },
        body: new URLSearchParams({ q, kl: "in-en" }).toString()
    });
    if (!r.ok) return [];
    return parseDuck(await r.text(), count);
}

/** Results as one short block the model can read. Pure. */
const asText = (results) => (results.length ? results.map((x, i) => `[${i + 1}] ${x.title}: ${x.snippet} (${x.link})`).join("\n") : "No web results.");

module.exports = { search, parseDuck, asText };

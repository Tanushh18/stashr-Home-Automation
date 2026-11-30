/*
 * Reads a PUBLIC Telegram channel through its web preview (https://t.me/s/<channel>), no login and no account:
 * 20 posts per page, older pages with ?before=<id>. Channels whose owner switched the preview off redirect to
 * https://t.me/<channel> and cannot be read this way (the crawler says so instead of failing silently).
 *
 *   parsePreview(html)                      -> [{ id, ts, photo, text }]   (text as the app's parser expects it)
 *   fetchPage(channel, before, opts)        -> { posts, oldestId, status }
 *
 * The text keeps what the parser needs: line breaks, struck-through prices as ~old~, and the links hidden behind
 * "Buy Now" text or inline buttons appended on their own lines (like ingest.with_hidden_links in Deal Radar).
 */
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) => s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => (ENTITIES[n.toLowerCase()] !== undefined ? ENTITIES[n.toLowerCase()] : m));

/** The inner HTML of the message text -> plain text with line breaks, ~struck~ amounts and the hrefs it contained. */
function htmlToText(inner) {
    const hrefs = [];
    let s = inner
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<(s|del|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, body) => `~${body.replace(/<[^>]+>/g, "")}~`)
        .replace(/<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, body) => { hrefs.push(decode(href)); return body; })
        .replace(/<[^>]+>/g, "");
    return { text: decode(s), hrefs };
}

function parsePreview(html) {
    const posts = [];
    const parts = String(html || "").split(/<div class="tgme_widget_message_wrap/).slice(1);
    for (const part of parts) {
        const idMatch = /data-post="[^"\/]+\/(\d+)"/.exec(part);
        if (!idMatch) continue;
        const time = /<time[^>]*datetime="([^"]+)"/.exec(part);
        const ts = time ? Date.parse(time[1]) / 1000 : 0;
        const body = /<div class="tgme_widget_message_text[^"]*js-message_text"[^>]*>([\s\S]*?)<\/div>/.exec(part);
        if (!body) continue;
        const { text, hrefs } = htmlToText(body[1]);
        for (const b of part.matchAll(/<a\b[^>]*class="[^"]*tgme_widget_message_inline_button[^"]*"[^>]*?href="([^"]*)"/g)) hrefs.push(decode(b[1]));
        const extra = [...new Set(hrefs)].filter((u) => /^https?:\/\//i.test(u) && !text.includes(u) && !/^https?:\/\/t\.me\//i.test(u));
        posts.push({
            id: Number(idMatch[1]), ts,
            photo: /tgme_widget_message_photo_wrap/.test(part),
            text: (extra.length ? `${text}\n${extra.join("\n")}` : text).trim()
        });
    }
    return posts;
}

/** One page of a channel (newest when `before` is 0). 429 waits and retries; a redirect means "no web preview". */
async function fetchPage(channel, before = 0, { fetchImpl = fetch, timeoutMs = 20000, retries = 4, fast = false } = {}) {
    const url = `https://t.me/s/${encodeURIComponent(channel)}${before ? `?before=${Number(before)}` : ""}`;
    for (let attempt = 0; attempt <= retries; attempt++) {
        let res;
        try {
            res = await fetchImpl(url, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (compatible; StashrDealModel/1.0)" }, signal: AbortSignal.timeout(timeoutMs) });
        } catch (e) {
            if (attempt === retries) return { posts: [], oldestId: 0, status: "network_error" };
            await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
            continue;
        }
        if (res.status === 429) { await new Promise((r) => setTimeout(r, fast ? 5 : 10000 * (attempt + 1))); continue; }
        if (res.status >= 300 && res.status < 400) return { posts: [], oldestId: 0, status: "no_preview" };
        if (res.status !== 200) return { posts: [], oldestId: 0, status: `http_${res.status}` };
        const html = await res.text();
        const ids = [...html.matchAll(/data-post="[^"\/]+\/(\d+)"/g)].map((m) => Number(m[1]));
        const posts = parsePreview(html);
        return { posts, oldestId: ids.length ? Math.min(...ids) : 0, status: ids.length ? "ok" : "empty" };
    }
    return { posts: [], oldestId: 0, status: "rate_limited" };
}

module.exports = { parsePreview, fetchPage, htmlToText };

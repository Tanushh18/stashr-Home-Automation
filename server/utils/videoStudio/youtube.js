/*
 * A YouTube link names a song; it does not give permission to take its audio. This layer only asks YouTube's official oEmbed
 * endpoint for the title, and the audio itself must come from you as a file you are allowed to use.
 */
async function describe(url, fetchFn = fetch) {
    try {
        const r = await fetchFn("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(url), { signal: AbortSignal.timeout(10000) });
        if (r.status === 401 || r.status === 403) return { url, title: "", author: "", found: true };
        if (!r.ok) return { url, title: "", author: "", found: false };
        const j = await r.json();
        return { url, title: String(j.title || "").slice(0, 120), author: String(j.author_name || "").slice(0, 80), found: true };
    } catch {
        return { url, title: "", author: "", found: true, offline: true };
    }
}

module.exports = { describe };

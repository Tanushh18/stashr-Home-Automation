/**
 * Lists a public Google Drive folder without an API key, from Drive's own embedded folder view
 * (https://drive.google.com/embeddedfolderview?id=…), which any "Anyone with the link" folder serves.
 * Used when GOOGLE_DRIVE_API_KEY is not set, or when the Drive API refuses the key.
 */

const decode = (s) => String(s || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"")
    .replace(/&#39;|&#x27;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16))).trim();

/** Every entry of the embedded view's HTML: { id, name, isFolder, typeLabel, modifiedText, webViewLink }. */
function parseEmbeddedFolder(html) {
    const out = [];
    const parts = String(html || "").split(/<div class="flip-entry" id="entry-/).slice(1);
    for (const part of parts) {
        const id = (part.match(/^([a-zA-Z0-9_-]+)"/) || [])[1];
        if (!id) continue;
        const href = decode((part.match(/<a href="([^"]+)"/) || [])[1]);
        const name = decode((part.match(/<div class="flip-entry-title">([\s\S]*?)<\/div>/) || [])[1]) || "Untitled";
        const typeLabel = decode((part.match(/aria-label="([^"]*)"/) || [])[1]);
        const modifiedText = decode((part.match(/<div class="flip-entry-last-modified"><div>([\s\S]*?)<\/div>/) || [])[1]);
        const isFolder = /\/drive\/folders\//.test(href) || /^folder$/i.test(typeLabel);
        const ext = (name.match(/\.([a-z0-9]{1,6})$/i) || [])[1];
        out.push({
            id, name, isFolder, typeLabel: isFolder ? "Folder" : (typeLabel || (ext ? ext.toUpperCase() : "File")), modifiedText,
            webViewLink: href.startsWith("https://") ? href : (isFolder ? "https://drive.google.com/drive/folders/" : "https://drive.google.com/file/d/") + id + (isFolder ? "" : "/view")
        });
    }
    return out;
}

/** The folder's items, A to Z. Throws an Error with a `status` (404 when the folder is missing or not public). */
async function listPublicFolder(folderId, resourceKey, fetchImpl = fetch) {
    const q = new URLSearchParams({ id: folderId });
    if (resourceKey) q.set("resourcekey", resourceKey);
    const res = await fetchImpl("https://drive.google.com/embeddedfolderview?" + q.toString(), {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; Stashr)", "Accept-Language": "en" },
        redirect: "follow"
    });
    if (res.status === 404) { const e = new Error("The Drive folder was not found, or it is not shared as “Anyone with the link”."); e.status = 404; throw e; }
    if (!res.ok) { const e = new Error("Google Drive answered HTTP " + res.status + "."); e.status = 502; throw e; }
    const html = await res.text();
    // A private folder sends the Google sign-in page instead of the list.
    if (!/flip-entries|flip-entry/.test(html) && /accounts\.google\.com|ServiceLogin/.test(html)) {
        const e = new Error("The Drive folder is not public. Share it as “Anyone with the link · Viewer”."); e.status = 403; throw e;
    }
    return parseEmbeddedFolder(html).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }));
}

module.exports = { parseEmbeddedFolder, listPublicFolder };

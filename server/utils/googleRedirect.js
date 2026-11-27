/*
 * The address Google sends the person back to after "Allow" (Gmail for statements, Photo Cloud, Drive): <this server>/photo-cloud/google/callback.
 *
 * Asked on a host that is not Render and not local, the address the request came to is used (the Oracle VM).
 * On Render the saved GOOGLE_PHOTO_REDIRECT_URI is used (one fixed address several servers share, which must be listed in the Google console).
 * On any other host (the Oracle VM) the server's OWN address (SELF_URL) wins, so an old address left in the settings (a Render server that no longer runs)
 * cannot send the person to a server that is down.
 */
const PATH = "/photo-cloud/google/callback";

/** The host a request came to (behind the proxy: X-Forwarded-Host), lower case, or "". */
function ownHost(req) {
    if (!req || typeof req.get !== "function") return "";
    const h = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
    return /^[a-z0-9.-]+(:\d+)?$/.test(h) ? h : "";
}

function googleRedirectUri(env = process.env, req = null) {
    // Asked on a host that is not a Render server and not local (the Oracle VM): the address the person really reached is this server's own, whatever the settings say.
    const host = ownHost(req);
    if (host && !/\.onrender\.com(:\d+)?$/.test(host) && !/^(localhost|127\.|0\.0\.0\.0)/.test(host)) return `https://${host}${PATH}`;
    const self = String(env.SELF_URL || "").trim().replace(/\/+$/, "");
    const saved = String(env.GOOGLE_PHOTO_REDIRECT_URI || "").trim();
    if (!env.RENDER && /^https?:\/\/[^\s/]+$/i.test(self)) return self + PATH;
    return saved || `${self || "http://localhost:8000"}${PATH}`;
}

module.exports = { googleRedirectUri, ownHost, PATH };

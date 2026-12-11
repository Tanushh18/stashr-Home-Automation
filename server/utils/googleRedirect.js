/*
 * All Google OAuth flows (Job Apply Gmail, Money Gmail and Google Drive) use
 * one shared callback endpoint. GOOGLE_REDIRECT_URI is the canonical,
 * explicitly configured public callback URL.
 *
 * The legacy variable remains a fallback for older deployments only.
 */
const PATH = "/google/callback";

/** The host a request came to (behind the proxy: X-Forwarded-Host), lower case, or "". */
function ownHost(req) {
    if (!req || typeof req.get !== "function") return "";
    const h = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
    return /^[a-z0-9.-]+(:\\d+)?$/.test(h) ? h : "";
}

function googleRedirectUri(env = process.env, req = null) {
    // An explicit callback URL wins so Google's authorization and token exchange
    // always use the exact same URI, independent of which proxy hostname was used.
    const configured = String(env.GOOGLE_REDIRECT_URI || "").trim();
    if (configured) return configured;

    // Backward-compatible behavior for older deployments without GOOGLE_REDIRECT_URI.
    const host = ownHost(req);
    if (host && !/\\.onrender\\.com(:\\d+)?$/.test(host) && !/^(localhost|127\\.|0\\.0\\.0\\.0)/.test(host)) {
        return `https://${host}${PATH}`;
    }

    const self = String(env.SELF_URL || "").trim().replace(/\\/+$/, "");
    const legacy = String(env.GOOGLE_PHOTO_REDIRECT_URI || "").trim();
    if (!env.RENDER && /^https?:\\/\\/[^\\s/]+$/i.test(self)) return self + PATH;
    return legacy || `${self || "http://localhost:8000"}${PATH}`;
}

module.exports = { googleRedirectUri, ownHost, PATH };

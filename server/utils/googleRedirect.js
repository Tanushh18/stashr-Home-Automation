/*
 * The address Google sends the person back to after "Allow" (Gmail for statements, Photo Cloud, Drive): <this server>/photo-cloud/google/callback.
 *
 * On Render the saved GOOGLE_PHOTO_REDIRECT_URI is used (one fixed address several servers share, which must be listed in the Google console).
 * On any other host (the Oracle VM) the server's OWN address (SELF_URL) wins, so an old address left in the settings (a Render server that no longer runs)
 * cannot send the person to a server that is down.
 */
const PATH = "/photo-cloud/google/callback";

function googleRedirectUri(env = process.env) {
    const self = String(env.SELF_URL || "").trim().replace(/\/+$/, "");
    const saved = String(env.GOOGLE_PHOTO_REDIRECT_URI || "").trim();
    if (!env.RENDER && /^https?:\/\/[^\s/]+$/i.test(self)) return self + PATH;
    return saved || `${self || "http://localhost:8000"}${PATH}`;
}

module.exports = { googleRedirectUri, PATH };

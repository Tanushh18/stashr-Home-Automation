/**
 * Statement e-mails from the bank (Gmail), read-only. The mail has the statement as a password-protected PDF; Stashr finds it, opens it
 * with the password saved for it, and runs the same statement check as an upload. `fetchFn` is injected so tests never touch Google.
 * The refresh token and the PDF password are sealed with the account's data key and are never logged or sent to the browser.
 */
const GmailLink = require("../models/gmailLink");
const { sealJSONWithKey, unsealJSONWithKey } = require("../models/EncDecManager");
const statementPdf = require("./statementPdf");

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_PDF = 8 * 1024 * 1024;
const EVERY_MS = 6 * 3600 * 1000;
const SEEN_KEEP = 300;

const redirectUri = () => process.env.GOOGLE_PHOTO_REDIRECT_URI || `${process.env.SELF_URL || "http://localhost:8000"}/photo-cloud/google/callback`;
const configured = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.SECRET_KEY);
const err = (message, status = 400, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const validSender = (s) => /^[^\s@<>"]{1,64}@[A-Za-z0-9.-]{3,100}$/.test(String(s || "").trim());

const open = (key, enc) => { if (!enc) return { refreshToken: "", password: "" }; try { return { refreshToken: "", password: "", ...unsealJSONWithKey(key, enc) }; } catch (e) { return { refreshToken: "", password: "", broken: true }; } };
const seal = (key, s) => sealJSONWithKey(key, { refreshToken: s.refreshToken || "", password: s.password || "" });

/** The Google sign-in address (read-only Gmail); `state` is the signed token the callback checks. */
function authUrl(state) {
    const p = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(), response_type: "code", access_type: "offline", prompt: "consent", scope: ["openid", "email", SCOPE].join(" "), state });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p.toString()}`;
}

async function postForm(fetchFn, url, body) {
    const r = await fetchFn(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, data: j };
}

/** The code from Google's redirect -> { email, refreshToken } (throws when Google refuses or read access was not granted). */
async function exchange(code, fetchFn = fetch) {
    const t = await postForm(fetchFn, "https://oauth2.googleapis.com/token", { code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri(), grant_type: "authorization_code" });
    if (!t.ok || !t.data.access_token) throw err("Google did not accept the sign-in.");
    if (!String(t.data.scope || "").split(/\s+/).includes(SCOPE)) throw err("Gmail read access was not allowed.", 400, "missing_scope");
    const pr = await fetchFn("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${t.data.access_token}` } });
    const profile = await pr.json().catch(() => ({}));
    if (!pr.ok || !profile.email) throw err("Could not confirm which Google account this is.");
    if (!t.data.refresh_token) throw err("Google did not give a long-lived access. Remove Stashr from your Google account's connected apps and connect again.", 400, "no_refresh");
    return { email: profile.email, refreshToken: t.data.refresh_token };
}

async function accessToken(refreshToken, fetchFn = fetch) {
    const t = await postForm(fetchFn, "https://oauth2.googleapis.com/token", { refresh_token: refreshToken, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, grant_type: "refresh_token" });
    if (!t.ok || !t.data.access_token) throw err("Google no longer allows Stashr to read your mail. Connect Gmail again.", 400, "reauth");
    return t.data.access_token;
}

const gget = async (fetchFn, token, path) => {
    const r = await fetchFn(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status === 401 || r.status === 403) throw err("Google refused to show the mail. Connect Gmail again.", 400, "reauth");
    if (!r.ok) throw err("Gmail did not answer. Try again in a moment.", 502);
    return r.json();
};

/** The PDF attachments of a Gmail message payload: [{ id, filename, size }] (nested parts included). */
function pdfParts(payload) {
    const out = [];
    const walk = (p) => {
        if (!p) return;
        const name = String(p.filename || "");
        if (name && p.body && p.body.attachmentId && (/\.pdf$/i.test(name) || p.mimeType === "application/pdf")) out.push({ id: p.body.attachmentId, filename: name, size: Number(p.body.size) || 0 });
        for (const c of p.parts || []) walk(c);
    };
    walk(payload);
    return out;
}

const b64 = (s) => Buffer.from(String(s || "").replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** Mails from `sender` with an attachment after `afterDay` (YYYY-MM-DD), newest first: [{ id, at }]. */
async function listMails(token, sender, afterDay, fetchFn) {
    const q = `from:${sender} has:attachment filename:pdf after:${afterDay.replace(/-/g, "/")}`;
    const j = await gget(fetchFn, token, `/messages?maxResults=20&q=${encodeURIComponent(q)}`);
    return (j.messages || []).map((m) => m.id);
}

/**
 * Looks for new statement mails and runs `check({ bytes, table, source, filename })` for each one (the statement check). Returns
 * { found, checked, skipped, failed, message, reports }. A mail whose PDF the saved password cannot open is NOT marked as handled, so
 * it is tried again after the password is fixed. Nothing from the mail is kept except its id.
 */
async function importNow({ link, key, check, afterDay, fetchFn = fetch, now = Date.now() }) {
    const secret = open(key, link.enc);
    if (!secret.refreshToken) throw err("Gmail is not connected.", 400, "reauth");
    const token = await accessToken(secret.refreshToken, fetchFn);
    const ids = await listMails(token, link.sender, afterDay, fetchFn);
    const seen = new Set(link.seen || []);
    const res = { found: ids.length, checked: 0, skipped: 0, failed: 0, message: "", reports: [] };
    const handled = [];
    for (const id of ids) {
        if (seen.has(id)) { res.skipped++; continue; }
        const mail = await gget(fetchFn, token, `/messages/${id}?format=full`);
        const parts = pdfParts(mail.payload);
        if (!parts.length) { handled.push(id); continue; }                     // a mail without a PDF is not a statement
        let ok = true;
        for (const part of parts) {
            if (part.size > MAX_PDF) { res.failed++; res.message = "A statement PDF was too large to read."; continue; }
            const att = await gget(fetchFn, token, `/messages/${id}/attachments/${part.id}`);
            const bytes = b64(att.data);
            if (!statementPdf.isPdf(bytes)) continue;
            let table;
            try { table = statementPdf.tableFromPdf(bytes, secret.password || ""); }
            catch (e) {
                ok = false; res.failed++;
                res.message = e.code === "password_required" ? "A statement came, but no PDF password is saved yet. Save it and run again."
                    : e.code === "wrong_password" ? "A statement came, but the saved password did not open it. Save the right password and run again."
                    : (e.code ? e.message : "Could not read a statement PDF.");
                if (!e.code) console.log("[gmail] could not read a statement PDF");
                continue;
            }
            try { const out = await check({ bytes, table, source: "pdf", filename: part.filename }); res.checked++; res.reports.push(out && out.report ? { lines: out.report.lines, verified: out.report.verified, mismatched: out.report.mismatched, added: out.report.added } : {}); }
            catch (e) { ok = false; res.failed++; res.message = Number.isInteger(e.status) ? e.message : "Could not check a statement."; if (!Number.isInteger(e.status)) console.log("[gmail] statement check failed:", e && e.message); }
        }
        if (ok) handled.push(id);
    }
    if (!res.message && !res.found) res.message = "No statement mail found yet.";
    else if (!res.message && !res.checked) res.message = "No new statement mail.";
    await GmailLink.updateOne({ _id: link._id }, { $set: { lastRunAt: new Date(now), lastResult: { at: new Date(now), found: res.found, checked: res.checked, failed: res.failed, message: res.message }, seen: [...new Set([...(link.seen || []), ...handled])].slice(-SEEN_KEEP) } });
    return res;
}

module.exports = { SCOPE, EVERY_MS, configured, validSender, authUrl, exchange, accessToken, pdfParts, importNow, open, seal, redirectUri };

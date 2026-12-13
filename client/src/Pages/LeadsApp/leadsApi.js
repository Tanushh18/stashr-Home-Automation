import { publicApiBase } from "../../api/client";

const KEY = "leadsapp.session";
const base = () => String(publicApiBase || "").replace(/\/$/, "");
let listeners = [];
let refreshing = null;

export function getSession() {
    try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
function setSession(s) {
    try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch { /* ignore */ }
    try { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({ type: "LEADS_SESSION", session: s })); } catch { /* native bridge unavailable */ }
    listeners.forEach((fn) => fn(s));
}
export function onSession(fn) {
    listeners.push(fn);
    return () => { listeners = listeners.filter((f) => f !== fn); };
}

class ApiError extends Error {
    constructor(msg, status, code) { super(msg); this.status = status; this.code = code; }
}

async function raw(path, { method = "GET", body, token } = {}) {
    let res;
    try {
        res = await fetch(base() + path, {
            method,
            credentials: "omit",
            headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
    } catch {
        throw new ApiError("Can't reach the server. Check your internet.", 0);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.code);
    return data;
}

const deviceName = () => (typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 120) : "web");

export async function login(mobileNumber, mpin) {
    const d = await raw("/leads-app/login", { method: "POST", body: { mobileNumber, mpin, device: deviceName() } });
    setSession({ accessToken: d.accessToken, refreshToken: d.refreshToken, user: d.user });
    return d.user;
}
export const register = (name, mobileNumber, mpin) => raw("/leads-app/register", { method: "POST", body: { name, mobileNumber, mpin } });

export async function logout() {
    const s = getSession();
    setSession(null);
    if (s?.refreshToken) raw("/leads-app/logout", { method: "POST", body: { refreshToken: s.refreshToken } }).catch(() => {});
}

function refresh() {
    if (!refreshing) {
        const s = getSession();
        refreshing = raw("/leads-app/refresh", { method: "POST", body: { refreshToken: s?.refreshToken } })
            .then((d) => { setSession({ accessToken: d.accessToken, refreshToken: d.refreshToken, user: d.user }); return d.accessToken; })
            .catch((e) => {
                // The phone app may have renewed it meanwhile: use that one, do not sign out.
                const now = getSession();
                if (e.status === 401 && now && now.refreshToken !== s?.refreshToken) return now.accessToken;
                if (e.status === 401 || e.status === 403) setSession(null);
                throw e;
            })
            .finally(() => { refreshing = null; });
    }
    return refreshing;
}

async function authed(path, opts = {}) {
    const s = getSession();
    if (!s) throw new ApiError("Please sign in.", 401, "expired");
    try {
        return await raw(path, { ...opts, token: s.accessToken });
    } catch (e) {
        if (e.status === 401 && e.code === "expired") {
            const token = await refresh();
            return raw(path, { ...opts, token });
        }
        if (e.status === 403 && e.code === "blocked") setSession(null);
        throw e;
    }
}

export const getMe = () => authed("/leads-app/me");
export function getLeads(params) {
    const q = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null) q.set(k, v); });
    return authed(`/leads-app/leads?${q}`);
}
export const patchLead = (id, body) => authed(`/leads-app/leads/${id}`, { method: "PATCH", body });

// Reminders on a lead: sent from Stashr's normal WhatsApp (the chat is not archived), to me or to the lead.
export const getLeadReminders = (id) => authed(`/leads-app/leads/${id}/reminders`);
export const addLeadReminder = (id, body) => authed(`/leads-app/leads/${id}/reminders`, { method: "POST", body });
export const cancelLeadReminder = (rid) => authed(`/leads-app/reminders/${rid}`, { method: "DELETE" });
export const syncContacts = (contacts) => authed("/leads-app/contacts/sync", { method: "POST", body: { contacts } });

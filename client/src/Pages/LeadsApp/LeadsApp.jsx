import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./leadsApi";
import "./LeadsApp.css";

const digits = (s) => String(s || "").replace(/\D/g, "");

/** A date as the value of <input type="datetime-local"> (this phone's time). "" for none. */
function fuInput(d) {
    if (!d) return "";
    const x = new Date(d);
    if (Number.isNaN(x.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`;
}
const fuLabel = (d) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function statusTone(s) {
    const v = String(s || "").toLowerCase();
    if (!v) return "new";
    if (v.includes("not interested")) return "red";
    if (v.includes("interested") || v.includes("converted")) return "green";
    if (v.includes("follow") || v.includes("site visit") || v.includes("quotation")) return "amber";
    if (v.includes("no answer") || v.includes("called")) return "blue";
    return "grey";
}

function relTime(d) {
    if (!d) return "";
    const s = (Date.now() - new Date(d).getTime()) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
    return new Date(d).toLocaleDateString();
}

function usePwaHead() {
    useEffect(() => {
        const prevTitle = document.title;
        document.title = "Leads";
        const touched = [];
        const swap = (selector, attr, value, create) => {
            let el = document.head.querySelector(selector);
            if (el) { touched.push([el, attr, el.getAttribute(attr)]); el.setAttribute(attr, value); }
            else { el = create(); document.head.appendChild(el); touched.push([el, null]); }
        };
        swap('link[rel="manifest"]', "href", "/leads-app.webmanifest", () => Object.assign(document.createElement("link"), { rel: "manifest", href: "/leads-app.webmanifest" }));
        swap('link[rel="apple-touch-icon"]', "href", "/icons/leads/apple-touch-icon.png", () => Object.assign(document.createElement("link"), { rel: "apple-touch-icon", href: "/icons/leads/apple-touch-icon.png" }));
        swap('link[rel="icon"][sizes="32x32"]', "href", "/icons/leads/icon-32.png", () => Object.assign(document.createElement("link"), { rel: "icon", sizes: "32x32", href: "/icons/leads/icon-32.png" }));
        swap('meta[name="theme-color"]', "content", "#08121a", () => { const m = document.createElement("meta"); m.name = "theme-color"; m.content = "#08121a"; return m; });
        return () => {
            document.title = prevTitle;
            touched.forEach(([el, attr, old]) => (attr ? el.setAttribute(attr, old) : el.remove()));
        };
    }, []);
}

function Auth() {
    const [mode, setMode] = useState("login");
    const [f, setF] = useState({ name: "", mobile: "", mpin: "", mpin2: "" });
    const [msg, setMsg] = useState(null);
    const [busy, setBusy] = useState(false);
    const set = (k) => (e) => setF({ ...f, [k]: k === "name" ? e.target.value : digits(e.target.value).slice(0, k === "mobile" ? 10 : 6) });

    const submit = async (e) => {
        e.preventDefault();
        setMsg(null);
        if (f.mobile.length !== 10) return setMsg({ err: true, text: "Enter your 10-digit mobile number." });
        if (f.mpin.length < 4) return setMsg({ err: true, text: "MPIN must be 4–6 digits." });
        if (mode === "register") {
            if (!f.name.trim()) return setMsg({ err: true, text: "Enter your name." });
            if (f.mpin !== f.mpin2) return setMsg({ err: true, text: "MPINs do not match." });
        }
        setBusy(true);
        try {
            if (mode === "login") await api.login(f.mobile, f.mpin);
            else {
                await api.register(f.name.trim(), f.mobile, f.mpin);
                setMode("login");
                setF({ ...f, mpin: "", mpin2: "" });
                setMsg({ text: "Registered. Your account will work once it is approved." });
            }
        } catch (err) {
            setMsg({ err: true, text: err.code === "pending" ? "Your account is waiting for approval." : err.message });
        } finally { setBusy(false); }
    };

    return (
        <div className="la-auth">
            <form className="la-auth-card" onSubmit={submit}>
                <img className="la-logo-img" src="/icons/leads/icon-192.png" alt="ShineOne Estate Leads" width="96" height="96" />
                <h1>{mode === "login" ? "Sign in to Leads" : "Create account"}</h1>
                {mode === "register" && <label>Name<input value={f.name} onChange={set("name")} autoComplete="name" /></label>}
                <label>Mobile number<input value={f.mobile} onChange={set("mobile")} inputMode="numeric" autoComplete="tel" placeholder="10-digit number" /></label>
                <label>MPIN<input type="password" value={f.mpin} onChange={set("mpin")} inputMode="numeric" placeholder="4–6 digits" /></label>
                {mode === "register" && <label>Confirm MPIN<input type="password" value={f.mpin2} onChange={set("mpin2")} inputMode="numeric" /></label>}
                {msg && <p className={msg.err ? "la-msg la-err" : "la-msg la-ok"}>{msg.text}</p>}
                <button className="la-btn la-primary" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Register"}</button>
                <button type="button" className="la-link" onClick={() => { setMode(mode === "login" ? "register" : "login"); setMsg(null); }}>
                    {mode === "login" ? "New here? Register" : "Have an account? Sign in"}
                </button>
            </form>
        </div>
    );
}

function LeadCard({ lead, onOpen, onWhatsApp }) {
    const snippet = [lead.requirement, lead.budget && `Budget: ${lead.budget}`].filter(Boolean).join(" · ");
    const wa = digits(lead.phone);
    return (
        <div className="la-card" onClick={() => onOpen(lead)} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onOpen(lead)}>
            <div className="la-card-top">
                <div className="la-card-name">{lead.name || <i>No name</i>}</div>
                <span className={`la-pill la-${statusTone(lead.status)}`}>{lead.status || "New"}</span>
            </div>
            <div className="la-card-phone">{lead.phone}</div>
            <div className="la-meta">
                {lead.category && <span className="la-tag">{lead.category}</span>}
                {lead.origin && <span className="la-tag la-tag-soft">{lead.origin}</span>}
                <span className="la-time">{relTime(lead.updatedAt)}</span>
            </div>
            {snippet && <div className="la-snippet">{snippet}</div>}
            {lead.followUpAt && <div className={`la-fu-chip ${new Date(lead.followUpAt) < new Date() ? "due" : ""}`}>📅 Follow up {fuLabel(lead.followUpAt)}{lead.followUpNote ? ` · ${lead.followUpNote}` : ""}</div>}
            <div className="la-actions" onClick={(e) => e.stopPropagation()}>
                <a className="la-btn la-call" href={`tel:${lead.phone}`}>Call</a>
                {wa && <a className="la-btn la-wa" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer" onClick={() => onWhatsApp(lead)}>WhatsApp{lead.whatsappSentAt ? " ✓" : ""}</a>}
            </div>
        </div>
    );
}

/** "dd/mm/yyyy hh:mm" from a datetime-local value, the format the server reads. */
const whenOf = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || ""); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : ""; };
const localInput = (ms) => { const d = new Date(ms); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

/** Reminders on this lead: to me (my mobile) or to the lead, once or every N days, from Stashr's normal WhatsApp. */
function LeadReminders({ lead }) {
    const [list, setList] = useState(null);
    const [f, setF] = useState({ to: "me", text: "", at: localInput(Date.now() + 24 * 3600 * 1000), repeatDays: 0 });
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    const load = () => api.getLeadReminders(lead.id).then((d) => setList(d.reminders)).catch((e) => setMsg(e.message));
    useEffect(() => { load(); }, [lead.id]); // eslint-disable-line react-hooks/exhaustive-deps
    const add = async () => {
        setBusy(true); setMsg("");
        try {
            await api.addLeadReminder(lead.id, { to: f.to, text: f.text || `Call ${lead.name || "the lead"}`, when: whenOf(f.at), repeatDays: Number(f.repeatDays) || 0 });
            setF({ ...f, text: "" }); setMsg("Reminder saved."); load();
        } catch (e) { setMsg(e.message); } finally { setBusy(false); }
    };
    const cancel = async (id) => { try { await api.cancelLeadReminder(id); load(); } catch (e) { setMsg(e.message); } };
    return (
        <div className="la-rem">
            <h3>Reminders</h3>
            <div className="la-chips">
                {[["me", "To me"], ["lead", "To the lead"]].map(([k, t]) => <button key={k} type="button" className={`la-chip ${f.to === k ? "on" : ""}`} onClick={() => setF({ ...f, to: k })}>{t}</button>)}
            </div>
            <label>Message<input value={f.text} maxLength={900} onChange={(e) => setF({ ...f, text: e.target.value })} placeholder={f.to === "me" ? `Call ${lead.name || "the lead"}` : "Hello, following up on…"} /></label>
            <div className="la-row">
                <label>When<input type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></label>
                <label>Repeat every (days, 0 = once)<input type="number" min={0} max={365} value={f.repeatDays} onChange={(e) => setF({ ...f, repeatDays: e.target.value })} /></label>
            </div>
            <button className="la-btn la-primary" onClick={add} disabled={busy}>{busy ? "Saving…" : "Add reminder"}</button>
            {msg && <p className="la-msg">{msg}</p>}
            {list && list.length > 0 && (
                <ul className="la-rem-list">
                    {list.map((r) => (
                        <li key={r.id}>
                            <b>{r.text}</b>
                            <span>{r.name} · {r.status === "scheduled" ? `next ${new Date(r.dueAt).toLocaleString()}` : r.status}{r.repeatDays ? ` · every ${r.repeatDays}d` : ""} · sent {r.sentCount}×</span>
                            {["scheduled", "failed"].includes(r.status) && <button className="la-link" onClick={() => cancel(r.id)}>Cancel</button>}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function Sheet({ lead, me, onClose, onSaved }) {
    const fuInit = { at: fuInput(lead.followUpAt), note: lead.followUpNote || "" };
    const [f, setF] = useState({ status: lead.status || "", category: lead.category || "", notes: lead.notes || "" });
    const [fu, setFu] = useState(fuInit);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const save = async () => {
        setBusy(true); setErr("");
        try {
            const body = { ...f };
            if (fu.at !== fuInit.at || fu.note !== fuInit.note) Object.assign(body, { followUp: fu.at ? whenOf(fu.at) : "", followUpNote: fu.at ? fu.note : "" });
            const { lead: updated } = await api.patchLead(lead.id, body);
            onSaved(updated);
            onClose();
        } catch (e) { setErr(e.message); } finally { setBusy(false); }
    };
    const ro = [["Phone", lead.phone], ["Other numbers", (lead.alternatePhones || []).join(", ")], ["Email", lead.email], ["Requirement", lead.requirement],
        ["Budget", lead.budget], ["Address", lead.address], ["Plot", lead.plot], ["List", lead.origin], ["Info", lead.info],
        ["Created", lead.createdAt && new Date(lead.createdAt).toLocaleString()]].filter(([, v]) => v);
    return (
        <div className="la-overlay" onClick={onClose}>
            <div className="la-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="la-sheet-head">
                    <h2>{lead.name || "No name"}</h2>
                    <button className="la-x" onClick={onClose} aria-label="Close">×</button>
                </div>
                <label>Status
                    <input list="la-status-list" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} placeholder="New" />
                    <datalist id="la-status-list">{(me?.statusSuggestions || []).map((s) => <option key={s} value={s} />)}</datalist>
                </label>
                <div className="la-chips la-chips-wrap">
                    {(me?.statusSuggestions || []).map((s) => (
                        <button key={s} type="button" className={`la-chip ${f.status === s ? "on" : ""}`} onClick={() => setF({ ...f, status: s })}>{s}</button>
                    ))}
                </div>
                <label>Category
                    <input list="la-cat-list" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} />
                    <datalist id="la-cat-list">{(me?.categories || []).map((c) => <option key={c.name} value={c.name} />)}</datalist>
                </label>
                <label>Notes<textarea rows={4} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
                <div className="la-fu">
                    <label>Follow up on <small>a reminder goes to ShineOne Estate's WhatsApp then</small>
                        <input type="datetime-local" value={fu.at} min={fuInput(Date.now())} onChange={(e) => setFu({ ...fu, at: e.target.value })} />
                    </label>
                    <div className="la-chips la-chips-wrap">
                        {[["Tomorrow 11 am", 1], ["In 3 days", 3], ["Next week", 7], ["In 15 days", 15]].map(([t, d]) => (
                            <button key={t} type="button" className="la-chip" onClick={() => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(11, 0, 0, 0); setFu({ ...fu, at: fuInput(x) }); }}>{t}</button>
                        ))}
                        {fu.at && <button type="button" className="la-chip" onClick={() => setFu({ at: "", note: "" })}>Clear</button>}
                    </div>
                    {fu.at && <label>What to talk about <small>optional</small><input value={fu.note} maxLength={300} onChange={(e) => setFu({ ...fu, note: e.target.value })} placeholder="Site visit, price, documents…" /></label>}
                </div>
                {err && <p className="la-msg la-err">{err}</p>}
                <button className="la-btn la-primary" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
                <LeadReminders lead={lead} />
                <dl className="la-ro">{ro.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
                {(lead.updatedByName || lead.statusUpdatedAt) && (
                    <p className="la-foot">Last updated by {lead.updatedByName || "—"}{lead.statusUpdatedAt ? ` · ${relTime(lead.statusUpdatedAt)}` : ""}</p>
                )}
            </div>
        </div>
    );
}

/* ---------- Sync contacts: phone contacts saved with "lead" in the name -> the "My contacts" list ---------- */
const LEAD_WORD = /\bleads?\b/i;
/** "Ravi Sharma Lead", "Lead - Ravi", "Ravi (lead)" -> "Ravi Sharma", "Ravi". */
const cleanName = (n) => String(n || "").replace(/[\s\-–—_:|,.]*[([]?\s*\bleads?\b\s*[)\]]?[\s\-–—_:|,.]*/gi, " ").replace(/\s+/g, " ").trim();
/** The contacts in a .vcf file (the export of the phone's Contacts app): name, numbers, email. */
function parseVcf(text) {
    const out = [];
    const unfolded = String(text || "").replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
    for (const card of unfolded.split(/BEGIN:VCARD/i).slice(1)) {
        const c = { name: "", phones: [], email: "" };
        for (const line of card.split("\n")) {
            const i = line.indexOf(":");
            if (i < 0) continue;
            const key = line.slice(0, i).toUpperCase(), val = line.slice(i + 1).trim();
            if (/QUOTED-PRINTABLE/.test(key)) continue;
            if (key.split(";")[0] === "FN") c.name = val.replace(/\\,/g, ",");
            else if (key.split(";")[0] === "N" && !c.name) c.name = val.split(";").filter(Boolean).reverse().join(" ");
            else if (/(^|\.)TEL/.test(key.split(";")[0])) c.phones.push(val);
            else if (/(^|\.)EMAIL/.test(key.split(";")[0]) && !c.email) c.email = val;
        }
        if (c.phones.length) out.push(c);
    }
    return out;
}

function SyncContacts({ onClose, onDone }) {
    const [rows, setRows] = useState(null);
    const [onlyLeads, setOnlyLeads] = useState(true);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const [result, setResult] = useState(null);
    const canPick = typeof navigator !== "undefined" && "contacts" in navigator && typeof window !== "undefined" && "ContactsManager" in window;
    const canNativePick = typeof window !== "undefined" && !!window.ReactNativeWebView;
    useEffect(() => {
        const receive = (event) => {
            const got = Array.isArray(event.detail) ? event.detail : [];
            setRows(got.map((c) => ({ name: c.name || "", phones: Array.isArray(c.phones) ? c.phones : [], email: c.email || "" })).filter((c) => c.phones.length));
            setErr("");
        };
        window.addEventListener("leads-native-contacts", receive);
        return () => window.removeEventListener("leads-native-contacts", receive);
    }, []);
    const pickNative = () => {
        setErr("");
        try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: "REQUEST_NATIVE_CONTACTS" })); }
        catch (e) { setErr("Could not open Android contacts."); }
    };
    const pick = async () => {
        setErr("");
        try {
            const got = await navigator.contacts.select(["name", "tel", "email"], { multiple: true });
            setRows(got.map((c) => ({ name: (c.name || [])[0] || "", phones: c.tel || [], email: (c.email || [])[0] || "" })).filter((c) => c.phones.length));
        } catch (e) { setErr(e.message || "Could not open the contacts."); }
    };
    const file = async (e) => {
        const f = e.target.files && e.target.files[0];
        e.target.value = "";
        if (!f) return;
        setErr("");
        const list = parseVcf(await f.text());
        if (!list.length) setErr("No contacts with a number were found in that file.");
        setRows(list);
    };
    const chosen = (rows || []).filter((c) => !onlyLeads || LEAD_WORD.test(c.name)).map((c) => ({ ...c, name: cleanName(c.name) }));
    const upload = async () => {
        setBusy(true); setErr("");
        try { const r = await api.syncContacts(chosen); setResult(r); onDone(); }
        catch (e) { setErr(e.message); } finally { setBusy(false); }
    };
    return (
        <div className="la-overlay" onClick={onClose}>
            <div className="la-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="la-sheet-head">
                    <h2>Sync contacts</h2>
                    <button className="la-x" onClick={onClose} aria-label="Close">×</button>
                </div>
                {result ? (
                    <>
                        <p className="la-msg la-ok">Done. {result.added} new lead{result.added === 1 ? "" : "s"} added to <b>{result.list}</b>{result.updated ? `, ${result.updated} updated` : ""}{result.existing ? `, ${result.existing} already there` : ""}{result.invalid ? `, ${result.invalid} without a valid Indian mobile number` : ""}.</p>
                        <button className="la-btn la-primary" onClick={onClose}>Close</button>
                    </>
                ) : (
                    <>
                        <p className="la-sync-note">Contacts saved with <b>lead</b> in the name (like "Ravi Sharma Lead") are uploaded to the <b>My contacts</b> list. The word "lead" is taken out of the name. Numbers already in Stashr are not added twice.</p>
                        <div className="la-sync-actions">
                            {canNativePick && <button className="la-btn la-primary" onClick={pickNative}>Sync from Android contacts</button>}
                            {canPick && <button className="la-btn la-primary" onClick={pick}>Pick from this phone</button>}
                            <label className="la-btn la-ghost la-file">Choose a .vcf file<input type="file" accept=".vcf,text/vcard,text/x-vcard" onChange={file} hidden /></label>
                        </div>
                        {!canPick && !canNativePick && <p className="la-sync-hint">On this phone: Contacts app → Settings → Export → save the .vcf file, then choose it here.</p>}
                        {rows && (
                            <>
                                <label className="la-sync-check"><input type="checkbox" checked={onlyLeads} onChange={(e) => setOnlyLeads(e.target.checked)} /> Only names with "lead" ({rows.filter((c) => LEAD_WORD.test(c.name)).length} of {rows.length})</label>
                                <ul className="la-sync-list">
                                    {chosen.slice(0, 50).map((c, i) => <li key={i}><b>{c.name || "No name"}</b><span>{c.phones[0]}{c.phones.length > 1 ? ` +${c.phones.length - 1}` : ""}</span></li>)}
                                    {chosen.length > 50 && <li className="la-sync-more">and {chosen.length - 50} more</li>}
                                </ul>
                                {!chosen.length && <p className="la-empty">No contacts with "lead" in the name.</p>}
                            </>
                        )}
                        {err && <p className="la-msg la-err">{err}</p>}
                        {rows && chosen.length > 0 && <button className="la-btn la-primary la-sync-go" onClick={upload} disabled={busy}>{busy ? "Uploading…" : `Upload ${chosen.length} contact${chosen.length === 1 ? "" : "s"}`}</button>}
                    </>
                )}
            </div>
        </div>
    );
}

function Main({ user }) {
    const [me, setMe] = useState(null);
    const [list, setList] = useState("");
    const [status, setStatus] = useState(null); // null = all, "" = New
    const [category, setCategory] = useState("");
    const [qInput, setQInput] = useState("");
    const [q, setQ] = useState("");
    const [leads, setLeads] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(false);
    const [err, setErr] = useState("");
    const [open, setOpen] = useState(null);
    const [syncing, setSyncing] = useState(false);
    const reqId = useRef(0);

    const loadMe = useCallback(() => api.getMe().then(setMe).catch((e) => setErr(e.message)), []);
    useEffect(() => { loadMe(); }, [loadMe]);
    useEffect(() => { const t = setTimeout(() => setQ(qInput.trim()), 400); return () => clearTimeout(t); }, [qInput]);

    const load = useCallback(async (p) => {
        const id = ++reqId.current;
        setLoading(true); setErr("");
        try {
            const d = await api.getLeads({ list: list || undefined, status: status === null ? "all" : status, category: category || undefined, q: q || undefined, page: p, size: 30 });
            if (id !== reqId.current) return;
            setTotal(d.total);
            setPage(p);
            setLeads((prev) => (p === 1 ? d.leads : [...prev, ...d.leads]));
        } catch (e) { if (id === reqId.current) setErr(e.message); } finally { if (id === reqId.current) setLoading(false); }
    }, [list, status, category, q]);
    useEffect(() => { load(1); }, [load]);

    const replace = (l) => setLeads((prev) => prev.map((x) => (x.id === l.id ? { ...x, ...l } : x)));
    const onSaved = (l) => { replace(l); loadMe(); };
    const onWhatsApp = (lead) => {
        const prev = lead.whatsappSentAt;
        replace({ id: lead.id, whatsappSentAt: new Date().toISOString() });
        api.patchLead(lead.id, { whatsappSent: true }).then((d) => d?.lead && replace(d.lead))
            .catch((e) => { replace({ id: lead.id, whatsappSentAt: prev }); setErr(e.message); });
    };
    const allCount = me?.statuses?.reduce((a, s) => a + s.count, 0);

    return (
        <div className="la-app">
            <header className="la-header">
                <div className="la-title"><img className="la-title-logo" src="/icons/leads/icon-32.png" alt="" width="28" height="28" />Leads</div>
                <div className="la-user">
                    <button className="la-link" onClick={() => setSyncing(true)}>Sync contacts</button>
                    <span>{user?.name}</span>
                    <button className="la-link" onClick={() => api.logout()}>Sign out</button>
                </div>
            </header>
            <div className="la-filters">
                <div className="la-row">
                    <select value={list} onChange={(e) => setList(e.target.value)}>
                        <option value="">All my lists</option>
                        {(me?.lists || []).map((l) => <option key={l.name} value={l.name}>{l.name} ({l.count})</option>)}
                    </select>
                    <select value={category} onChange={(e) => setCategory(e.target.value)}>
                        <option value="">All categories</option>
                        {(me?.categories || []).map((c) => <option key={c.name} value={c.name}>{c.name} ({c.count})</option>)}
                    </select>
                </div>
                <input className="la-search" type="search" placeholder="Search name, phone, notes…" value={qInput} onChange={(e) => setQInput(e.target.value)} />
                <div className="la-chips">
                    <button className={`la-chip ${status === null ? "on" : ""}`} onClick={() => setStatus(null)}>All{allCount != null ? ` ${allCount}` : ""}</button>
                    {(me?.statuses || []).map((s) => (
                        <button key={s.name || "_new"} className={`la-chip ${status === (s.name || "") ? "on" : ""}`} onClick={() => setStatus(s.name || "")}>
                            {s.name || "New"} {s.count}
                        </button>
                    ))}
                </div>
            </div>
            <main className="la-list">
                <div className="la-total">{total} lead{total === 1 ? "" : "s"}</div>
                {err && <p className="la-msg la-err">{err} <button className="la-link" onClick={() => load(1)}>Retry</button></p>}
                {leads.map((l) => <LeadCard key={l.id} lead={l} onOpen={setOpen} onWhatsApp={onWhatsApp} />)}
                {!loading && !leads.length && !err && <p className="la-empty">No leads here.</p>}
                {loading && <p className="la-empty">Loading…</p>}
                {!loading && leads.length < total && <button className="la-btn la-more" onClick={() => load(page + 1)}>Load more</button>}
            </main>
            {open && <Sheet lead={open} me={me} onClose={() => setOpen(null)} onSaved={onSaved} />}
            {syncing && <SyncContacts onClose={() => setSyncing(false)} onDone={() => { loadMe(); load(1); }} />}
        </div>
    );
}

export default function LeadsApp() {
    usePwaHead();
    const [session, setSession] = useState(api.getSession);
    useEffect(() => api.onSession(setSession), []);
    return <div className="la-root">{session ? <Main key={session.user?.id} user={session.user} /> : <Auth />}</div>;
}

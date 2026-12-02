import { shareLeadUrl } from "../../lib/shareLead";
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./leadsApi";
import "./LeadsApp.css";

const digits = (s) => String(s || "").replace(/\D/g, "");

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
        swap('meta[name="theme-color"]', "content", "#2563eb", () => { const m = document.createElement("meta"); m.name = "theme-color"; m.content = "#2563eb"; return m; });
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
                <div className="la-logo">L</div>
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
            <div className="la-actions" onClick={(e) => e.stopPropagation()}>
                <a className="la-btn la-call" href={`tel:${lead.phone}`}>Call</a>
                {wa && <a className="la-btn la-wa" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer" onClick={() => onWhatsApp(lead)}>WhatsApp{lead.whatsappSentAt ? " ✓" : ""}</a>}
                <a className="la-btn" href={shareLeadUrl(lead)} target="_blank" rel="noreferrer" title="Send this lead's details to any WhatsApp chat">Share on WhatsApp</a>
            </div>
        </div>
    );
}

function Sheet({ lead, me, onClose, onSaved }) {
    const [f, setF] = useState({ status: lead.status || "", category: lead.category || "", notes: lead.notes || "" });
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const save = async () => {
        setBusy(true); setErr("");
        try {
            const { lead: updated } = await api.patchLead(lead.id, f);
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
                {err && <p className="la-msg la-err">{err}</p>}
                <button className="la-btn la-primary" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
                <dl className="la-ro">{ro.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
                {(lead.updatedByName || lead.statusUpdatedAt) && (
                    <p className="la-foot">Last updated by {lead.updatedByName || "—"}{lead.statusUpdatedAt ? ` · ${relTime(lead.statusUpdatedAt)}` : ""}</p>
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
                <div className="la-title">Leads</div>
                <div className="la-user">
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
        </div>
    );
}

export default function LeadsApp() {
    usePwaHead();
    const [session, setSession] = useState(api.getSession);
    useEffect(() => api.onSession(setSession), []);
    return <div className="la-root">{session ? <Main key={session.user?.id} user={session.user} /> : <Auth />}</div>;
}

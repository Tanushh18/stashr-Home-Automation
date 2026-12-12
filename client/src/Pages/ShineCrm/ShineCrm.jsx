import SendLeadWhatsApp from "../../Components/LeadWhatsApp/SendLeadWhatsApp";
import LeadBanners from "./LeadBanners";
import SendLeadsBatch from "../../Components/LeadWhatsApp/SendLeadsBatch";
import SendIdsDocuments from "../../Components/LeadWhatsApp/SendIdsDocuments";
import LeadFollowUp from "../../Components/LeadWhatsApp/LeadFollowUp";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { toast } from "react-toastify";
import * as api from "../../api/client";
import "./ShineCrm.css";

const EMPTY_LEAD = {
  name: "", phone: "", email: "", category: "", status: "New", requirement: "",
  address: "", budget: "", plotInFarukhNagar: "", notes: "", info: "", origin: ""
};
const when = (value) => value ? new Date(value).toLocaleString() : "—";
const digits = (value) => String(value || "").replace(/\D/g, "");
const fileSize = (value) => {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
};

function csvRows(source) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"') {
      if (quoted && source[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (c === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && source[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
function csvContacts(source) {
  const rows = csvRows(source.replace(/^\uFEFF/, ""));
  if (rows.length < 2) return [];
  const headers = rows.shift().map((h) => String(h || "").trim().toLowerCase().replace(/[_-]+/g, " "));
  const index = (pattern) => headers.findIndex((h) => pattern.test(h));
  const nameAt = index(/name|customer|client|buyer/);
  const phoneAt = index(/phone|mobile|contact|number|whatsapp|cell/);
  const emailAt = index(/e ?mail/);
  const categoryAt = index(/category|type|adset/);
  const statusAt = index(/^status|stage/);
  const notesAt = index(/note|remark|comment|follow ?up/);
  const addressAt = index(/address|location|city|pincode/);
  const budgetAt = index(/budget/);
  const requirementAt = index(/requirement|interest|property/);
  return rows.filter((r) => r.some((v) => String(v || "").trim())).map((r) => ({
    name: nameAt >= 0 ? r[nameAt] : "",
    phone: phoneAt >= 0 ? r[phoneAt] : "",
    email: emailAt >= 0 ? r[emailAt] : "",
    category: categoryAt >= 0 ? r[categoryAt] : "",
    status: statusAt >= 0 ? r[statusAt] : "",
    notes: notesAt >= 0 ? r[notesAt] : "",
    address: addressAt >= 0 ? r[addressAt] : "",
    budget: budgetAt >= 0 ? r[budgetAt] : "",
    requirement: requirementAt >= 0 ? r[requirementAt] : ""
  })).filter((c) => c.phone);
}

function Field({ label, value, onChange, placeholder, type = "text", multiline = false, required = false }) {
  return (
    <label className="shine-crm__field">
      <span>{label}</span>
      {multiline
        ? <textarea value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={3} />
        : <input type={type} value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} required={required} />}
    </label>
  );
}

/** A lead nobody has worked yet (stage New) that came in during the last 7 days: shown highlighted at the top of the list. */
const NEW_DAYS = 7;
const isFreshNew = (lead) => !lead.archived && /^\s*(new)?\s*$/i.test(lead.status || "") && Date.now() - new Date(lead.createdAt || 0).getTime() < NEW_DAYS * 86400000;

export default function ShineCrm() {
  const location = useLocation();
  const idsOnly = location.pathname === "/shine/ids";
  const [tab, setTab] = useState(() => location.pathname === "/shine/ids" || new URLSearchParams(location.search).get("tab") === "ids" ? "ids" : new URLSearchParams(location.search).get("tab") === "banners" ? "banners" : "leads");
  const [shareLead, setShareLead] = useState(null);
  const [meta, setMeta] = useState({ statusSuggestions: ["New", "Called — no answer", "Interested", "Site visit planned", "Follow-up", "Quotation sent", "Not interested", "Converted"] });
  const [summary, setSummary] = useState(null);
  const [origins, setOrigins] = useState([]);
  const [leads, setLeads] = useState([]);
  const [picked, setPicked] = useState({});
  const navigate = useNavigate();
  const [batchOpen, setBatchOpen] = useState(false);
  const [followUp, setFollowUp] = useState(null);   // the leads getting a follow-up
  const [leadPage, setLeadPage] = useState({ page: 1, totalPages: 1, total: 0, whatsappSent: 0, stageCounts: [] });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [origin, setOrigin] = useState("all");
  const [ad, setAd] = useState("all");
  const [ads, setAds] = useState([]);
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState(null);
  const [saving, setSaving] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [newLead, setNewLead] = useState(EMPTY_LEAD);
  const [smsOverview, setSmsOverview] = useState([]);
  const [importing, setImporting] = useState(false);

  const [idsData, setIdsData] = useState({ configured: false, folderUrl: "", files: [], nextPageToken: null });
  const [folderUrl, setFolderUrl] = useState("");
  const [idsSearch, setIdsSearch] = useState("");
  const [idsLoading, setIdsLoading] = useState(false);
  const [idsSaving, setIdsSaving] = useState(false);
  const [idsError, setIdsError] = useState("");
  const [pickedIds, setPickedIds] = useState(() => new Set());
  const [zipping, setZipping] = useState(false);
  const [idsSendOpen, setIdsSendOpen] = useState(false);
  const [idsDelivery, setIdsDelivery] = useState(null);
  const nextPageTokenRef = useRef("");

  const loadOverview = useCallback(async () => {
    try {
      const [m, s, o, sms] = await Promise.all([
        api.getShineCrmMeta(), api.getShineCrmSummary(), api.getShineCrmOrigins(), api.getShineCrmSmsSummary()
      ]);
      setMeta(m); setSummary(s); setOrigins(o.origins || []); setSmsOverview(sms.sheets || []);
      setError("");
    } catch (e) { setError(api.errorMessage(e, "Could not load ShineOne CRM data.")); }
  }, []);

  const loadLeads = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.getShineCrmLeads({ page, limit: 10, search, status, origin, ad, archived });
      setLeads(result.leads || []);
      setAds(result.ads || []);
      setLeadPage({ page: result.page || 1, totalPages: result.totalPages || 1, total: result.total || 0, whatsappSent: result.whatsappSent || 0, stageCounts: result.stageCounts || [] });
    } catch (e) { setError(api.errorMessage(e, "Could not load leads.")); }
    finally { setLoading(false); }
  }, [page, search, status, origin, ad, archived]);

  const loadIds = useCallback(async (append = false) => {
    setIdsLoading(true);
    setIdsError("");
    try {
      const pageToken = append ? nextPageTokenRef.current : "";
      const result = await api.getShineCrmIds(pageToken ? { pageToken } : {});
      nextPageTokenRef.current = result.nextPageToken || "";
      setIdsData((old) => ({ ...result, files: append ? [...(old.files || []), ...(result.files || [])] : (result.files || []) }));
      setFolderUrl((current) => current || result.folderUrl || "");
    } catch (e) { setIdsError(api.errorMessage(e, "Could not load IDs from the public Google Drive folder.")); }
    finally { setIdsLoading(false); }
  }, []);

  useEffect(() => { void loadOverview(); }, [loadOverview]);
  useEffect(() => {
    const timer = setTimeout(() => { void loadLeads(); }, 250);
    return () => clearTimeout(timer);
  }, [loadLeads]);
  useEffect(() => { if (tab === "ids") void loadIds(false); }, [tab, loadIds]);
  useEffect(() => {
    if (tab !== "ids") return undefined;
    let active = true;
    api.getRecentShineCrmIdsDeliveries()
      .then((result) => {
        if (!active) return;
        const rows = Array.isArray(result.deliveries) ? result.deliveries : [];
        setIdsDelivery((current) => current || rows.find((delivery) => !delivery.completed) || rows[0] || null);
      })
      .catch(() => { /* delivery history is optional while the Drive list loads */ });
    return () => { active = false; };
  }, [tab]);


  useEffect(() => {
    const deliveryId = idsDelivery?.id;
    if (!deliveryId || idsDelivery.completed || ["completed", "completed_with_errors", "failed"].includes(idsDelivery.status)) return undefined;
    let active = true;
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try {
        const result = await api.getShineCrmIdsDelivery(deliveryId);
        if (!active || !result.delivery) return;
        const next = result.delivery;
        if (["completed", "completed_with_errors", "failed"].includes(next.status)) {
          if (next.status === "completed") toast.success("All selected documents were sent from the tablet.");
          else toast.info("Document delivery finished: " + next.sent + " sent, " + next.failed + " failed.");
        }
        setIdsDelivery(next);
      } catch (e) {
        if (active) setIdsError(api.errorMessage(e, "Could not refresh document delivery status."));
      } finally { polling = false; }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [idsDelivery?.id, idsDelivery?.status, idsDelivery?.completed]);

  useEffect(() => {
    if (location.pathname === "/shine/ids") setTab("ids");
    else setTab((t) => (t === "banners" ? t : "leads"));
  }, [location.pathname]);

  const statusCounts = useMemo(() => new Map((leadPage.stageCounts || []).map((x) => [x.stage, x.count])), [leadPage.stageCounts]);
  const visibleIds = useMemo(() => (idsData.files || []).filter((file) => {
    const query = idsSearch.trim().toLowerCase();
    return !query || String(file.name || "").toLowerCase().includes(query) || String(file.id || "").toLowerCase().includes(query);
  }), [idsData.files, idsSearch]);
  const setNewField = (key, value) => setNewLead((old) => ({ ...old, [key]: value }));
  const setEditorField = (key, value) => setEditor((old) => ({ ...old, [key]: value }));

  const refreshAll = async () => {
    await Promise.all([loadOverview(), loadLeads(), ...(tab === "ids" ? [loadIds(false)] : [])]);
    toast.success("ShineOne data refreshed.");
  };
  const startEdit = (lead) => { setEditor({ ...lead }); setShowAdd(false); };
  const saveLead = async (event) => {
    event.preventDefault();
    if (!editor) return;
    setSaving(true);
    try {
      const result = await api.updateShineCrmLead(editor.id, editor);
      setLeads((old) => old.map((x) => x.id === editor.id ? result.lead : x));
      setEditor(null);
      await Promise.all([loadOverview(), loadLeads()]);
      toast.success("Lead updated.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not update this lead.")); }
    finally { setSaving(false); }
  };
  const addLead = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      await api.addShineCrmLead(newLead);
      setNewLead(EMPTY_LEAD); setShowAdd(false); setPage(1);
      await Promise.all([loadOverview(), loadLeads()]);
      toast.success("Lead added.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not add this lead.")); }
    finally { setSaving(false); }
  };
  const changeStage = async (lead, next) => {
    try {
      const result = await api.updateShineCrmLead(lead.id, { status: next });
      setLeads((old) => old.map((x) => x.id === lead.id ? result.lead : x));
      await loadOverview();
    } catch (e) { toast.error(api.errorMessage(e, "Could not update the stage.")); }
  };
  const toggleArchive = async (lead) => {
    try {
      await api.updateShineCrmLead(lead.id, { archived: !lead.archived });
      await Promise.all([loadLeads(), loadOverview()]);
      toast.success(lead.archived ? "Lead restored." : "Lead archived.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not change the archive status.")); }
  };
  const removeLead = async (lead) => {
    if (!window.confirm("Permanently delete " + (lead.name || lead.phone) + "? This removes the CRM record.")) return;
    try {
      await api.deleteShineCrmLead(lead.id);
      setEditor(null);
      await Promise.all([loadLeads(), loadOverview()]);
      toast.success("Lead deleted.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not delete this lead.")); }
  };
  const openWhatsApp = (lead) => {
    const phone = digits(lead.phone);
    if (!phone) return toast.error("This lead has no valid phone number.");
    const message = "Hi " + (lead.name || "there") + ", thank you for your interest. How can we help you?";
    window.open("https://wa.me/" + phone + "?text=" + encodeURIComponent(message), "_blank", "noopener,noreferrer");
  };
  const markWhatsApp = async (lead) => {
    try {
      const result = await api.updateShineCrmLead(lead.id, { whatsappSent: !lead.whatsappSentAt, whatsappTemplateName: "" });
      setLeads((old) => old.map((x) => x.id === lead.id ? result.lead : x));
      if (editor && editor.id === lead.id) setEditor(result.lead);
      await loadOverview();
      toast.success(lead.whatsappSentAt ? "WhatsApp send mark removed." : "WhatsApp send recorded.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not update WhatsApp history.")); }
  };
  const importFile = async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    setImporting(true);
    try {
      const contacts = csvContacts(await file.text());
      if (!contacts.length) throw new Error("No rows with a phone/mobile column were found.");
      const list = window.prompt("Name this imported list:", file.name.replace(/\.[^.]+$/, "")) || "Imported leads";
      const result = await api.importShineCrmLeads({ contacts, list });
      setPage(1);
      await Promise.all([loadOverview(), loadLeads()]);
      toast.success("Imported " + result.added + "; existing " + result.existing + "; invalid " + result.invalid + ".");
    } catch (e) { toast.error(api.errorMessage(e, "Could not import this CSV.")); }
    finally { setImporting(false); event.target.value = ""; }
  };
  const saveIdsFolder = async (event) => {
    event.preventDefault();
    setIdsSaving(true);
    setIdsError("");
    try {
      const result = await api.saveShineCrmIdsFolder(folderUrl);
      setFolderUrl(result.folderUrl || folderUrl);
      nextPageTokenRef.current = "";
      toast.success("Public Google Drive folder saved.");
      await loadIds(false);
    } catch (e) { setIdsError(api.errorMessage(e, "Could not save the Drive folder URL.")); }
    finally { setIdsSaving(false); }
  };
  const togglePick = (id) => setPickedIds((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const downloadable = visibleIds.filter((f) => !f.isFolder);
  const selectedIdFiles = (idsData.files || []).filter((file) => !file.isFolder && pickedIds.has(file.id));
  const allPicked = downloadable.length > 0 && downloadable.every((f) => pickedIds.has(f.id));
  const pickAll = () => setPickedIds((old) => {
    const next = new Set(old);
    if (allPicked) downloadable.forEach((f) => next.delete(f.id)); else downloadable.forEach((f) => next.add(f.id));
    return next;
  });
  const downloadPicked = async () => {
    const ids = [...pickedIds];
    if (!ids.length) return;
    if (ids.length > 100) { toast.error("Select at most 100 files at a time."); return; }
    setZipping(true);
    const t = toast.info(`Preparing ${ids.length} file${ids.length === 1 ? "" : "s"}… big files take a moment.`, { autoClose: false });
    try {
      const { blob, name } = await api.downloadShineCrmIds(ids);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.success("Downloaded " + name);
      setPickedIds(new Set());
    } catch (e) { toast.error(api.errorMessage(e, "Could not download the selected files.")); }
    finally { toast.dismiss(t); setZipping(false); }
  };
  const copyId = async (id) => {
    try {
      await navigator.clipboard.writeText(String(id));
      toast.success("ID copied.");
    } catch { toast.error("Clipboard permission was blocked. Select and copy the ID manually."); }
  };

  return (
    <main className="shine-crm page">
      {idsSendOpen ? <SendIdsDocuments files={selectedIdFiles} onClose={() => setIdsSendOpen(false)} onQueued={(delivery) => { setIdsDelivery(delivery); setPickedIds(new Set()); toast.info("Queued " + delivery.total + " individual document sends. The tablet will process them one at a time."); }} /> : null}
      {batchOpen ? <SendLeadsBatch leads={Object.values(picked)} onClose={() => setBatchOpen(false)} onDone={(b, w) => { setPicked({}); toast.success(w === "now" ? `Sending ${b.total} leads from the tablet.` : `${b.total} leads scheduled.`); }} /> : null}
      {followUp ? <LeadFollowUp leads={followUp} onClose={() => setFollowUp(null)} onDone={(r, clear) => { if (followUp.length > 1) setPicked({}); void loadLeads(); toast.success(clear ? "Follow-up removed." : `Follow-up set for ${r.done.length} lead${r.done.length === 1 ? "" : "s"}. ShineOne Estate's WhatsApp gets the reminder.${r.failed.length ? ` ${r.failed.length} failed: ${r.failed[0].error}` : ""}`); }} /> : null}
      {shareLead ? <SendLeadWhatsApp lead={shareLead} onClose={() => setShareLead(null)} onSent={(r) => (r.held ? toast.info(`${r.why}: the lead is in the queue and goes to ${r.contact?.name || r.contact?.phone} as soon as the tablet is free.`) : toast.success(`Sent to ${r.contact?.name || r.contact?.phone} from the tablet.`))} /> : null}
      <div className="shell shine-crm__shell">
        <header className="shine-crm__head">
          <div className="shine-crm__heading">
            <Link to={idsOnly ? "/media" : "/media"} className="shine-crm__back">← ShineOne Estate Manager</Link>
            <p className="eyebrow">ShineOne Estate</p>
            <h1>{idsOnly ? "IDs" : "Leads"}</h1>
            <p className="shine-crm__lede">{idsOnly ? "Browse file IDs from your public Google Drive folder." : "Manage ShineOne Estate enquiries and follow-ups."}</p>
          </div>
          <button className="btn btn--ghost btn--sm" type="button" onClick={refreshAll}>Refresh</button>
        </header>

        {error && <p className="shine-crm__error">{error}</p>}
        {!idsOnly && (
        <section id="shine-crm-summary" className="shine-crm__stats">
          <div className="card"><span>Total leads</span><strong>{summary ? summary.total : "—"}</strong><small>{summary ? summary.active + " active · " + summary.archived + " archived" : "Loading"}</small></div>
          <div className="card"><span>Active leads</span><strong>{summary ? summary.active : "—"}</strong><small>Not archived</small></div>
          <div className="card"><span>WhatsApp marked sent</span><strong>{leadPage.whatsappSent}</strong><small>Recorded in lead history</small></div>
        </section>
        )}

        {!idsOnly && <nav id="shine-crm-navigation" className="shine-crm__tabs" aria-label="ShineOne Estate sections">
          <button type="button" className={tab === "leads" ? "is-active" : ""} onClick={() => setTab("leads")}>Leads</button>
          <button type="button" className={tab === "banners" ? "is-active" : ""} onClick={() => setTab("banners")}>By ad banner</button>
        </nav>}
        {!idsOnly && tab === "banners" && <LeadBanners />}

        {!idsOnly && tab === "leads" && (
          <>
            <section className="shine-crm__toolbar card">
              <input className="input" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search name, phone, notes, requirement…" />
              <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
                <option value="all">All stages</option>
                {(meta.statusSuggestions || []).map((stage) => <option key={stage} value={stage}>{stage}</option>)}
              </select>
              <select className="input" value={origin} onChange={(e) => { setOrigin(e.target.value); setPage(1); }}>
                <option value="all">All lists</option>
                {origins.map((x) => <option key={x.name} value={x.name}>{x.name} ({x.count})</option>)}
              </select>
              <select className="input" aria-label="Which ad the lead came from" value={ad} onChange={(e) => { setAd(e.target.value); setPage(1); }}>
                <option value="all">All ads and lists</option>
                <option value="ads">From any ad ({ads.reduce((n, x) => n + x.count, 0)})</option>
                {ads.map((x) => <option key={x.name} value={x.name}>Ad: {x.name} ({x.count})</option>)}
                <option value="none">Not from an ad</option>
              </select>
              <button type="button" className={"btn btn--sm " + (archived ? "btn--primary" : "btn--ghost")} onClick={() => { setArchived((x) => !x); setPage(1); }}>{archived ? "Showing archived" : "Archived leads"}</button>
            </section>
            <section id="shine-crm-stage-filters" className="shine-crm__stagebar">
              <button type="button" className={status === "all" ? "is-active" : ""} onClick={() => { setStatus("all"); setPage(1); }}>All <b>{archived ? summary?.archived ?? 0 : summary?.active ?? 0}</b></button>
              {(meta.statusSuggestions || []).map((stage) => (
                <button type="button" key={stage} className={status === stage ? "is-active" : ""} onClick={() => { setStatus(stage); setPage(1); }}>{stage} <b>{statusCounts.get(stage) || 0}</b></button>
              ))}
            </section>
            <div className="shine-crm__actions">
              <button className="btn btn--primary btn--sm" type="button" onClick={() => { setShowAdd((x) => !x); setEditor(null); }}>+ Add lead</button>
              <label className={"btn btn--ghost btn--sm " + (importing ? "is-disabled" : "")}>
                {importing ? "Importing CSV…" : "Import CSV"}
                <input type="file" accept=".csv,text/csv" hidden disabled={importing} onChange={importFile} />
              </label>
              <span>{leadPage.total} leads · Page {leadPage.page} of {leadPage.totalPages}</span>
            </div>

            {showAdd && (
              <form id="shine-crm-add-lead" className="card shine-crm__form" onSubmit={addLead}>
                <div className="shine-crm__form-head"><h2>Add a lead</h2><button type="button" className="btn btn--ghost btn--sm" onClick={() => setShowAdd(false)}>Close</button></div>
                <div className="shine-crm__form-grid">
                  <Field label="Name" value={newLead.name} onChange={(v) => setNewField("name", v)} placeholder="Lead name" />
                  <Field label="Mobile" type="tel" required value={newLead.phone} onChange={(v) => setNewField("phone", v)} placeholder="10-digit mobile" />
                  <Field label="Email" value={newLead.email} onChange={(v) => setNewField("email", v)} />
                  <Field label="Category" value={newLead.category} onChange={(v) => setNewField("category", v)} placeholder="Construction / Sale / Interior" />
                  <label className="shine-crm__field"><span>Stage</span><select value={newLead.status} onChange={(e) => setNewField("status", e.target.value)}>{(meta.statusSuggestions || []).map((x) => <option key={x}>{x}</option>)}</select></label>
                  <Field label="List / origin" value={newLead.origin} onChange={(v) => setNewField("origin", v)} placeholder="Meta Sheet, Calling Data…" />
                  <Field label="Requirement" value={newLead.requirement} onChange={(v) => setNewField("requirement", v)} />
                  <Field label="Budget" value={newLead.budget} onChange={(v) => setNewField("budget", v)} />
                  <Field label="Address" value={newLead.address} onChange={(v) => setNewField("address", v)} />
                  <Field label="Farukh Nagar plot" value={newLead.plotInFarukhNagar} onChange={(v) => setNewField("plotInFarukhNagar", v)} />
                  <Field label="Notes" multiline value={newLead.notes} onChange={(v) => setNewField("notes", v)} />
                  <Field label="Additional info" multiline value={newLead.info} onChange={(v) => setNewField("info", v)} />
                </div>
                <div className="shine-crm__form-actions"><button className="btn btn--primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save lead"}</button></div>
              </form>
            )}

            {editor && (
              <form id="shine-crm-edit-lead" className="card shine-crm__form" onSubmit={saveLead}>
                <div className="shine-crm__form-head"><div><p className="eyebrow">Edit lead</p><h2>{editor.name || editor.phone}</h2></div><button type="button" className="btn btn--ghost btn--sm" onClick={() => setEditor(null)}>Close</button></div>
                <div className="shine-crm__form-grid">
                  <Field label="Name" value={editor.name} onChange={(v) => setEditorField("name", v)} />
                  <Field label="Mobile" type="tel" value={editor.phone} onChange={(v) => setEditorField("phone", v)} />
                  <Field label="Email" value={editor.email} onChange={(v) => setEditorField("email", v)} />
                  <Field label="Category" value={editor.category} onChange={(v) => setEditorField("category", v)} />
                  <label className="shine-crm__field"><span>Stage</span><select value={editor.status || "New"} onChange={(e) => setEditorField("status", e.target.value)}>{(meta.statusSuggestions || []).map((x) => <option key={x}>{x}</option>)}{editor.status && !meta.statusSuggestions.includes(editor.status) && <option>{editor.status}</option>}</select></label>
                  <Field label="Requirement" value={editor.requirement} onChange={(v) => setEditorField("requirement", v)} />
                  <Field label="Budget" value={editor.budget} onChange={(v) => setEditorField("budget", v)} />
                  <Field label="Address" value={editor.address} onChange={(v) => setEditorField("address", v)} />
                  <Field label="Farukh Nagar plot" value={editor.plotInFarukhNagar} onChange={(v) => setEditorField("plotInFarukhNagar", v)} />
                  <Field label="Notes / follow-up history" multiline value={editor.notes} onChange={(v) => setEditorField("notes", v)} />
                  <Field label="Additional info" multiline value={editor.info} onChange={(v) => setEditorField("info", v)} />
                </div>
                <div className="shine-crm__history">
                  <div><strong>Added</strong><span>{when(editor.createdAt)}</span></div>
                  <div><strong>Last stage change</strong><span>{when(editor.statusUpdatedAt)}</span></div>
                  <div><strong>Last edited</strong><span>{editor.updatedByName || "—"} · {when(editor.editedAt)}</span></div>
                  <div><strong>WhatsApp status</strong><span>{editor.whatsappSentAt ? "Marked sent · " + when(editor.whatsappSentAt) : "Not marked sent"}</span></div>
                  <div><strong>SMS status</strong><span>{editor.smsState || "Not sent"}{editor.smsError ? " · " + editor.smsError : ""}</span></div>
                </div>
                {editor.whatsappHistory?.length > 0 && <div className="shine-crm__history-list"><strong>WhatsApp history</strong>{editor.whatsappHistory.slice().reverse().map((x, i) => <p key={i}>{when(x.at)} · {x.templateName || "Message"} · {x.byName || "—"}</p>)}</div>}
                {editor.smsHistory?.length > 0 && <div className="shine-crm__history-list"><strong>SMS history</strong>{editor.smsHistory.slice().reverse().map((x, i) => <p key={i}>{when(x.at)} · {x.sheet || "Sheet"} · {x.status || "—"} · {x.deviceName || "—"}</p>)}</div>}
                <div className="shine-crm__form-actions">
                  <button className="btn btn--primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save changes"}</button>
                  <button className="btn btn--ghost" type="button" onClick={() => void toggleArchive(editor)}>{editor.archived ? "Restore lead" : "Archive lead"}</button>
                  <button className="btn btn--danger" type="button" onClick={() => void removeLead(editor)}>Delete lead</button>
                </div>
              </form>
            )}

            {loading ? <div className="card shine-crm__empty">Loading leads…</div> : leads.length === 0 ? <div className="card shine-crm__empty">No leads match these filters.</div> : (
              <section id="shine-crm-lead-list" className="shine-crm__lead-list">
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={leads.length > 0 && leads.every((l) => picked[l.id])} onChange={(e) => setPicked((p) => { const n = { ...p }; for (const l of leads) { if (e.target.checked) n[l.id] = l; else delete n[l.id]; } return n; })} />Select this page</label>
                  {Object.keys(picked).length > 0 && <><span>{Object.keys(picked).length} selected</span><button className="btn btn--primary btn--sm" type="button" disabled={Object.keys(picked).length < 2} onClick={() => setBatchOpen(true)} title={Object.keys(picked).length < 2 ? "Pick two or more leads to send together" : ""}>Send / schedule selected</button><button className="btn btn--ghost btn--sm" type="button" onClick={() => { const ls = Object.values(picked).slice(0, 10); navigate(`/reminders?lead=${ls.map((l) => l.id || l._id).join(",")}&leadName=${encodeURIComponent(ls.map((l) => (l.name || "").replace(/\|/g, " ")).join("|"))}`); }}>Remind selected</button><button className="btn btn--ghost btn--sm" type="button" onClick={() => setFollowUp(Object.values(picked).slice(0, 100))}>Follow up selected</button><button className="btn btn--ghost btn--sm" type="button" onClick={() => setPicked({})}>Clear</button></>}
                </div>
                {leads.map((lead, i) => (
                  <article className={"card card--hover shine-crm__lead" + (isFreshNew(lead) ? " shine-crm__lead--new" : "")} key={lead.id} style={{ "--i": Math.min(i, 12) }}>
                    <div className="shine-crm__lead-main">
                      <div className="shine-crm__lead-title"><input type="checkbox" aria-label={"Select " + (lead.name || lead.phone)} checked={!!picked[lead.id]} onChange={(e) => setPicked((p) => { const n = { ...p }; if (e.target.checked) n[lead.id] = lead; else delete n[lead.id]; return n; })} />{isFreshNew(lead) && <span className="shine-crm__new-badge">NEW</span>}<strong>{lead.name || "Unnamed lead"}</strong><span>{lead.phone}</span></div>
                      <div className="shine-crm__lead-meta">
                        {lead.category && <span>{lead.category}</span>}
                        {lead.origin && <span>{lead.origin}</span>}
                        {lead.ad && <span><strong>Ad: {lead.ad}</strong>{lead.adBanner ? ` (${lead.adBanner})` : ""}</span>}
                        {lead.requirement && <span>{lead.requirement}</span>}
                        <span>Added {when(lead.createdAt)}</span>
                      </div>
                      {lead.notes && <p className="shine-crm__notes">{lead.notes}</p>}
                      <div className="shine-crm__lead-status">
                        <select aria-label={"Stage for " + (lead.name || lead.phone)} value={lead.status || "New"} onChange={(e) => changeStage(lead, e.target.value)}>
                          {(meta.statusSuggestions || []).map((x) => <option key={x}>{x}</option>)}
                          {lead.status && !meta.statusSuggestions.includes(lead.status) && <option>{lead.status}</option>}
                        </select>
                        {lead.whatsappSentAt ? <span className="shine-crm__sent">WhatsApp sent · {when(lead.whatsappSentAt)}</span> : <span className="shine-crm__pending">WhatsApp not marked sent</span>}
                        {lead.smsState && <span className={"shine-crm__sms shine-crm__sms--" + lead.smsState}>SMS {lead.smsState}</span>}
                      </div>
                    </div>
                    <div className="shine-crm__lead-actions">
                      <a className="btn btn--ghost btn--sm" href={"tel:" + lead.phone}>Call</a>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => openWhatsApp(lead)}>WhatsApp</button>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => setShareLead(lead)} title="The home tablet sends this lead's details on WhatsApp to a person you choose">Send lead</button>
                      <Link className="btn btn--ghost btn--sm" to={`/reminders?lead=${encodeURIComponent(lead.id)}&leadName=${encodeURIComponent(lead.name || "")}`} title="A reminder about this lead, once or every few days, from normal WhatsApp">Remind</Link>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => setFollowUp([lead])} title="A date and time to call back: ShineOne Estate's WhatsApp gets a reminder then">{lead.followUpAt ? `Follow up · ${new Date(lead.followUpAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : "Follow up"}</button>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => void markWhatsApp(lead)}>{lead.whatsappSentAt ? "Undo sent" : "Mark sent"}</button>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => startEdit(lead)}>Details / edit</button>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => void toggleArchive(lead)}>{archived ? "Restore" : "Archive"}</button>
                    </div>
                  </article>
                ))}
              </section>
            )}
            {leadPage.totalPages > 1 && <div className="shine-crm__pagination"><button className="btn btn--ghost btn--sm" disabled={page <= 1} onClick={() => setPage((x) => x - 1)}>Previous</button><span>Page {page} of {leadPage.totalPages}</span><button className="btn btn--ghost btn--sm" disabled={page >= leadPage.totalPages} onClick={() => setPage((x) => x + 1)}>Next</button></div>}
            {smsOverview.length > 0 && <section id="shine-crm-sms-summary" className="shine-crm__sms-section"><h3>SMS delivery summary</h3><div className="shine-crm__sms-grid">{smsOverview.map((x) => <div className="card" key={x.name}><strong>{x.name}</strong><span>Sent {x.sent} · Failed {x.failed} · Remaining {x.left}</span></div>)}</div></section>}
          </>
        )}

        {idsOnly && tab === "ids" && (
          <section id="shine-ids-documents" className="shine-crm__ids-section">
            <div className="shine-crm__section-head"><div><h2>Google Drive IDs</h2><p>Select files to send from your Hub tablet to saved Stashr people, or download them here.</p></div><span>{idsData.files.length} loaded IDs</span></div>
            <form id="shine-ids-folder-settings" className="card shine-crm__ids-config" onSubmit={saveIdsFolder}>
              <label className="shine-crm__field">
                <span>Public Google Drive folder URL</span>
                <input type="url" value={folderUrl} onChange={(e) => setFolderUrl(e.target.value)} placeholder="https://drive.google.com/drive/folders/…" required />
              </label>
              <div className="shine-crm__ids-config-actions">
                <button className="btn btn--primary btn--sm" type="submit" disabled={idsSaving}>{idsSaving ? "Saving…" : "Save folder"}</button>
                <button className="btn btn--ghost btn--sm" type="button" onClick={() => void loadIds(false)} disabled={idsLoading}>Refresh IDs</button>
                {idsData.folderUrl && <a className="btn btn--ghost btn--sm" href={idsData.folderUrl} target="_blank" rel="noreferrer">Open folder</a>}
              </div>
            </form>
            <p className="shine-crm__notice">The folder must be shared as “Anyone with the link · Viewer”. No Google account sign-in is used here.</p>
            {idsError && <p className="shine-crm__error">{idsError}</p>}
            {!idsData.configured && <div className="card shine-crm__empty">Paste your public Google Drive folder link above to load its IDs.</div>}
            {idsLoading && <div className="card shine-crm__empty">Loading Drive IDs…</div>}
            {idsData.configured && !idsLoading && (
              <>
                <div id="shine-ids-toolbar" className="shine-crm__toolbar card">
                  <input className="input" value={idsSearch} onChange={(e) => setIdsSearch(e.target.value)} placeholder="Search file name or ID…" />
                  <span>{visibleIds.length} of {idsData.files.length} visible</span>
                  <label className="shine-crm__pick-all"><input type="checkbox" checked={allPicked} onChange={pickAll} disabled={!downloadable.length} /> Select all</label>
                  <button className="btn btn--primary btn--sm" type="button" onClick={() => setIdsSendOpen(true)} disabled={!selectedIdFiles.length || zipping}>
                    {selectedIdFiles.length ? `Send selected (${selectedIdFiles.length})` : "Send selected"}
                  </button>
                  <button className="btn btn--ghost btn--sm" type="button" onClick={() => void downloadPicked()} disabled={!pickedIds.size || zipping}>
                    {zipping ? "Downloading…" : pickedIds.size ? `Download selected (${pickedIds.size})` : "Download selected"}
                  </button>
                  {pickedIds.size > 0 && !zipping && <button className="btn btn--ghost btn--sm" type="button" onClick={() => setPickedIds(new Set())}>Clear</button>}
                </div>
                {idsDelivery ? (
                  <section id="shine-ids-delivery" className="shine-crm__delivery card" aria-live="polite">
                    <div className="shine-crm__delivery-head">
                      <div><strong>Tablet document delivery</strong><small>{idsDelivery.sent} sent · {idsDelivery.failed} failed · {idsDelivery.pending + idsDelivery.queued} waiting</small></div>
                      <span className={"shine-crm__delivery-status is-" + idsDelivery.status}>{idsDelivery.status === "completed" ? "Complete" : idsDelivery.status === "completed_with_errors" ? "Completed with errors" : idsDelivery.status === "failed" ? "Failed" : idsDelivery.status === "sending" ? "Sending" : "Queued"}</span>
                    </div>
                    <div className="shine-crm__delivery-track"><span style={{ width: (idsDelivery.total ? Math.round(((idsDelivery.sent + idsDelivery.failed) / idsDelivery.total) * 100) : 0) + "%" }} /></div>
                    <div className="shine-crm__delivery-list">
                      {(idsDelivery.items || []).slice(0, 8).map((item) => (
                        <div className="shine-crm__delivery-item" key={item.id}>
                          <span className={"shine-crm__delivery-dot is-" + item.status} />
                          <span><strong>{item.fileName}</strong><small>{item.contactName || item.phone} · {item.phone}</small>{item.result && item.status === "failed" ? <em>{item.result}</em> : null}</span>
                          <b>{item.status === "sent" ? "Sent" : item.status === "failed" ? "Failed" : item.status === "queued" ? "On tablet" : "Waiting"}</b>
                        </div>
                      ))}
                      {(idsDelivery.items || []).length > 8 ? <small className="shine-crm__delivery-more">+{idsDelivery.items.length - 8} more file/person sends</small> : null}
                    </div>
                  </section>
                ) : null}
                <div className="shine-crm__ids-list">
                  {visibleIds.map((file) => (
                    <article className={"card shine-crm__id-row" + (pickedIds.has(file.id) ? " is-picked" : "")} key={file.id}>
                      <div className="shine-crm__id-file">
                        <label className="shine-crm__pick" title={file.isFolder ? "Folders cannot be downloaded here" : "Select"}>
                          <input type="checkbox" checked={pickedIds.has(file.id)} onChange={() => togglePick(file.id)} disabled={file.isFolder} aria-label={"Select " + file.name} />
                        </label>
                        <strong>{file.name}</strong>
                        <small>{file.isFolder ? "Folder" : (file.mimeType || "File")} {file.modifiedTime ? "· Modified " + when(file.modifiedTime) : file.modifiedText ? "· Modified " + file.modifiedText : ""} {fileSize(file.size) ? "· " + fileSize(file.size) : ""}</small>
                      </div>
                      <code className="shine-crm__id-value">{file.id}</code>
                      <div className="shine-crm__id-actions">
                        <button className="btn btn--ghost btn--sm" type="button" onClick={() => void copyId(file.id)}>Copy ID</button>
                        <a className="btn btn--primary btn--sm" href={file.webViewLink} target="_blank" rel="noreferrer">Open</a>
                      </div>
                    </article>
                  ))}
                  {!visibleIds.length && <div className="card shine-crm__empty">{idsData.files.length ? "No IDs match your search." : "This folder is empty or its items are not public."}</div>}
                </div>
                {idsData.nextPageToken && <div className="shine-crm__pagination"><button className="btn btn--ghost" type="button" onClick={() => void loadIds(true)} disabled={idsLoading}>Load more IDs</button></div>}
              </>
            )}
          </section>
        )}
      </div>
    </main>
  );
}

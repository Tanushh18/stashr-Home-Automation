import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "react-toastify";
import * as api from "../../api/client";
import "./ShineCrm.css";

const EMPTY_LEAD = {
  name: "", phone: "", email: "", category: "", status: "New", requirement: "",
  address: "", budget: "", plotInFarukhNagar: "", notes: "", info: "", origin: ""
};
const EMPTY_TEMPLATE = { name: "", text: "", imageUrl: "", sheets: "" };
const when = (value) => value ? new Date(value).toLocaleString() : "—";
const digits = (value) => String(value || "").replace(/\D/g, "");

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

export default function ShineCrm() {
  const [tab, setTab] = useState("leads");
  const [meta, setMeta] = useState({ statusSuggestions: ["New", "Called — no answer", "Interested", "Site visit planned", "Follow-up", "Quotation sent", "Not interested", "Converted"] });
  const [summary, setSummary] = useState(null);
  const [origins, setOrigins] = useState([]);
  const [sources, setSources] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [leads, setLeads] = useState([]);
  const [leadPage, setLeadPage] = useState({ page: 1, totalPages: 1, total: 0, whatsappSent: 0, stageCounts: [] });
  const [documents, setDocuments] = useState([]);
  const [docPage, setDocPage] = useState({ page: 1, totalPages: 1, total: 0 });
  const [search, setSearch] = useState("");
  const [docSearch, setDocSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [origin, setOrigin] = useState("all");
  const [sourceId] = useState("all");
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState(null);
  const [saving, setSaving] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [newLead, setNewLead] = useState(EMPTY_LEAD);
  const [newDocument, setNewDocument] = useState({ title: "", url: "", fileName: "" });
  const [newTemplate, setNewTemplate] = useState(EMPTY_TEMPLATE);
  const [templateEdit, setTemplateEdit] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState("");
  const [smsOverview, setSmsOverview] = useState([]);
  const [importing, setImporting] = useState(false);

  const loadOverview = useCallback(async () => {
    try {
      const [m, s, o, src, tpl, sms] = await Promise.all([
        api.getShineCrmMeta(), api.getShineCrmSummary(), api.getShineCrmOrigins(),
        api.getShineCrmSources(), api.getShineCrmTemplates(), api.getShineCrmSmsSummary()
      ]);
      setMeta(m); setSummary(s); setOrigins(o.origins || []); setSources(src.sources || []);
      setTemplates(tpl.templates || []); setSmsOverview(sms.sheets || []);
    } catch (e) {
      setError(api.errorMessage(e, "Could not load ShineOne CRM data."));
    }
  }, []);

  const loadLeads = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.getShineCrmLeads({
        page, limit: 10, search, status, origin, sourceId, archived
      });
      setLeads(result.leads || []);
      setLeadPage({ page: result.page || 1, totalPages: result.totalPages || 1, total: result.total || 0, whatsappSent: result.whatsappSent || 0, stageCounts: result.stageCounts || [] });
      setError("");
    } catch (e) {
      setError(api.errorMessage(e, "Could not load leads."));
    } finally {
      setLoading(false);
    }
  }, [page, search, status, origin, sourceId, archived]);

  const loadDocuments = useCallback(async () => {
    try {
      const result = await api.getShineCrmDocuments({ page: 1, limit: 50, search: docSearch });
      setDocuments(result.documents || []);
      setDocPage({ page: result.page || 1, totalPages: result.totalPages || 1, total: result.total || 0 });
    } catch (e) {
      setError(api.errorMessage(e, "Could not load documents."));
    }
  }, [docSearch]);

  const refreshAll = async () => {
    await Promise.all([loadOverview(), loadLeads(), loadDocuments()]);
    toast.success("ShineOne data refreshed.");
  };

  useEffect(() => { void loadOverview(); void loadDocuments(); }, [loadOverview, loadDocuments]);
  useEffect(() => {
    const timer = setTimeout(() => { void loadLeads(); }, 250);
    return () => clearTimeout(timer);
  }, [loadLeads]);

  const statusCounts = useMemo(() => new Map((leadPage.stageCounts || []).map((x) => [x.stage, x.count])), [leadPage.stageCounts]);
  const setNewField = (key, value) => setNewLead((old) => ({ ...old, [key]: value }));
  const setEditorField = (key, value) => setEditor((old) => ({ ...old, [key]: value }));

  const startEdit = (lead) => {
    setEditor({ ...lead });
    setShowAdd(false);
  };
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
    } catch (e) {
      toast.error(api.errorMessage(e, "Could not update this lead."));
    } finally { setSaving(false); }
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
    const template = templates.find((x) => x.id === selectedTemplate);
    const message = (template?.text || "Hi {name}, thank you for your interest. How can we help you?").replace(/\{name\}/gi, lead.name || "there");
    const phone = digits(lead.phone);
    if (!phone) return toast.error("This lead has no valid phone number.");
    window.open("https://wa.me/" + phone + "?text=" + encodeURIComponent(message), "_blank", "noopener,noreferrer");
  };

  const markWhatsApp = async (lead) => {
    try {
      const result = await api.updateShineCrmLead(lead.id, {
        whatsappSent: !lead.whatsappSentAt,
        whatsappTemplateId: selectedTemplate || undefined,
        whatsappTemplateName: (templates.find((x) => x.id === selectedTemplate) || {}).name || ""
      });
      setLeads((old) => old.map((x) => x.id === lead.id ? result.lead : x));
      if (editor?.id === lead.id) setEditor(result.lead);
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
      await Promise.all([loadOverview(), loadLeads()]);
      toast.success("Imported " + result.added + "; existing " + result.existing + "; invalid " + result.invalid + ".");
    } catch (e) { toast.error(api.errorMessage(e, "Could not import this CSV.")); }
    finally { setImporting(false); event.target.value = ""; }
  };

  const addDocument = async (event) => {
    event.preventDefault();
    try {
      await api.addShineCrmDocument(newDocument);
      setNewDocument({ title: "", url: "", fileName: "" });
      await Promise.all([loadDocuments(), loadOverview()]);
      toast.success("Document link added.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not add this document.")); }
  };
  const removeDocument = async (doc) => {
    if (!window.confirm("Remove this document from the ShineOne library? The external file will not be deleted.")) return;
    try {
      await api.deleteShineCrmDocument(doc.id);
      await Promise.all([loadDocuments(), loadOverview()]);
      toast.success("Document entry removed. Original file is untouched.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not remove this document.")); }
  };

  const saveTemplate = async (event) => {
    event.preventDefault();
    try {
      const payload = { name: newTemplate.name, text: newTemplate.text, imageUrl: newTemplate.imageUrl, sheets: newTemplate.sheets.split(",").map((x) => x.trim()).filter(Boolean) };
      if (templateEdit) await api.updateShineCrmTemplate(templateEdit, payload);
      else await api.addShineCrmTemplate(payload);
      setNewTemplate(EMPTY_TEMPLATE); setTemplateEdit("");
      const result = await api.getShineCrmTemplates();
      setTemplates(result.templates || []);
      await loadOverview();
      toast.success(templateEdit ? "Template updated." : "Template added.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not save this template.")); }
  };
  const editTemplate = (template) => {
    setTemplateEdit(template.id);
    setNewTemplate({ name: template.name, text: template.text, imageUrl: template.imageUrl, sheets: (template.sheets || []).join(", ") });
  };
  const removeTemplate = async (template) => {
    if (!window.confirm("Delete template " + template.name + "?")) return;
    try {
      await api.deleteShineCrmTemplate(template.id);
      setTemplates((old) => old.filter((x) => x.id !== template.id));
      await loadOverview();
      toast.success("Template deleted.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not delete template.")); }
  };

  const updateSource = async (source, patch) => {
    try {
      await api.updateShineCrmSource(source.id, patch);
      const result = await api.getShineCrmSources();
      setSources(result.sources || []);
      await loadOverview();
      toast.success("Source updated.");
    } catch (e) { toast.error(api.errorMessage(e, "Could not update this source.")); }
  };
  const renameSource = async (source) => {
    const label = window.prompt("New name for this source/list:", source.label || "");
    if (!label || label.trim() === (source.label || "")) return;
    await updateSource(source, { label: label.trim() });
  };
  const deleteSource = async (source) => {
    if (!window.confirm("Remove source " + (source.label || source.sheetId) + "? Leads remain in the CRM; only this source link is removed.")) return;
    try {
      await api.deleteShineCrmSource(source.id);
      const result = await api.getShineCrmSources();
      setSources(result.sources || []);
      await Promise.all([loadOverview(), loadLeads()]);
    } catch (e) { toast.error(api.errorMessage(e, "Could not remove this source.")); }
  };

  return (
    <main className="shine-crm page">
      <div className="shell">
        <header className="shine-crm__head">
          <div>
            <Link to="/media" className="shine-crm__back">← ShineOne Estate Manager</Link>
            <p className="eyebrow">ShineOne Estate</p>
            <h1>Leads & documents</h1>
            <p className="shine-crm__lede">The CRM and shared document library moved from Tasks into Stashr.</p>
          </div>
          <button className="btn btn--ghost btn--sm" type="button" onClick={refreshAll}>Refresh data</button>
        </header>

        {error && <p className="shine-crm__error">{error}</p>}

        <section className="shine-crm__stats">
          <div className="card"><span>Total leads</span><strong>{summary ? summary.total : "—"}</strong><small>{summary ? summary.active + " active · " + summary.archived + " archived" : "Loading"}</small></div>
          <div className="card"><span>WhatsApp marked sent</span><strong>{leadPage.whatsappSent}</strong><small>Send actions recorded in lead history</small></div>
          <div className="card"><span>Shared documents</span><strong>{summary ? summary.documents : "—"}</strong><small>Cloudinary files and Drive links</small></div>
          <div className="card"><span>Message templates</span><strong>{summary ? summary.templates : "—"}</strong><small>Reusable WhatsApp messages</small></div>
        </section>

        <nav className="shine-crm__tabs" aria-label="ShineOne CRM sections">
          {[
            ["leads", "Leads"], ["documents", "Documents"], ["templates", "WhatsApp templates"], ["sources", "Lead sources"]
          ].map(([key, label]) => <button type="button" key={key} className={tab === key ? "is-active" : ""} onClick={() => setTab(key)}>{label}</button>)}
        </nav>

        {tab === "leads" && (
          <>
            <section className="shine-crm__toolbar card">
              <input className="input" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search name, phone, notes, requirement…" />
              <select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
                <option value="all">All stages</option>
                {(meta.statusSuggestions || []).map((stage) => <option key={stage} value={stage}>{stage}</option>)}
              </select>
              <select className="input" value={origin} onChange={(e) => { setOrigin(e.target.value); setPage(1); }}>
                <option value="all">All lists / sources</option>
                {origins.map((x) => <option key={x.name} value={x.name}>{x.name} ({x.count})</option>)}
              </select>
              <select className="input" aria-label="WhatsApp template" value={selectedTemplate} onChange={(e) => setSelectedTemplate(e.target.value)}>
                <option value="">Default WhatsApp message</option>
                {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
              <button type="button" className={"btn btn--sm " + (archived ? "btn--primary" : "btn--ghost")} onClick={() => { setArchived((x) => !x); setPage(1); }}>{archived ? "Showing archived" : "Archived leads"}</button>
            </section>

            <section className="shine-crm__stagebar">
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
              <form className="card shine-crm__form" onSubmit={addLead}>
                <div className="shine-crm__form-head"><h2>Add a lead</h2><button type="button" className="btn btn--ghost btn--sm" onClick={() => setShowAdd(false)}>Close</button></div>
                <div className="shine-crm__form-grid">
                  <Field label="Name" value={newLead.name} onChange={(v) => setNewField("name", v)} placeholder="Lead name" />
                  <Field label="Mobile" type="tel" required value={newLead.phone} onChange={(v) => setNewField("phone", v)} placeholder="10-digit mobile" />
                  <Field label="Email" value={newLead.email} onChange={(v) => setNewField("email", v)} />
                  <Field label="Category" value={newLead.category} onChange={(v) => setNewField("category", v)} placeholder="Construction / Sale / Interior" />
                  <label className="shine-crm__field"><span>Stage</span><select value={newLead.status} onChange={(e) => setNewField("status", e.target.value)}>{meta.statusSuggestions.map((x) => <option key={x}>{x}</option>)}</select></label>
                  <Field label="List / origin" value={newLead.origin} onChange={(v) => setNewField("origin", v)} placeholder="Meta Sheet, Calling Data…" />
                  <Field label="Requirement" value={newLead.requirement} onChange={(v) => setNewField("requirement", v)} />
                  <Field label="Budget" value={newLead.budget} onChange={(v) => setNewField("budget", v)} />
                  <Field label="Address" value={newLead.address} onChange={(v) => setNewField("address", v)} />
                  <Field label="Farukh Nagar plot" value={newLead.plotInFarukhNagar} onChange={(v) => setNewField("plotInFarukhNagar", v)} />
                  <Field label="Notes" multiline value={newLead.notes} onChange={(v) => setNewField("notes", v)} />
                  <Field label="Additional info" multiline value={newLead.info} onChange={(v) => setNewField("info", v)} />
                </div>
                <button className="btn btn--primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save lead"}</button>
              </form>
            )}

            {editor && (
              <form className="card shine-crm__form shine-crm__editor" onSubmit={saveLead}>
                <div className="shine-crm__form-head"><div><p className="eyebrow">Edit lead</p><h2>{editor.name || editor.phone}</h2></div><button type="button" className="btn btn--ghost btn--sm" onClick={() => setEditor(null)}>Close</button></div>
                <div className="shine-crm__form-grid">
                  <Field label="Name" value={editor.name} onChange={(v) => setEditorField("name", v)} />
                  <Field label="Mobile" type="tel" value={editor.phone} onChange={(v) => setEditorField("phone", v)} />
                  <Field label="Email" value={editor.email} onChange={(v) => setEditorField("email", v)} />
                  <Field label="Category" value={editor.category} onChange={(v) => setEditorField("category", v)} />
                  <label className="shine-crm__field"><span>Stage</span><select value={editor.status || "New"} onChange={(e) => setEditorField("status", e.target.value)}>{meta.statusSuggestions.map((x) => <option key={x}>{x}</option>)}{editor.status && !meta.statusSuggestions.includes(editor.status) && <option>{editor.status}</option>}</select></label>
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
              <section className="shine-crm__lead-list">
                {leads.map((lead) => (
                  <article className="card shine-crm__lead" key={lead.id}>
                    <div className="shine-crm__lead-main">
                      <div className="shine-crm__lead-title">
                        <strong>{lead.name || "Unnamed lead"}</strong>
                        <span>{lead.phone}</span>
                      </div>
                      <div className="shine-crm__lead-meta">
                        {lead.category && <span>{lead.category}</span>}
                        {lead.origin && <span>{lead.origin}</span>}
                        {lead.requirement && <span>{lead.requirement}</span>}
                        <span>Added {when(lead.createdAt)}</span>
                      </div>
                      {lead.notes && <p className="shine-crm__notes">{lead.notes}</p>}
                      <div className="shine-crm__lead-status">
                        <select aria-label={"Stage for " + (lead.name || lead.phone)} value={lead.status || "New"} onChange={(e) => changeStage(lead, e.target.value)}>
                          {meta.statusSuggestions.map((x) => <option key={x}>{x}</option>)}
                          {lead.status && !meta.statusSuggestions.includes(lead.status) && <option>{lead.status}</option>}
                        </select>
                        {lead.whatsappSentAt ? <span className="shine-crm__sent">WhatsApp sent · {when(lead.whatsappSentAt)}</span> : <span className="shine-crm__pending">WhatsApp not marked sent</span>}
                        {lead.smsState && <span className={"shine-crm__sms shine-crm__sms--" + lead.smsState}>{ "SMS " + lead.smsState }</span>}
                      </div>
                    </div>
                    <div className="shine-crm__lead-actions">
                      <a className="btn btn--ghost btn--sm" href={"tel:" + lead.phone}>Call</a>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => openWhatsApp(lead)}>WhatsApp</button>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => void markWhatsApp(lead)}>{lead.whatsappSentAt ? "Undo sent" : "Mark sent"}</button>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => startEdit(lead)}>Details / edit</button>
                      <button className="btn btn--ghost btn--sm" type="button" onClick={() => void toggleArchive(lead)}>{archived ? "Restore" : "Archive"}</button>
                    </div>
                  </article>
                ))}
              </section>
            )}
            {leadPage.totalPages > 1 && <div className="shine-crm__pagination"><button className="btn btn--ghost btn--sm" disabled={page <= 1} onClick={() => setPage((x) => x - 1)}>Previous</button><span>Page {page} of {leadPage.totalPages}</span><button className="btn btn--ghost btn--sm" disabled={page >= leadPage.totalPages} onClick={() => setPage((x) => x + 1)}>Next</button></div>}
          </>
        )}

        {tab === "documents" && (
          <section className="shine-crm__section">
            <div className="shine-crm__section-head"><div><h2>Shared documents</h2><p>Existing Cloudinary and Google Drive files keep their original links.</p></div><span>{docPage.total} documents</span></div>
            <div className="shine-crm__toolbar card">
              <input className="input" value={docSearch} onChange={(e) => setDocSearch(e.target.value)} placeholder="Search title or file name…" />
            </div>
            <form className="card shine-crm__inline-form" onSubmit={addDocument}>
              <Field label="Document title" value={newDocument.title} onChange={(v) => setNewDocument((x) => ({ ...x, title: v }))} required placeholder="e.g. Construction agreement" />
              <Field label="HTTPS file / Google Drive URL" value={newDocument.url} onChange={(v) => setNewDocument((x) => ({ ...x, url: v }))} required placeholder="https://…" />
              <Field label="File name (optional)" value={newDocument.fileName} onChange={(v) => setNewDocument((x) => ({ ...x, fileName: v }))} />
              <button className="btn btn--primary btn--sm" type="submit">Add link</button>
            </form>
            <div className="shine-crm__documents">
              {documents.map((doc) => (
                <article className="card shine-crm__document" key={doc.id}>
                  <div className="shine-crm__doc-icon">{doc.kind === "link" ? "↗" : "PDF"}</div>
                  <div className="shine-crm__doc-main"><strong>{doc.title}</strong><span>{doc.fileName || (doc.kind === "link" ? "Shared link" : "File")} · {doc.createdByName || "Added in Tasks"} · {when(doc.createdAt)}</span></div>
                  <a className="btn btn--primary btn--sm" href={doc.url} target="_blank" rel="noreferrer">Open</a>
                  <button className="btn btn--ghost btn--sm" type="button" onClick={() => removeDocument(doc)}>Remove</button>
                </article>
              ))}
              {!documents.length && <div className="card shine-crm__empty">No shared documents were found.</div>}
            </div>
          </section>
        )}

        {tab === "templates" && (
          <section className="shine-crm__section">
            <div className="shine-crm__section-head"><div><h2>WhatsApp templates</h2><p>Use a template when opening a lead chat. Mark the lead sent after sending from WhatsApp.</p></div><span>{templates.length} templates</span></div>
            <form className="card shine-crm__template-form" onSubmit={saveTemplate}>
              <div className="shine-crm__form-head"><h3>{templateEdit ? "Edit template" : "Add template"}</h3>{templateEdit && <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setTemplateEdit(""); setNewTemplate(EMPTY_TEMPLATE); }}>Cancel edit</button>}</div>
              <Field label="Template name" value={newTemplate.name} onChange={(v) => setNewTemplate((x) => ({ ...x, name: v }))} required />
              <Field label="Message" value={newTemplate.text} onChange={(v) => setNewTemplate((x) => ({ ...x, text: v }))} multiline placeholder="Hi {name}, …" />
              <Field label="Image URL (optional)" value={newTemplate.imageUrl} onChange={(v) => setNewTemplate((x) => ({ ...x, imageUrl: v }))} placeholder="Existing HTTPS Cloudinary image URL" />
              <Field label="Apply to lists (comma separated)" value={newTemplate.sheets} onChange={(v) => setNewTemplate((x) => ({ ...x, sheets: v }))} placeholder="Meta Sheet, Calling Data" />
              <button className="btn btn--primary btn--sm" type="submit">{templateEdit ? "Save template" : "Create template"}</button>
            </form>
            <div className="shine-crm__template-grid">
              {templates.map((template) => (
                <article className="card shine-crm__template" key={template.id}>
                  <strong>{template.name}</strong>
                  <p>{template.text || "Image-only template"}</p>
                  {template.imageUrl && <a href={template.imageUrl} target="_blank" rel="noreferrer">Open template image</a>}
                  {template.sheets?.length > 0 && <small>Lists: {template.sheets.join(", ")}</small>}
                  <div><button className="btn btn--ghost btn--sm" type="button" onClick={() => editTemplate(template)}>Edit</button><button className="btn btn--ghost btn--sm" type="button" onClick={() => removeTemplate(template)}>Delete</button></div>
                </article>
              ))}
              {!templates.length && <div className="card shine-crm__empty">No WhatsApp templates yet.</div>}
            </div>
          </section>
        )}

        {tab === "sources" && (
          <section className="shine-crm__section">
            <div className="shine-crm__section-head"><div><h2>Lead sources & lists</h2><p>Imported source records and list names are retained with their original IDs.</p></div><span>{sources.length} sources</span></div>
            <div className="shine-crm__sources">
              {sources.map((source) => (
                <article className="card shine-crm__source" key={source.id}>
                  <div><strong>{source.label || source.sheetId}</strong><span>{source.kind} · {source.gid === "all" ? "All tabs" : "Tab " + source.gid}</span><small>{source.lastSyncedAt ? "Last synced " + when(source.lastSyncedAt) : "No sync timestamp"}{source.lastError ? " · " + source.lastError : ""}</small></div>
                  <span className={source.enabled ? "shine-crm__source-on" : "shine-crm__source-off"}>{source.enabled ? "Enabled" : "Disabled"}</span>
                  <button className="btn btn--ghost btn--sm" type="button" onClick={() => renameSource(source)}>Rename</button>
                  <button className="btn btn--ghost btn--sm" type="button" onClick={() => updateSource(source, { enabled: !source.enabled })}>{source.enabled ? "Disable" : "Enable"}</button>
                  {source.kind !== "manual" && <button className="btn btn--ghost btn--sm" type="button" onClick={() => deleteSource(source)}>Remove source</button>}
                </article>
              ))}
              {!sources.length && <div className="card shine-crm__empty">No source metadata found. Leads can still be filtered by their saved origin field.</div>}
            </div>
            <div className="shine-crm__notice">Google Sheet source records are visible here, but automatic sheet polling/sync has not been switched over from Tasks. Keep the Tasks service running until that feed has been migrated separately.</div>
            {smsOverview.length > 0 && <><h3 className="shine-crm__subhead">SMS delivery summary</h3><div className="shine-crm__sms-grid">{smsOverview.map((x) => <div className="card" key={x.name}><strong>{x.name}</strong><span>Sent {x.sent} · Failed {x.failed} · Remaining {x.left}</span></div>)}</div></>}
          </section>
        )}
      </div>
    </main>
  );
}

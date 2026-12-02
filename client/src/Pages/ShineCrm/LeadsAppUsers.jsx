import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getLeadsAppUsers, addLeadsAppUser, updateLeadsAppUser, deleteLeadsAppUser, getLeadSheets, addLeadSheet, updateLeadSheet } from "../../api/client";
import { Section, Skeleton, Empty } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import { ago } from "../../lib/smartHome";
import "../Render/RenderDashboard.css";
import "../WhatsApp/WhatsAppSender.css";

const maskMobile = (m) => {
  const d = String(m || "");
  return d.length > 4 ? "•".repeat(Math.max(0, d.length - 4)) + d.slice(-4) : d;
};
const MPIN_RE = /^\d{4,6}$/;

function ListPicker({ lists, value, onToggle, disabled }) {
  if (!lists.length) return <span className="wa-muted">No lists yet</span>;
  return (
    <div className="wa-row" style={{ gap: 10 }}>
      {lists.map((l) => (
        <label key={l.name} style={{ display: "inline-flex", gap: 4, alignItems: "center", whiteSpace: "nowrap" }}>
          <input type="checkbox" disabled={disabled} checked={value.includes(l.name)} onChange={() => onToggle(l.name)} />
          {l.name} <span className="wa-muted">({l.count})</span>
        </label>
      ))}
    </div>
  );
}

/** Google Sheets that feed lead lists: each sheet is one list (its name), read by the server every 5 minutes (every tab). */
function LeadSheets({ onAdded }) {
  const [sheets, setSheets] = useState(null);
  const [f, setF] = useState({ url: "", label: "" });
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setSheets((await getLeadSheets()).sheets || []); } catch (e) { toast.error(errorMessage(e, "Could not load the sheets.")); setSheets((x) => x || []); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await addLeadSheet({ url: f.url.trim(), label: f.label.trim() });
      toast.success(r.sheet?.lastError ? `Added, but it could not be read yet: ${r.sheet.lastError}` : `Added “${f.label.trim()}”${r.synced && r.synced.added != null ? `: ${r.synced.added} leads read` : ""}.`);
      setF({ url: "", label: "" });
      await load(); onAdded && onAdded();
    } catch (err) { toast.error(errorMessage(err, "Could not add the sheet.")); }
    finally { setBusy(false); }
  };
  const toggle = async (x) => {
    try { const { sheet } = await updateLeadSheet(x.id, { enabled: !x.enabled }); setSheets((all) => all.map((y) => (y.id === x.id ? sheet : y))); }
    catch (err) { toast.error(errorMessage(err, "Could not update the sheet.")); }
  };
  return (
    <Section title="Lead sheets" subtitle="Each Google Sheet is one lead list (its name). Every tab is read every 5 minutes; only new phone numbers are added. Share the sheet as “Anyone with the link can view”, then give users the list below.">
      {!sheets ? <Skeleton lines={3} /> : sheets.length ? (
        <div className="wa-table-wrap"><table className="wa-table">
          <thead><tr><th>List name</th><th>Sheet</th><th>Last read</th><th>Status</th><th /></tr></thead>
          <tbody>{sheets.map((x) => (
            <tr key={x.id}>
              <td><strong>{x.label || "—"}</strong></td>
              <td><a href={x.url} target="_blank" rel="noopener noreferrer">Open ↗</a>{x.allTabs ? " · all tabs" : ""}</td>
              <td>{x.lastSyncedAt ? ago(x.lastSyncedAt) : x.lastCheckedAt ? `checked ${ago(x.lastCheckedAt)}` : "not yet"}</td>
              <td>{x.lastError ? <span className="wa-error" title={x.lastError}>Error: {x.lastError.slice(0, 60)}</span> : x.enabled ? "On" : "Paused"}</td>
              <td><button className="rd-btn" onClick={() => toggle(x)}>{x.enabled ? "Pause" : "Turn on"}</button></td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <Empty icon="📄" title="No sheets yet">Add a Google Sheet below to make it a lead list.</Empty>}
      <form onSubmit={add} style={{ display: "grid", gap: 10, maxWidth: 620, marginTop: 12 }}>
        <input className="wa-input" placeholder="Google Sheet link (https://docs.google.com/spreadsheets/d/…)" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
        <input className="wa-input" placeholder="List name users will see (e.g. Meta leads Dec)" maxLength={80} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} />
        <div><button className="rd-btn is-primary" type="submit" disabled={busy || !f.url.trim() || !f.label.trim()}>{busy ? "Adding and reading…" : "Add sheet"}</button></div>
      </form>
    </Section>
  );
}

export default function LeadsAppUsers() {
  const [users, setUsers] = useState(null);
  const [lists, setLists] = useState([]);
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState({ name: "", mobileNumber: "", mpin: "", origins: [] });
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await getLeadsAppUsers();
      setUsers(data.users || []);
      setLists(data.lists || []);
    } catch (e) { toast.error(errorMessage(e, "Could not load Leads app users.")); setUsers((u) => u || []); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const patch = async (u, body, msg) => {
    setBusy(u.id);
    try {
      const { user } = await updateLeadsAppUser(u.id, body);
      setUsers((all) => all.map((x) => (x.id === u.id ? { ...x, ...(user || body) } : x)));
      if (msg) toast.success(msg);
    } catch (e) { toast.error(errorMessage(e, "Could not update this user.")); }
    finally { setBusy(""); }
  };

  const toggleOrigin = (u, name) => {
    const cur = u.origins || [];
    const origins = cur.includes(name) ? cur.filter((o) => o !== name) : [...cur, name];
    patch(u, { origins }, "Lists saved.");
  };

  const resetMpin = (u) => {
    const mpin = window.prompt(`New MPIN for ${u.name} (4–6 digits). They will be signed out everywhere.`);
    if (mpin == null) return;
    if (!MPIN_RE.test(mpin.trim())) return toast.error("MPIN must be 4–6 digits.");
    patch(u, { mpin: mpin.trim() }, "MPIN reset. They have been signed out.");
  };

  const remove = async (u) => {
    if (!window.confirm(`Remove ${u.name} from the Leads app?`)) return;
    setBusy(u.id);
    try {
      await deleteLeadsAppUser(u.id);
      setUsers((all) => all.filter((x) => x.id !== u.id));
      toast.success("User removed.");
    } catch (e) { toast.error(errorMessage(e, "Could not remove this user.")); }
    finally { setBusy(""); }
  };

  const add = async (e) => {
    e.preventDefault();
    if (!form.name.trim() || !form.mobileNumber.trim()) return toast.error("Name and mobile are required.");
    if (!MPIN_RE.test(form.mpin)) return toast.error("MPIN must be 4–6 digits.");
    setAdding(true);
    try {
      const { user } = await addLeadsAppUser({ ...form, name: form.name.trim(), mobileNumber: form.mobileNumber.trim() });
      if (user) setUsers((all) => [...(all || []), user]); else load();
      setForm({ name: "", mobileNumber: "", mpin: "", origins: [] });
      toast.success("User added.");
    } catch (err) { toast.error(errorMessage(err, "Could not add this user.")); }
    finally { setAdding(false); }
  };

  const pending = (users || []).filter((u) => u.approved === false);
  const active = (users || []).filter((u) => u.approved !== false);

  return (
    <div className="rd-page wa-page">
      <header className="rd-pagehead">
        <h1>Leads app users</h1>
        <p>Choose who can sign in to the Leads app and which lead lists each person sees. List changes save immediately.</p>
      </header>

      <Section title="Leads app" actions={<div className="wa-row">
        <a className="rd-btn is-primary" href="/leads-app" target="_blank" rel="noopener noreferrer">Open Leads app ↗</a>
        <button className="rd-btn" onClick={load}>Refresh</button>
      </div>}>
        {null}
      </Section>

      {pending.length ? (
        <Section title={`Waiting for approval (${pending.length})`}>
          <div className="wa-table-wrap"><table className="wa-table">
            <thead><tr><th>Name</th><th>Mobile</th><th>Requested</th><th /></tr></thead>
            <tbody>{pending.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td><td>{maskMobile(u.mobileNumber)}</td><td>{u.createdAt ? ago(u.createdAt) : "—"}</td>
                <td><div className="wa-row" style={{ flexWrap: "nowrap" }}>
                  <button className="rd-btn is-primary" disabled={busy === u.id} onClick={() => patch(u, { approved: true }, "User approved.")}>Approve</button>
                  <button className="rd-btn" disabled={busy === u.id} onClick={() => remove(u)}>Remove</button>
                </div></td>
              </tr>
            ))}</tbody>
          </table></div>
        </Section>
      ) : null}

      <Section title={users ? `${active.length} user${active.length === 1 ? "" : "s"}` : "Users"}>
        {!users ? <Skeleton lines={4} /> : !active.length ? <Empty title="No users yet">Add someone below.</Empty> : (
          <div className="wa-table-wrap"><table className="wa-table">
            <thead><tr><th>Name</th><th>Mobile</th><th>Lists they can see</th><th>Devices</th><th>Last login</th><th /></tr></thead>
            <tbody>{active.map((u) => (
              <tr key={u.id}>
                <td>{u.name}{u.blocked ? <span className="wa-muted"> (blocked)</span> : null}</td>
                <td>{maskMobile(u.mobileNumber)}</td>
                <td>
                  <label style={{ display: "inline-flex", gap: 4, alignItems: "center", fontWeight: 600, marginBottom: 4 }}>
                    <input type="checkbox" disabled={busy === u.id} checked={!!u.isAdmin} onChange={() => patch(u, { isAdmin: !u.isAdmin }, u.isAdmin ? "Admin access removed." : "Now sees all lists.")} />
                    All lists (admin)
                  </label>
                  {!u.isAdmin ? <ListPicker lists={lists} value={u.origins || []} disabled={busy === u.id} onToggle={(n) => toggleOrigin(u, n)} /> : null}
                </td>
                <td>{Array.isArray(u.devices) ? u.devices.length : (u.devices ?? 0)}</td>
                <td>{u.lastLoginAt ? ago(u.lastLoginAt) : "Never"}</td>
                <td><div className="wa-row" style={{ flexWrap: "nowrap" }}>
                  <button className="rd-btn" disabled={busy === u.id} onClick={() => patch(u, { blocked: !u.blocked }, u.blocked ? "User unblocked." : "User blocked and signed out.")}>{u.blocked ? "Unblock" : "Block"}</button>
                  <button className="rd-btn" disabled={busy === u.id} onClick={() => resetMpin(u)}>Reset MPIN</button>
                  <button className="rd-btn" disabled={busy === u.id} onClick={() => remove(u)}>Remove</button>
                </div></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>

      <LeadSheets onAdded={load} />

      <Section title="Add user">
        <form onSubmit={add} style={{ display: "grid", gap: 10, maxWidth: 520 }}>
          <input className="wa-input" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input className="wa-input" placeholder="Mobile number" inputMode="tel" value={form.mobileNumber} onChange={(e) => setForm({ ...form, mobileNumber: e.target.value })} />
          <input className="wa-input" placeholder="MPIN (4–6 digits)" inputMode="numeric" maxLength={6} value={form.mpin} onChange={(e) => setForm({ ...form, mpin: e.target.value.replace(/\D/g, "") })} />
          <ListPicker lists={lists} value={form.origins} onToggle={(n) => setForm((f) => ({ ...f, origins: f.origins.includes(n) ? f.origins.filter((o) => o !== n) : [...f.origins, n] }))} />
          <div><button className="rd-btn is-primary" type="submit" disabled={adding}>{adding ? "Adding…" : "Add user"}</button></div>
        </form>
      </Section>
    </div>
  );
}

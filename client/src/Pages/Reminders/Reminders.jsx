import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "react-toastify";
import {
  getReminders, addReminder, saveReminder, cancelReminder, doneReminder, sendReminderNow,
  getReminderBoard, getReminderQueue, findReminderLeads
} from "../../api/client";
import { Section, Skeleton, useConfirm } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "./Reminders.css";

/* ---------- small helpers ---------- */
const pad = (n) => String(n).padStart(2, "0");
const localInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** "dd/mm/yyyy hh:mm", the format the server reads, from a datetime-local value. */
const whenOf = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || ""); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : ""; };
const fmt = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const fmtDay = (d) => (d ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(d) ? d + "T00:00:00" : d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—");
const ago = (d) => {
  if (!d) return "never";
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};
const tomorrowNine = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); };
const STATUS_TONE = { scheduled: "is-warn", sending: "is-warn", sent: "is-ok", done: "is-ok", failed: "is-bad", cancelled: "is-dim", overdue: "is-bad", expired: "is-bad", unpaid: "is-warn", paid: "is-ok", active: "is-ok", on: "is-ok", off: "is-dim", running: "is-warn" };
const EMPTY = () => ({ kind: "reminder", title: "", text: "", contact: "", phone: "", name: "", at: localInput(Date.now() + 3600000), repeatDays: 0, leads: [], withLead: true });

const nice = (st) => ({ scheduled: "Waiting", sending: "Sending", sent: "Sent", done: "Done", failed: "Failed", cancelled: "Cancelled", overdue: "Overdue", expired: "Expired", unpaid: "Unpaid", paid: "Paid", active: "Active", on: "On", off: "Off", running: "Sending" }[st] || st);

/* ---------- link a lead ---------- */
function LeadPicker({ leads, onChange }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (q.trim().length < 2) { setRows([]); return undefined; }
    const t = setTimeout(() => findReminderLeads(q).then((d) => setRows(d.leads)).catch(() => setRows([])), 250);
    return () => clearTimeout(t);
  }, [q]);
  const have = new Set(leads.map((l) => l.id));
  const full = leads.length >= 10;
  return (
    <div className="rm-full rm-leads">
      <span>Link leads <small className="bl-dim">optional · one or more (up to 10) · Stashr Leads or the Leads app</small></span>
      {leads.length > 0 && (
        <div className="rm-lead-chips">
          {leads.map((l) => <span key={l.id} className="rm-lead-chip">🏠 {l.name || l.phone || "Lead"}{l.phone ? ` · ${l.phone}` : ""}<button type="button" aria-label="Remove lead" onClick={() => onChange(leads.filter((x) => x.id !== l.id))}>×</button></span>)}
        </div>
      )}
      {!full && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={leads.length ? "Add another lead…" : "Search by name, number or list"} />}
      {rows.length > 0 && (
        <ul className="rm-suggest">
          {rows.filter((l) => !have.has(l.id)).map((l) => <li key={l.id}><button type="button" onClick={() => { onChange([...leads, l]); setQ(""); setRows([]); }}>{l.name || "No name"} · {l.phone}{l.list ? ` · ${l.list}` : ""}</button></li>)}
        </ul>
      )}
    </div>
  );
}

/* ---------- add / edit ---------- */
function ReminderForm({ contacts, canLinkLeads, initial, onSaved, onCancel }) {
  const [f, setF] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => setF(initial), [initial]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      const body = { kind: f.kind, title: f.title, text: f.text, contact: f.contact, when: whenOf(f.at), repeatDays: Number(f.repeatDays) || 0, withLead: f.withLead };
      if (f.contact === "custom") Object.assign(body, { phone: f.phone, name: f.name });
      if (canLinkLeads) body.leadIds = (f.leads || []).map((l) => l.id);
      if (f.id) await saveReminder(f.id, body); else await addReminder(body);
      toast.success(f.id ? "Saved." : "Saved. It will go from normal WhatsApp (the chat is not archived).");
      onSaved();
    } catch (err) { toast.error(errorMessage(err, "Could not save.")); } finally { setBusy(false); }
  };
  return (
    <Section className="rm-formcard" title={f.id ? "Change the reminder" : "New reminder or task"} subtitle="Sent from normal WhatsApp on the home tablet; the chat is never archived." actions={onCancel ? <button type="button" className="rd-btn" aria-label="Close" onClick={onCancel}>✕</button> : null}>
      <form className="rm-form" onSubmit={submit}>
        <div className="rm-seg rm-full" role="group" aria-label="Kind">
          {[["reminder", "Reminder"], ["task", "Task"]].map(([k, t]) => <button key={k} type="button" className={f.kind === k ? "on" : ""} onClick={() => setF({ ...f, kind: k })}>{t}</button>)}
        </div>
        <label className="rm-full"><span>Title <small className="bl-dim">optional</small></span><input value={f.title} maxLength={120} onChange={set("title")} placeholder={f.kind === "task" ? "Renew the gym" : "Call back"} /></label>
        <label className="rm-full">Message<textarea rows={3} value={f.text} maxLength={900} onChange={set("text")} placeholder="What the message says" /></label>
        <label>Send to
          <select value={f.contact} onChange={set("contact")} required>
            <option value="" disabled>Pick…</option>
            {contacts.map((c) => <option key={c.key} value={c.key}>{c.name}{c.channel === "telegram" ? " (Telegram)" : c.channel === "group" ? " (WhatsApp group)" : ""}</option>)}
            <option value="custom">Another number…</option>
            {(f.leads || []).length === 1 && <option value="lead">The lead ({f.leads[0].name || f.leads[0].phone})</option>}
          </select>
        </label>
        {f.contact === "custom" && <>
          <label>Mobile number<input value={f.phone} inputMode="tel" onChange={set("phone")} placeholder="98xxxxxxxx" required /></label>
          <label>Name<input value={f.name} maxLength={80} onChange={set("name")} placeholder="Who it is" /></label>
        </>}
        <div className="rm-when">
          <label>When<input type="datetime-local" value={f.at} onChange={set("at")} required /></label>
          <div className="rm-quick">
            {[["+1 hour", Date.now() + 3600000], ["Tomorrow 9 am", tomorrowNine()], ["+7 days", Date.now() + 7 * 86400000]].map(([t, ms]) => <button key={t} type="button" className="rm-chip" onClick={() => setF({ ...f, at: localInput(ms) })}>{t}</button>)}
          </div>
        </div>
        <div className="rm-when">
          <label>Repeat every (days)<input type="number" min={0} max={365} value={f.repeatDays} onChange={set("repeatDays")} /></label>
          <div className="rm-quick">
            {[["Once", 0], ["Daily", 1], ["Weekly", 7], ["Monthly", 30]].map(([t, n]) => <button key={t} type="button" className={"rm-chip " + (Number(f.repeatDays) === n ? "on" : "")} onClick={() => setF({ ...f, repeatDays: n })}>{t}</button>)}
          </div>
        </div>
        {canLinkLeads && <LeadPicker leads={f.leads || []} onChange={(ls) => setF({ ...f, leads: ls, contact: ls.length !== 1 && f.contact === "lead" ? "" : f.contact })} />}
        {(f.leads || []).length > 0 && f.contact !== "lead" && <label className="rm-check rm-full"><input type="checkbox" checked={f.withLead} onChange={set("withLead")} /> Add {f.leads.length > 1 ? `all ${f.leads.length} leads' details` : "the lead's details"} under the message</label>}
        <div className="rm-formbtns rm-full">
          {onCancel && <button type="button" className="rd-btn" onClick={onCancel}>Cancel</button>}
          <button type="submit" className="rd-btn rd-btn--primary" disabled={busy}>{busy ? "Saving…" : f.id ? "Save changes" : "Add reminder"}</button>
        </div>
      </form>
    </Section>
  );
}

/* ---------- my reminders ---------- */

function ReminderCard({ r, onEdit, onChanged }) {
  const { ask, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const act = async (fn, ok) => { setBusy(true); try { await fn(r.id); toast.success(ok); onChanged(); } catch (e) { toast.error(errorMessage(e, "Could not do that.")); } finally { setBusy(false); } };
  const waiting = r.status === "scheduled" || r.status === "failed";
  const canSend = !["sending", "cancelled"].includes(r.status);
  const canDone = !["done", "cancelled", "sending"].includes(r.status) && (r.kind === "task" || r.repeatDays > 0 || waiting);
  const cancel = async () => { if (await ask({ title: "Cancel this reminder?", message: r.title || r.text, confirmLabel: "Cancel it", cancelLabel: "Keep it", danger: true })) act(cancelReminder, "Cancelled."); };
  return (
    <li className={"rm-card " + (STATUS_TONE[r.status] || "")}>
      {dialog}
      <div className={"rm-icon " + (r.kind === "task" ? "is-task" : "")} aria-hidden="true">{r.kind === "task" ? "✓" : "🔔"}</div>
      <div className="rm-main">
        <div className="rm-titlerow">
          <b className="rm-title">{r.title || r.text}</b>
          {r.status === "scheduled" && new Date(r.dueAt).getTime() <= Date.now()
            ? <span className="rm-pill is-bad">Due now</span>
            : <span className={"rm-pill " + (STATUS_TONE[r.status] || "")}>{nice(r.status)}</span>}
        </div>
        {r.title && r.title !== r.text && <p className="rm-text">{r.text}</p>}
        <div className="rm-meta">
          <span>👤 {r.name}{r.phone ? ` · +${r.phone}` : ""}</span>
          {r.status === "scheduled" && <span>🕒 {fmt(r.dueAt)}</span>}
          <span>🔁 {r.repeatDays ? `Every ${r.repeatDays} day${r.repeatDays === 1 ? "" : "s"}` : "Once"}</span>
          <span>📤 Sent {r.sentCount}×{r.lastSentAt ? ` · ${ago(r.lastSentAt)}` : ""}</span>
          {(r.leads || (r.lead ? [r.lead] : [])).map((l) => <span key={l.id} className="rm-lead-chip">🏠 {l.name || l.phone || "Lead"}</span>)}
        </div>
        {r.error && <p className="rm-err">{r.error}</p>}
      </div>
      <div className="rm-actions" role="group" aria-label="Actions">
        <button className="rd-btn rd-btn--primary" disabled={busy || !canSend} onClick={() => act(sendReminderNow, "It goes out within a minute.")}>Send now</button>
        <button className="rd-btn" disabled={busy || !waiting} onClick={() => onEdit(r)}>Edit</button>
        <button className="rd-btn" disabled={busy || !canDone} onClick={() => act(doneReminder, "Marked done.")}>Done</button>
        <button className="rd-btn rm-danger" disabled={busy || !waiting} onClick={cancel}>Cancel</button>
      </div>
    </li>
  );
}

function Mine({ data, reload, prefillLead, editing, setEditing }) {
  const [filter, setFilter] = useState("open");
  useEffect(() => {
    if (prefillLead) {
      const one = prefillLead.length === 1 ? prefillLead[0].name || "the lead" : `${prefillLead.length} leads`;
      setEditing({ ...EMPTY(), leads: prefillLead, title: `Follow up: ${one}`, text: prefillLead.length === 1 ? `Call ${one} back` : `Call these ${one} back` });
    }
  }, [prefillLead, setEditing]);
  const list = useMemo(() => {
    const rows = data.reminders || [];
    if (filter === "open") return rows.filter((r) => ["scheduled", "sending", "failed"].includes(r.status)).sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
    if (filter === "tasks") return rows.filter((r) => r.kind === "task");
    if (filter === "leads") return rows.filter((r) => r.lead);
    return rows;
  }, [data, filter]);
  const counts = useMemo(() => {
    const rows = data.reminders || [];
    return { open: rows.filter((r) => ["scheduled", "sending", "failed"].includes(r.status)).length, tasks: rows.filter((r) => r.kind === "task").length, leads: rows.filter((r) => r.lead).length, all: rows.length };
  }, [data]);
  const toForm = (r) => ({ ...EMPTY(), id: r.id, kind: r.kind, title: r.title, text: r.text, contact: r.contact, phone: r.phone || "", name: r.name, at: localInput(new Date(r.dueAt).getTime()), repeatDays: r.repeatDays, leads: r.leads || (r.lead ? [r.lead] : []), withLead: r.withLead });
  return (
    <>
      {editing && <ReminderForm contacts={data.contacts} canLinkLeads={data.canLinkLeads} initial={editing} onSaved={() => { setEditing(null); reload(); }} onCancel={() => setEditing(null)} />}
      <div className="rm-listhead">
        <div className="rm-seg" role="group" aria-label="Show">
          {[["open", "Waiting", counts.open], ["tasks", "Tasks", counts.tasks], ["leads", "Leads", counts.leads], ["all", "All", counts.all]].map(([k, t, n]) => (
            <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{t} <span className="rm-count">{n}</span></button>
          ))}
        </div>
      </div>
      {!list.length
        ? <div className="rm-empty"><span aria-hidden="true">🔔</span><b>Nothing here yet</b><p className="bl-dim">Add a reminder or a task; it can repeat every few days and be linked to a lead.</p><button className="rd-btn rd-btn--primary" onClick={() => setEditing(EMPTY())}>New reminder</button></div>
        : <ul className="rm-list">{list.map((r) => <ReminderCard key={r.id} r={r} onEdit={(x) => { setEditing(toForm(x)); window.scrollTo({ top: 0, behavior: "smooth" }); }} onChanged={reload} />)}</ul>}
    </>
  );
}

/* ---------- live queue ---------- */
function Queue() {
  const [q, setQ] = useState(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => getReminderQueue().then((d) => { setQ(d); setErr(""); }).catch((e) => setErr(errorMessage(e, "Could not load the queue."))), []);
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, [load]);
  if (!q) return err ? <p className="bl-bad">{err}</p> : <Skeleton lines={6} />;
  const tablet = q.tablets.length ? q.tablets.map((t) => `${t.name}: ${t.state === "online" ? "🟢 on" : t.state === "standby" ? "🟡 tablet mode" : "🔴 offline"}`).join(" · ") : "No tablet linked";
  // The first two always show; the rest only when something waits in them.
  const block = (title, rows, render, empty = "Nothing waiting.", always = false) => (!rows.length && !always ? null :
    <Section title={`${title} (${rows.length})`}>
      {rows.length ? <ul className="rm-qlist">{rows.map(render)}</ul> : <p className="bl-dim">{empty}</p>}
    </Section>
  );
  return (
    <>
      <div className="rm-status">
        <span>{tablet}</span>
        <span className="bl-dim">Last WhatsApp sent {ago(q.lastSentAt)} · one at a time, at least a minute apart · refreshes every 10 s</span>
      </div>
      {err && <p className="bl-bad">{err}</p>}
      {block("On the tablet now", q.onTablet, (s) => <li key={s.id}><b>{s.to || "—"}</b> <span className="rm-pill">{s.kind}</span> <span className="rm-pill">{s.account} WhatsApp</span><small>{s.text}</small><small className="bl-dim">queued {ago(s.queuedAt)}{s.step ? ` · ${s.step}` : ""}</small></li>, "Nothing on the tablet right now.", true)}
      {block("Due, waiting for their turn", q.dueReminders, (r) => <li key={r.id}><b>{r.title}</b><small>To {r.to} · due {fmt(r.dueAt)}{r.status === "sending" ? " · being sent" : q.tabletUp ? " · next in line" : " · waits for the tablet"}{r.lead ? ` · lead ${r.lead}` : ""}</small></li>, "Nothing due right now.", true)}
      {block("Group messages for the tablet", q.commands, (c, i) => <li key={i}><b>{c.device}</b><small>{c.label}</small><small className="bl-dim">{c.status === "sent" ? "sent, no answer yet" : "waiting"} · {ago(c.at)}</small></li>)}
      {block("Bill and vehicle group reminders not sent yet", q.groupReminders, (w, i) => <li key={i}><b>{w.kind === "bill" ? "🧾" : "🚗"} {w.text}</b><small>→ {w.group} · {q.beforeNine ? "from 9 am" : q.tabletUp ? "in the next minute" : "when the tablet is on"}</small></li>)}
      {block("Place messages waiting for the tablet", q.places, (p, i) => <li key={i}><b>{p.name}</b><small>{p.state === "in" ? "arrive" : "leave"} message → {p.group} · since {fmt(p.at)}</small></li>)}
      {q.leadBatches && q.leadBatches.length > 0 && block("Leads being sent", q.leadBatches, (b) => <li key={b.id}><b>{b.left} lead{b.left === 1 ? "" : "s"} to {b.to}</b><small>{b.status} · {fmt(b.runAt)}</small></li>)}
      {block("Telegram notes not sent yet today", q.telegram, (t, i) => <li key={i}><b>{t.kind === "bill" ? "🧾" : "🚗"} {t.text}</b></li>)}
      {block("Coming up in the next 24 hours", q.upcoming, (r) => <li key={r.id}><b>{r.title}</b><small>To {r.to} · {fmt(r.dueAt)}{r.repeatDays ? ` · every ${r.repeatDays}d` : ""}</small></li>, "Nothing in the next 24 hours.")}
    </>
  );
}

/* ---------- everything Stashr sends ---------- */
function BoardTable({ rows, dateLabel = "Next", dayOnly }) {
  if (!rows.length) return <p className="bl-dim">None.</p>;
  return (
    <div className="rm-table-wrap">
      <table className="rm-table">
        <thead><tr><th>What</th><th>To</th><th>Sent</th><th>Last sent</th><th>{dateLabel}</th><th>Still to go</th><th>Status</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.source + r.id}>
            <td><b>{r.title}</b>{r.detail && <small>{r.detail}</small>}{(r.leads || []).length > 1 ? <small>Leads: {r.leads.map((l) => l.name).join(", ")}</small> : r.lead && <small>Lead: {r.lead.name}</small>}</td>
            <td>{r.to}<small>{r.channel}</small></td>
            <td>{r.sentCount}×{r.sent && r.sent.length ? <small>{r.sent.join(", ")}</small> : null}</td>
            <td>{r.lastSentAt ? ago(r.lastSentAt) : "—"}</td>
            <td>{r.next ? (dayOnly ? fmtDay(r.next) : fmt(r.next)) : "—"}</td>
            <td>{r.toGo && r.toGo.length ? <div className="rm-togo">{r.toGo.map((t) => <span key={t}>{t}</span>)}</div> : "—"}</td>
            <td><span className={"rm-pill " + (STATUS_TONE[r.status] || "")}>{nice(r.status)}</span></td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Board() {
  const [b, setB] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => { getReminderBoard().then(setB).catch((e) => setErr(errorMessage(e, "Could not load."))); }, []);
  if (!b) return err ? <p className="bl-bad">{err}</p> : <Skeleton lines={8} />;
  const totals = Object.entries(b.whatsapp30d || {});
  return (
    <>
      {totals.length > 0 && (
        <div className="rm-totals">{totals.map(([k, v]) => <div key={k} className="rm-total"><span>{k === "scheduled" ? "WhatsApp sender" : k}</span><b>{v.sent}</b><small>sent · {v.queued} queued · {v.failed} failed (30 days)</small></div>)}</div>
      )}
      <Section title="My reminders and tasks"><BoardTable rows={b.reminders} /></Section>
      <Section title="My bills" subtitle="Group reminders before each due date (the days you set on My bills), and a Telegram note."><BoardTable rows={b.bills} dateLabel="Due" dayOnly /></Section>
      <Section title="My vehicles" subtitle="Insurance, PUC and the other papers: group reminders before they expire."><BoardTable rows={b.vehicles} dateLabel="Expires" dayOnly /></Section>
      <Section title="Place automations" subtitle="“Reached office” and the other arrive / leave messages, sent from the tablet to the WhatsApp group (counted for 60 days)."><BoardTable rows={b.places} /></Section>
      {b.leadShares && b.leadShares.length > 0 && <Section title="Leads sent on WhatsApp"><BoardTable rows={b.leadShares} /></Section>}
    </>
  );
}

/** Four numbers at the top. */
function Stats({ rows }) {
  const now = Date.now();
  const end = new Date(); end.setHours(23, 59, 59, 999);
  const waiting = rows.filter((r) => ["scheduled", "sending"].includes(r.status));
  const today = waiting.filter((r) => new Date(r.dueAt).getTime() <= end.getTime()).length;
  const week = rows.reduce((n, r) => n + (r.history || []).filter((h) => h.status === "sent" && now - new Date(h.at).getTime() < 7 * 86400000).length, 0);
  const failed = rows.filter((r) => r.status === "failed").length;
  const tiles = [["Waiting", waiting.length, ""], ["Due today", today, today ? "is-warn" : ""], ["Sent this week", week, "is-ok"], ["Failed", failed, failed ? "is-bad" : ""]];
  return <div className="rm-stats">{tiles.map(([t, n, tone]) => <div key={t} className={"rm-stat " + tone}><b>{n}</b><span>{t}</span></div>)}</div>;
}

export default function Reminders() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState(params.get("tab") || "mine");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const reload = useCallback(() => getReminders().then((d) => { setData(d); setError(""); }).catch((e) => setError(errorMessage(e, "Could not load the reminders."))), []);
  useEffect(() => { reload(); }, [reload]);
  const prefillLead = useMemo(() => {
    const ids = (params.get("lead") || "").split(",").filter(Boolean);
    if (!ids.length) return null;
    const names = (params.get("leadName") || "").split("|");
    return ids.slice(0, 10).map((id, i) => ({ id, name: names[i] || "", phone: "" }));
  }, [params]);
  const go = (t) => { setTab(t); const p = new URLSearchParams(params); p.set("tab", t); setParams(p, { replace: true }); };
  return (
    <main className="bl-page rm-page">
      <header className="rm-head">
        <div>
          <h1>Reminders</h1>
          <p className="bl-dim">Reminders and tasks on WhatsApp, the live queue, and everything Stashr reminds you about.</p>
        </div>
        <button className="rd-btn rd-btn--primary rm-new" onClick={() => { go("mine"); setEditing(EMPTY()); }}>+ New reminder</button>
      </header>
      {data && <Stats rows={data.reminders || []} />}
      <div className="rm-tabs" role="tablist">
        {[["mine", "My reminders"], ["queue", "Live queue"], ["all", "All reminders"]].map(([k, t]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(k)}>{t}</button>)}
      </div>
      {error && <p className="bl-bad" role="alert">{error}</p>}
      {tab === "mine" && (data ? <Mine data={data} reload={reload} prefillLead={prefillLead} editing={editing} setEditing={setEditing} /> : !error && <Skeleton lines={6} />)}
      {tab === "queue" && <Queue />}
      {tab === "all" && <Board />}
    </main>
  );
}

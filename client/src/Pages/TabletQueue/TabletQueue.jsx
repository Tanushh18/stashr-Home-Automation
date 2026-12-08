import React, { useCallback, useEffect, useRef, useState } from "react";
import { getHomeTabletQueue, getReminderQueue, setHomeTabletStandby } from "../../api/client";
import { toast } from "react-toastify";
import { Skeleton } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "./TabletQueue.css";

const ago = (value) => {
  if (!value) return "—";
  const ms = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(ms)) return "—";
  const mins = Math.max(0, Math.floor(ms / 60000));
  return mins < 1 ? "just now" : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`;
};
const stamp = (value) => value ? new Date(value).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
const STATUS = {
  queued: ["Upcoming", "is-warn"], sent: ["Sent to tablet", "is-live"],
  done: ["Completed", "is-ok"], failed: ["Failed", "is-bad"],
  found: ["Found", "is-warn"], applying: ["Working", "is-live"], acked: ["Tablet replied", "is-live"],
  needs_answer: ["Needs your answer", "is-warn"], applied: ["Applied", "is-ok"],
  ready: ["Filled · dry run", "is-ok"], skipped: ["Skipped", ""], external: ["External apply", ""]
};
const statusName = (s) => STATUS[s]?.[0] || String(s || "unknown").replace(/[_-]/g, " ");
const statusClass = (s) => STATUS[s]?.[1] || "";
const COMMAND = {
  li_apply: "LinkedIn application", li_search: "LinkedIn job search",
  nk_apply: "Naukri application", nk_search: "Naukri job search",
  send_wa: "WhatsApp message", send_whatsapp: "WhatsApp group message",
  camera: "Tablet camera", announce: "Tablet announcement", show_today: "Today's summary",
  wifi_scan: "Wi-Fi scan", speed_test: "Internet speed test", check_update: "Tablet update check"
};
function commandTitle(task) {
  if (task.linkedIn) return `${task.linkedIn.platform === "naukri" ? "Naukri" : "LinkedIn"} · ${task.linkedIn.title}`;
  const a = task.args || {};
  if (task.type === "li_search" || task.type === "nk_search") return `${task.type === "nk_search" ? "Naukri" : "LinkedIn"} search · ${a.keywords || "saved search"}`;
  if (task.type === "send_wa" || task.type === "send_whatsapp") return `${COMMAND[task.type]} · ${a.to || a.group || a.phone || "recipient"}`;
  if (task.type === "camera") return `Tablet camera · ${a.action || "command"}`;
  return COMMAND[task.type] || String(task.type || "Tablet task").replace(/[_-]/g, " ");
}
function commandDetail(task) {
  if (task.linkedIn) return [task.linkedIn.company, task.linkedIn.location].filter(Boolean).join(" · ");
  const a = task.args || {};
  return a.text || a.message || a.query || a.name || a.url || a.mac || a.location || "";
}
function Pill({ value }) { return <span className={`ltq-pill ${statusClass(value)}`}>{statusName(value)}</span>; }
const PRIORITY = {
  0: { label: "P1 · Reminders & tasks", className: "is-priority-1" },
  1: { label: "P2 · LinkedIn / Naukri", className: "is-priority-2" },
  2: { label: "P3 · WhatsApp sender", className: "is-priority-3" }
};
function taskPriority(task) {
  const p = Number(task.priority);
  if (Number.isInteger(p) && PRIORITY[p]) return p;
  if ([ "li_apply", "li_search", "nk_apply", "nk_search" ].includes(task.type)) return 1;
  if (task.type === "send_whatsapp" || (task.type === "send_wa" && task.args?.archive === false)) return 0;
  if (task.type === "send_wa") return 2;
  return 0;
}
function PriorityBadge({ priority }) {
  const p = PRIORITY[priority] || PRIORITY[0];
  return <span className={`ltq-priority-badge ${p.className}`}>{p.label}</span>;
}

function Pager({ page, pages, total, onPage }) {
  return <div className="ltq-pager">
    <span>Page <b>{page || 1}</b> of <b>{pages || 1}</b> · {total || 0} records</span>
    <div>
      <button type="button" className="rd-btn" disabled={!page || page <= 1} onClick={() => onPage(page - 1)}>← Previous</button>
      <button type="button" className="rd-btn" disabled={!page || page >= pages} onClick={() => onPage(page + 1)}>Next →</button>
    </div>
  </div>;
}

function TaskCard({ task }) {
  const [expanded, setExpanded] = useState(false);
  const detail = commandDetail(task);
  const times = [
    ["Queued", task.createdAt],
    task.sentAt ? ["Sent", task.sentAt] : null,
    task.doneAt ? [task.status === "failed" ? "Failed" : "Completed", task.doneAt] : null
  ].filter(Boolean);
  return <article className={`ltq-task ltq-task--${task.status}`}>
    <div className="ltq-task-main">
      <div className="ltq-task-icon">{task.status === "done" ? "✓" : task.status === "failed" ? "!" : task.status === "sent" ? "↗" : "⌛"}</div>
      <div className="ltq-task-content">
        <div className="ltq-task-top">
          <div><h3>{commandTitle(task)}</h3><p>{detail || `${task.device || "Home tablet"} · ${task.type}`}</p></div>
          <div className="ltq-task-badges"><PriorityBadge priority={taskPriority(task)} /><Pill value={task.status} /></div>
        </div>
        <div className="ltq-task-meta">
          <span>{task.device || "Tablet"}</span><span>{stamp(task.createdAt)}</span>
          {task.sentAt && <span>Sent {ago(task.sentAt)}</span>}
          {task.doneAt && <span>{task.status === "failed" ? "Failed" : "Done"} {ago(task.doneAt)}</span>}
        </div>
        {task.result ? <p className={`ltq-task-result ${task.status === "failed" ? "is-error" : ""}`}>{task.result}</p> : null}
        {task.linkedIn && <div className="ltq-job-inline"><span>Application state</span><Pill value={task.linkedIn.status} /><small>Match {Math.round((task.linkedIn.score || 0) * 100)}%</small></div>}
        <button className="ltq-expand" type="button" onClick={() => setExpanded((v) => !v)}>{expanded ? "Hide activity ↑" : `Show activity & delivery updates ↓`}</button>
      </div>
    </div>
    {expanded && <div className="ltq-task-details">
      <div className="ltq-time-strip">{times.map(([label, value]) => <div key={label}><span>{label}</span><b>{stamp(value)}</b></div>)}</div>
      <h4>Task activity</h4>
      <ol className="ltq-timeline">{(task.events || []).map((event, i) => <li key={`${event.at || i}-${i}`}><span className="ltq-timeline-dot" /><div><b>{statusName(event.status)}</b><p>{event.note || "Status updated"}</p><small>{stamp(event.at)}</small></div></li>)}</ol>
      {task.linkedIn?.events?.length ? <>
        <h4>LinkedIn / Naukri job updates</h4>
        <ol className="ltq-timeline">{task.linkedIn.events.map((event, i) => <li key={`${event.at || i}-li${i}`}><span className="ltq-timeline-dot" /><div><b>{String(event.step || "update").replace(/[_-]/g, " ")}</b><p>{event.note}</p><small>{stamp(event.at)}</small></div></li>)}</ol>
      </> : null}
      {task.source && <small className="ltq-muted">Queued by {task.source}</small>}
    </div>}
  </article>;
}

function LinkedInCard({ job }) {
  const [expanded, setExpanded] = useState(false);
  return <article className="ltq-job">
    <div className="ltq-job-main">
      <div className="ltq-platform-mark">{job.platform === "naukri" ? "N" : "in"}</div>
      <div className="ltq-job-content">
        <div className="ltq-task-top"><div><h3>{job.title}</h3><p>{[job.company, job.location].filter(Boolean).join(" · ")}</p></div><div className="ltq-task-badges"><span className="ltq-priority-badge is-priority-2">P2 · Job apply</span><Pill value={job.status} /></div></div>
        <div className="ltq-task-meta"><span>{job.platform === "naukri" ? "Naukri" : "LinkedIn"}</span><span>Resume match {Math.round((job.score || 0) * 100)}%</span>{job.posted && <span>Posted {job.posted}</span>}<span>Updated {ago(job.updatedAt)}</span>{job.attempts > 0 && <span>Attempt {job.attempts}</span>}</div>
        {job.result && <p className={`ltq-task-result ${job.status === "failed" ? "is-error" : ""}`}>{job.result}</p>}
        {job.scoreWhy && <small className="ltq-muted">{job.scoreWhy}</small>}
        <button className="ltq-expand" type="button" onClick={() => setExpanded((v) => !v)}>{expanded ? "Hide job updates ↑" : "Show job updates ↓"}</button>
      </div>
    </div>
    {expanded && <div className="ltq-task-details"><h4>Live job timeline</h4>
      {(job.events || []).length ? <ol className="ltq-timeline">{job.events.map((event, i) => <li key={`${event.at || i}-${i}`}><span className="ltq-timeline-dot" /><div><b>{String(event.step || "update").replace(/[_-]/g, " ")}</b><p>{event.note}</p><small>{stamp(event.at)}</small></div></li>)}</ol> : <p className="ltq-muted">No job updates received yet.</p>}
    </div>}
  </article>;
}

export default function TabletQueue() {
  const [snapshot, setSnapshot] = useState(null);
  const [reminders, setReminders] = useState(null);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [modeBusy, setModeBusy] = useState({});
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [liStatus, setLiStatus] = useState("all");
  const [liPlatform, setLiPlatform] = useState("all");
  const [liPage, setLiPage] = useState(1);
  const loading = useRef(false);
  const PAGE_SIZE = 15, LI_PAGE_SIZE = 10;

  const load = useCallback(async (quiet = false) => {
    if (loading.current) return;
    loading.current = true;
    if (!quiet) setBusy(true);
    try {
      const [data, reminderData] = await Promise.all([
        getHomeTabletQueue({ page, pageSize: PAGE_SIZE, status, liPage, liPageSize: LI_PAGE_SIZE, liStatus, liPlatform }),
        getReminderQueue().catch(() => null)
      ]);
      setSnapshot(data);
      setReminders(reminderData);
      setError("");
      setUpdatedAt(new Date());
    } catch (e) { setError(errorMessage(e, "Could not load live tablet activity.")); }
    finally { loading.current = false; if (!quiet) setBusy(false); }
  }, [page, status, liPage, liStatus, liPlatform]);

  useEffect(() => {
    load();
    const timer = setInterval(() => load(true), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const devices = snapshot?.devices || [];
  const summary = snapshot?.summary || {};
  const tasks = snapshot?.tasks || { items: [], page: 1, pages: 1, total: 0 };
  const li = snapshot?.linkedinJobs || { items: [], page: 1, pages: 1, total: 0 };
  const todayTotal = (summary.doneToday || 0) + (summary.failedToday || 0);
  const jobPipeline = summary.jobPipeline || {};
  const nextJobAt = jobPipeline.nextAt ? new Date(jobPipeline.nextAt) : null;
  const nextJobLabel = !jobPipeline.enabled ? "Paused" : nextJobAt && Number.isFinite(nextJobAt.getTime())
    ? (nextJobAt.getTime() <= Date.now() ? "Due now" : nextJobAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }))
    : "Checking";

  const setTabletMode = async (device, enabled) => {
    setModeBusy((old) => ({ ...old, [device.id]: true }));
    try {
      await setHomeTabletStandby(device.id, !enabled);
      toast.success(enabled ? "Stashr mode ON requested. It applies on the tablet's next check-in." : "Stashr mode OFF requested. Tablet-bound jobs will stay queued.");
      await load(true);
    } catch (e) { toast.error(errorMessage(e, "Could not change tablet mode.")); }
    finally { setModeBusy((old) => ({ ...old, [device.id]: false })); }
  };

  return <main className="ltq-page">
    <header className="ltq-head">
      <div><span className="ltq-eyebrow">STASHR · TABLET OPERATIONS</span><h1>Live Tablet Queue</h1><p>Real work sent to the tablet, delivery receipts, outcomes and LinkedIn / Naukri job progress.</p></div>
      <div className="ltq-head-actions"><span className="ltq-live"><i /> LIVE · 5s refresh</span><button className="rd-btn rd-btn--primary" onClick={() => load()} disabled={busy}>{busy ? "Refreshing…" : "↻ Refresh"}</button></div>
    </header>
    {error && <p className="ltq-alert" role="alert">{error}</p>}
    {!snapshot ? <Skeleton lines={10} /> : <>
      <section className="ltq-kpis">
        <div className="ltq-kpi"><span>Tablet tasks handled today</span><b>{todayTotal}</b><small>{summary.doneToday || 0} completed · {summary.failedToday || 0} failed</small></div>
        <div className="ltq-kpi"><span>Upcoming in queue</span><b>{summary.queued || 0}</b><small>Waiting to be sent to tablet</small></div>
        <div className="ltq-kpi"><span>Out to tablet</span><b>{summary.sent || 0}</b><small>Sent · waiting for its receipt/result</small></div>
        <div className="ltq-kpi"><span>LinkedIn applied today</span><b>{summary.linkedinTodayApplied || 0}</b><small>{summary.linkedinTodayReady || 0} dry-run forms filled</small></div>
        <div className="ltq-kpi"><span>Tablet connectivity</span><b>{devices.filter((d) => d.kind === "hub" && d.online).length}/{devices.filter((d) => d.kind === "hub").length}</b><small>{devices.some((d) => d.kind === "hub" && d.online) ? "Tablet connected" : "No tablet reporting online"}</small></div>
      </section>

      {devices.filter((d) => d.kind === "hub").length > 0 && <section className="ltq-panel">
        <div className="ltq-section-head"><div><h2>Home tablet</h2><p>Control Stashr mode. Turning it off leaves tasks queued; it does not delete them.</p></div></div>
        <div className="ltq-device-controls">{devices.filter((d) => d.kind === "hub").map((d) => <div className="ltq-device-control" key={d.id}>
          <div className="ltq-device-info"><b>{d.name}</b><span><i className={`ltq-device-state ${d.standby ? "is-standby" : d.online ? "is-online" : "is-offline"}`} />{d.standby ? (d.standbyReachable ? "Stashr OFF · control channel connected" : "Stashr OFF · waiting for control check-in") : d.online ? "Stashr ON · connected" : "Stashr ON · offline"}</span><small>Last full report {ago(d.lastSeen)} · control check-in {ago(d.controlSeenAt)}</small></div>
          <label className="ltq-switch"><input type="checkbox" checked={!d.standby} disabled={Boolean(modeBusy[d.id]) || d.syncPaused} onChange={(e) => setTabletMode(d, e.target.checked)} /><span className="ltq-switch-track" /><b>{modeBusy[d.id] ? "Updating…" : d.standby ? "OFF" : "ON"}</b></label>
        </div>)}</div>
      </section>}

      <section className="ltq-panel">
        <div className="ltq-section-head"><div><h2>Tablet work queue</h2><p>Dispatch order: reminders and tasks first, LinkedIn / Naukri second, routine WhatsApp sender last. Any running tablet action is allowed to finish.</p></div><span className="ltq-updated">Updated {updatedAt?.toLocaleTimeString("en-IN") || "—"}</span></div>
        <div className="ltq-toolbar">
          <div className="ltq-tabs">{[["all","All"],["queued","Upcoming"],["sent","Out to tablet"],["done","Completed"],["failed","Failed"]].map(([value,label]) => <button key={value} className={status === value ? "is-active" : ""} onClick={() => { setStatus(value); setPage(1); }}>{label}</button>)}</div>
          <span className="ltq-total">{tasks.total || 0} task records</span>
        </div>
        <div className="ltq-priority-order" aria-label="Tablet queue priority">
          <div><b>1</b><span>Reminders & tasks<small>{summary.priorityQueue?.tasks || 0} waiting</small></span></div>
          <div><b>2</b><span>LinkedIn / Naukri<small>{summary.priorityQueue?.linkedin || 0} waiting</small></span></div>
          <div><b>3</b><span>WhatsApp sender<small>{summary.priorityQueue?.whatsapp || 0} waiting</small></span></div>
        </div>
        <div className="ltq-queue">{tasks.items?.length ? tasks.items.map((task) => <TaskCard key={task.id} task={task} />) : <div className="ltq-empty"><b>Queue is clear</b><p>No tablet tasks match this view right now.</p></div>}</div>
        <Pager page={tasks.page || 1} pages={tasks.pages || 1} total={tasks.total || 0} onPage={setPage} />
      </section>

      <section className="ltq-panel">
        <div className="ltq-section-head"><div><h2>LinkedIn & Naukri live job pipeline</h2><p>Priority 2: jobs run after reminders and tasks, but before the routine WhatsApp sender. The strongest recent resume matches are picked first.</p></div><span className="ltq-total">{li.total || 0} jobs</span></div>
        <div className="ltq-job-kpis" aria-label="Live job pipeline numbers">
          <div className="ltq-job-kpi"><span>Total jobs</span><b>{jobPipeline.total ?? li.total ?? 0}</b><small>All saved job records</small></div>
          <div className="ltq-job-kpi is-in"><span>Incoming</span><b>{jobPipeline.incoming ?? 0}</b><small>Found · waiting in queue</small></div>
          <div className="ltq-job-kpi is-out"><span>Outgoing</span><b>{jobPipeline.outgoing ?? 0}</b><small>Being processed · sent to tablet</small></div>
          <div className="ltq-job-kpi is-success"><span>Success</span><b>{jobPipeline.success ?? 0}</b><small>Applied · {jobPipeline.ready ?? 0} dry-run ready</small></div>
          <div className="ltq-job-kpi is-failed"><span>Failed</span><b>{jobPipeline.failed ?? 0}</b><small>Needs retry or review</small></div>
          <div className="ltq-job-kpi is-waiting"><span>Needs answer</span><b>{jobPipeline.waiting ?? 0}</b><small>Waiting for your input</small></div>
          <div className="ltq-job-kpi is-next"><span>Next apply</span><b>{nextJobLabel}</b><small>{nextJobAt && Number.isFinite(nextJobAt.getTime()) ? nextJobAt.toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : jobPipeline.enabled ? "Next scheduled action" : "Automation is off"}</small></div>
        </div>
        <div className="ltq-toolbar">
          <div className="ltq-tabs ltq-tabs--compact">{[["all","All"],["found","Upcoming"],["applying","Applying"],["needs_answer","Needs answer"],["applied","Applied"],["failed","Failed"]].map(([value,label]) => <button key={value} className={liStatus === value ? "is-active" : ""} onClick={() => { setLiStatus(value); setLiPage(1); }}>{label}</button>)}</div>
          <select className="ltq-select" value={liPlatform} onChange={(e) => { setLiPlatform(e.target.value); setLiPage(1); }}><option value="all">All platforms</option><option value="linkedin">LinkedIn</option><option value="naukri">Naukri</option></select>
        </div>
        <div className="ltq-job-list">{li.items?.length ? li.items.map((job) => <LinkedInCard key={job.id} job={job} />) : <div className="ltq-empty"><b>No jobs in this view</b><p>As the tablet searches and processes applications, each result and update appears here.</p></div>}</div>
        <Pager page={li.page || 1} pages={li.pages || 1} total={li.total || 0} onPage={setLiPage} />
      </section>

      {reminders && <section className="ltq-panel">
        <div className="ltq-section-head"><div><h2>Scheduled work waiting on the server</h2><p>Not yet sent as tablet commands. These are due reminders and automation batches that may enter the queue later.</p></div></div>
        <div className="ltq-scheduled-grid">
          <div><b>{reminders.dueReminders?.length || 0}</b><span>Due reminders</span></div>
          <div><b>{reminders.groupReminders?.length || 0}</b><span>Group reminders</span></div>
          <div><b>{reminders.places?.length || 0}</b><span>Place automation items</span></div>
          <div><b>{reminders.leadBatches?.length || 0}</b><span>Lead batches active</span></div>
        </div>
      </section>}
      <p className="ltq-footnote">The headline counts each tablet command once (completed + failed) in your account time zone. LinkedIn figures are a separate breakdown, not added again. New tasks keep a 60-day audit trail; the one-time import can recover only the last 50 commands still retained on each device.</p>
    </>}
  </main>;
}

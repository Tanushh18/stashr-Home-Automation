import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import { Link } from "react-router-dom";
import {
  getLinkedIn, getLinkedInJobs, setApplyAll, saveNaukriSettings, getAppliedJobs, getLearningData, resetJobCounts, saveLinkedInSettings, runLinkedInSearchNow, saveCompanyApplySettings,
  getLinkedInGmail, startLinkedInGmail, scanLinkedInGmail, setLinkedInGmailMonitor,
  resolveLinkedInEmailEvent, disconnectLinkedInGmail
} from "../../api/client";
import { Section, Skeleton } from "../Render/RenderUi";
import WaitingForYou, { ApprovalCard } from "./WaitingForYou";
import CompanyApplicationDetail from "./CompanyApplicationDetail";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "../WhatsApp/WhatsAppSender.css";
import "./JobApply.css";
import JobFacts from "./JobFacts";
import TabletHelp from "./TabletHelp";
import Paged from "./Paged";
import JobResumes from "./JobResumes";

const number = (value) => Math.max(0, Number(value) || 0);
const fmt = (value) => value ? new Date(value).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "—";
const EMAIL_LABEL = { assessment: "Assessment", interview: "Interview", action: "Action needed", offer: "Offer" };
const MAIL_STATUS = { confirmation: "✉️ Mail: received", action: "⚡ Complete your profile", assessment: "🧪 Assessment", interview: "🗓️ Interview", offer: "🎉 Offer", rejected: "Rejected" };
const EMAIL_ICON = { assessment: "🧪", interview: "🗓️", action: "⚡", offer: "🎉" };
const QUEUE_LABEL = { submitting: "Submitting", filling: "Filling now", awaiting_approval: "Approved: the tablet sends it", ready_to_apply: "In line" };

/** Every switch and limit in one place. */
function Controls({ s, company = {}, nk = {}, allOn, today, onChanged }) {
  const saved = {
    easyLimit: s.dailyLimit, easyFrom: s.from, easyTo: s.to, companyLimit: company.limit, companyFrom: company.from, companyTo: company.to,
    ratioCompany: company.ratioCompany, ratioEasy: company.ratioEasy, nkLimit: nk.dailyLimit, nkFrom: nk.from, nkTo: nk.to
  };
  const [edit, setEdit] = useState({});
  const [busy, setBusy] = useState(false);
  const v = (k) => edit[k] ?? saved[k] ?? "";
  const act = async (call, done = "Saved.") => {
    setBusy(true);
    try { await call(); toast.success(done); await onChanged(); }
    catch (err) { toast.error(errorMessage(err)); }
    finally { setBusy(false); }
  };
  const flip = (label, on, call, warning) => (
    <label className="job-switch"><input type="checkbox" checked={!!on} disabled={busy} onChange={() => {
      if (!on && warning && !window.confirm(warning)) return;
      act(() => call(!on));
    }} /><span><strong>{label}</strong><small>{on ? "On" : "Off"}</small></span></label>
  );
  const input = (k, type, max) => <input className="input" type={type} min={type === "number" ? 1 : undefined} max={max} value={v(k)} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} />;
  const save = () => act(async () => {
    await saveLinkedInSettings({ dailyLimit: Number(v("easyLimit")), from: v("easyFrom"), to: v("easyTo") });
    await saveCompanyApplySettings({ dailyLimit: Number(v("companyLimit")), from: v("companyFrom"), to: v("companyTo"), ratioCompany: Number(v("ratioCompany")), ratioEasy: Number(v("ratioEasy")) });
    await saveNaukriSettings({ dailyLimit: Number(v("nkLimit")), from: v("nkFrom"), to: v("nkTo") });
    setEdit({});
  });
  return (
    <Section id="apply-controls" title="Controls" subtitle="Times are India time. Each system works in its own hours; when the one in its hours has nothing good, another takes the tablet. WhatsApp hours stay free."
      actions={<button className="rd-btn" type="button" disabled={busy} onClick={() => act(runLinkedInSearchNow, "Search sent to the tablet.")}>Search new jobs now</button>}>
      <div className="job-switches">
        <label className="job-switch job-switch--master"><input type="checkbox" checked={!!allOn} disabled={busy} onChange={() => {
          if (allOn && !window.confirm("Stop ALL applying (Naukri, LinkedIn Easy Apply and company forms) right now?")) return;
          act(async () => { const r = await setApplyAll(!allOn); if (r && r.taken) toast.info(`${r.taken} waiting job${r.taken === 1 ? "" : "s"} taken back from the tablet.`); }, allOn ? "All applying stopped." : "All applying switched on.");
        }} /><span><strong>Apply to jobs (all systems)</strong><small>{allOn ? "On: Naukri, Easy Apply and company forms" : "Off: nothing is sent"}</small></span></label>
        {flip("Naukri", nk.enabled, (on) => saveNaukriSettings({ enabled: on }))}
        {flip("Really submit on Naukri", nk.submit, (on) => saveNaukriSettings({ submit: on }), "Really submit applications on Naukri? Continue?")}
        {flip("LinkedIn Easy Apply", s.enabled, (on) => saveLinkedInSettings({ enabled: on }))}
        {flip("Really submit Easy Apply", s.submit, (on) => saveLinkedInSettings({ submit: on }), "Really submit applications? Continue?")}
        {flip("Company sites", company.on, (on) => saveCompanyApplySettings({ on }))}
        {flip("Auto submit company sites", company.autoSubmit, (on) => saveCompanyApplySettings({ autoSubmit: on }),
          "Send company applications without asking you? Written answers go unread and privacy boxes are accepted. Forms that claim a skill or have other doubts still wait for you.")}
        {flip("Accept privacy consents", company.autoConsent, (on) => saveCompanyApplySettings({ autoConsent: on }),
          "Accept companies' privacy and consent boxes on your behalf without asking?")}
      </div>
      <table className="job-limits">
        <thead><tr><th /><th>Per day</th><th>From</th><th>To</th><th>Sent today</th></tr></thead>
        <tbody>
          <tr><th>Easy Apply</th><td>{input("easyLimit", "number", 50)}</td><td>{input("easyFrom", "time")}</td><td>{input("easyTo", "time")}</td><td>{number(today)}</td></tr>
          <tr><th>Naukri</th><td>{input("nkLimit", "number", 100)}</td><td>{input("nkFrom", "time")}</td><td>{input("nkTo", "time")}</td><td>{number(nk.today)}</td></tr>
          <tr><th>Company sites</th><td>{input("companyLimit", "number", 100)}</td><td>{input("companyFrom", "time")}</td><td>{input("companyTo", "time")}</td><td>{number(company.sent)}</td></tr>
        </tbody>
      </table>
      <div className="wa-row">
        <span>Ratio: company</span>{input("ratioCompany", "number", 20)}<span>to Easy Apply</span>{input("ratioEasy", "number", 20)}
        <button className="rd-btn rd-btn--primary" type="button" disabled={busy || !Object.keys(edit).length} onClick={save}>Save</button>
      </div>
    </Section>
  );
}

/** What was applied, newest first, a page at a time. */
function Applied({ type, title }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => getAppliedJobs({ type, page }).then((r) => { setData(r); setError(""); }).catch((e) => setError(errorMessage(e, "Could not load the applied jobs."))), [type, page]);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 30000);
  return (
    <Section id={`applied-${type}`} title={`${title} (${number(data?.total)})`}>
      {error ? <p className="wa-error">{error}</p> : null}
      {!data ? <Skeleton lines={4} /> : !data.jobs.length ? <p className="wa-muted">Nothing applied yet.</p> : (
        <ul className="job-applied">
          {data.jobs.map((j) => (
            <li key={j.id}>
              <span><strong>{j.title}</strong><span className="wa-muted">{j.company}{j.location ? ` · ${j.location}` : ""}</span></span>
              <span className="job-applied__meta">
                {j.forms ? <span className="rd-pill" title="Forms sent to this company in all">{j.forms} form{j.forms === 1 ? "" : "s"} to {j.company}</span> : null}
                <time className="wa-muted">{fmt(j.at)}</time>
                {j.confirmed ? null : <span className="rd-pill">Not confirmed</span>}
                {MAIL_STATUS[j.mail] ? <span className="rd-pill">{MAIL_STATUS[j.mail]}</span> : null}
                {j.link ? <a href={j.link} target="_blank" rel="noopener noreferrer">Open ↗</a> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      {data && data.pages > 1 ? (
        <nav className="job-pager" aria-label="Pages">
          <button type="button" className="rd-btn" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>‹ Previous</button>
          <span className="wa-muted">Page {data.page} of {data.pages}</span>
          <button type="button" className="rd-btn" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}>Next ›</button>
        </nav>
      ) : null}
    </Section>
  );
}

const QUEUE_VIEWS = [["approve", "Needs your approval"], ["line", "In line"]];

/** Company jobs: what waits for your Submit (first), or what waits for the tablet. */
function CompanyQueue({ queue = [], onChanged }) {
  const [view, setView] = useState(() => queue.some((j) => j.status === "awaiting_approval" && !j.approved) ? "approve" : "line");
  const waits = (j) => j.status === "awaiting_approval" && !j.approved;
  const lists = { approve: queue.filter(waits), line: queue.filter((j) => !waits(j)) };
  const list = lists[view];
  return (
    <Section id="apply-queue" title={`In queue (${queue.length})`}>
      <nav className="job-tabs">{QUEUE_VIEWS.map(([k, label]) => <button key={k} type="button" className={view === k ? "is-on" : ""} onClick={() => setView(k)}>{label} ({lists[k].length})</button>)}</nav>
      {!list.length ? <p className="wa-muted">{view === "approve" ? "Nothing waits for your approval." : "Nothing is in line."}</p> : null}
      {view === "approve" ? list.map((j) => <ApprovalCard key={j.id} job={j} onChanged={onChanged} />) : (
        <Paged items={list} size={15}>{(rows) => (
          <ul className="job-applied">
            {rows.map((j) => (
              <li key={j.id}>
                <span><strong>{j.title}</strong><span className="wa-muted">{j.company}{j.location ? ` · ${j.location}` : ""}</span></span>
                <span className="job-applied__meta"><span className="rd-pill">{QUEUE_LABEL[j.status] || j.status}</span>{j.link ? <a href={j.link} target="_blank" rel="noopener noreferrer">Open ↗</a> : null}</span>
              </li>
            ))}
          </ul>
        )}</Paged>
      )}
    </Section>
  );
}

/** What is kept so the system gets better, and the questions that fail most. */
function Learning() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => { getLearningData().then(setData).catch((e) => setError(errorMessage(e, "Could not load the learning data."))); }, []);
  return (
    <Section id="learning-data" title="Learning data">
      {error ? <p className="wa-error">{error}</p> : null}
      {!data ? <Skeleton lines={4} /> : <>
        <ul className="job-applied">
          {data.rows.map((r) => <li key={r.name}><span><strong>{r.name}</strong><span className="wa-muted">{r.note}</span></span><b>{number(r.count).toLocaleString()}</b></li>)}
        </ul>
        {data.failures.length ? <>
          <h3 className="wa-muted">Form questions that fail most</h3>
          <ul className="job-applied">
            {data.failures.map((f) => <li key={f.where + f.label}><span><strong>{f.label}</strong><span className="wa-muted">{f.where === "company" ? "Company site" : "Easy Apply"} · {f.reason}</span></span><b>{f.count}</b></li>)}
          </ul>
        </> : null}
      </>}
    </Section>
  );
}

function CountTile({ label, value, note, tone = "" }) {
  return (
    <div className={"job-count-tile" + (tone ? " " + tone : "")}>
      <b>{value}</b>
      <span>{label}</span>
      {note ? <small>{note}</small> : null}
    </div>
  );
}

function GmailMonitor({ state, error, loading, onRefresh }) {
  const [busy, setBusy] = useState("");
  const act = async (key, fn, success) => {
    setBusy(key);
    try {
      await fn();
      if (success) toast.success(success);
      await onRefresh();
    } catch (error) {
      toast.error(errorMessage(error, "Could not update Gmail monitoring."));
    } finally {
      setBusy("");
    }
  };
  const connect = async () => {
    setBusy("connect");
    try {
      const result = await startLinkedInGmail();
      if (!result.url) throw new Error("Google sign-in link was not returned.");
      window.location.assign(result.url);
    } catch (error) {
      toast.error(errorMessage(error, "Could not start Google sign-in."));
      setBusy("");
    }
  };
  const disconnect = () => {
    if (!window.confirm("Disconnect the Gmail account from Job Apply? Existing important alerts and rejection count will remain in Stashr.")) return;
    act("disconnect", disconnectLinkedInGmail, "Gmail disconnected. Existing alerts were kept.");
  };
  const counts = state?.counts || {};
  return (
    <Section id="job-gmail-monitor" title="Gmail application monitor"
      subtitle="Read-only Gmail access. Stashr checks emails related to applications it has actually submitted; scans run about every 10 minutes.">
      <span id="linkedin-run-log" />
      {!state ? (
        <div className="wa-row">
          <p className={error ? "wa-error" : "wa-muted"}>{error || "Loading Gmail connection…"}</p>
          {error ? <button className="rd-btn" disabled={loading} onClick={onRefresh}>Retry</button> : null}
        </div>
      ) : null}
      {state && !state.configured ? (
        <p className="wa-error">Google sign-in is not configured on the Stashr server yet. The server needs its Google OAuth client ID and secret.</p>
      ) : null}
      {state && !state.connected ? (
        <div className="wa-row">
          <p className="wa-muted">Connect the Gmail inbox where companies send your application updates. Google will ask you to allow Stashr read-only Gmail access.</p>
          <button className="rd-btn is-primary" disabled={loading || busy !== "" || !state.configured} onClick={connect}>{busy === "connect" ? "Opening Google…" : "Connect Gmail"}</button>
        </div>
      ) : null}
      {state?.connected ? (
        <>
          <div className="wa-row" style={{ justifyContent: "space-between" }}>
            <div>
              <b>{state.email}</b>
              <div className="wa-muted">{state.enabled ? "Monitoring on · checks about every 10 minutes" : "Monitoring paused"}</div>
              <div className="wa-muted">Last scan: {fmt(state.lastScanAt)} · Last successful scan: {fmt(state.lastSuccessAt)}</div>
            </div>
            <div className="wa-row" style={{ margin: 0 }}>
              <button className="rd-btn" disabled={busy !== "" || loading} onClick={() => act("scan", scanLinkedInGmail, "Gmail scan completed.")}>{busy === "scan" ? "Checking…" : "Check now"}</button>
              <button className="rd-btn" disabled={busy !== "" || loading} onClick={() => act("toggle", () => setLinkedInGmailMonitor(!state.enabled))}>{state.enabled ? "Pause" : "Resume"}</button>
              <button className="rd-btn" disabled={busy !== "" || loading} onClick={disconnect}>Disconnect</button>
            </div>
          </div>
          {state.lastError ? <p className="wa-error">{state.lastError}</p> : null}
          <div className="wa-stats">
            <span><b>{number(state.tracking?.applied)}</b> applications tracked</span>
            <span><b>{number(state.tracking?.confirmation)}</b> received by mail</span>
            <span><b>{number(state.tracking?.action)}</b> complete your profile</span>
            <span><b>{number(state.tracking?.assessment)}</b> assessments</span>
            <span><b>{number(state.tracking?.interview)}</b> interviews</span>
            <span><b>{number(state.tracking?.offer)}</b> offers</span>
            <span><b>{number(state.tracking?.rejected)}</b> rejected</span>
          </div>
          <div className="job-email-alerts">
            <h3>Important email alerts</h3>
            {!state.events?.length ? <p className="wa-muted">No assessment, interview, action-needed or offer emails yet.</p> : <Paged items={state.events} size={5}>{(rows) => rows.map((event) => (
              <article className="job-email-alert" key={event.id}>
                <div className="job-email-alert__icon">{EMAIL_ICON[event.eventType] || "✉️"}</div>
                <div className="job-email-alert__body">
                  <div className="job-email-alert__top">
                    <b>{EMAIL_LABEL[event.eventType] || "Important update"}</b>
                    <small>{fmt(event.receivedAt)}</small>
                  </div>
                  <strong>{event.company}{event.jobTitle ? " · " + event.jobTitle : ""}</strong>
                  <div>{event.subject}</div>
                  {event.snippet ? <p className="wa-muted">{event.snippet}</p> : null}
                  <div className="wa-row">
                    <a className="rd-btn" href={event.gmailUrl} target="_blank" rel="noopener noreferrer">Open email ↗</a>
                    <button className="rd-btn" disabled={busy !== ""} onClick={() => act("resolve", () => resolveLinkedInEmailEvent(event.id), "Alert cleared.")}>Mark handled</button>
                  </div>
                </div>
              </article>
            ))}</Paged>}
          </div>
          <p className="wa-muted">Stashr stores only important alert summaries. Rejections are not listed or saved; only their total is counted. Gmail message bodies are processed for matching and then discarded.</p>
        </>
      ) : null}
    </Section>
  );
}

const NK_STATUS = { applied: "Applied", external: "Company site (sent to the company queue)", skipped: "Skipped", failed: "Failed", applying: "Applying", queued: "In line", found: "Found", ready: "Ready" };

/** Naukri: today's numbers, what the tablet is doing, and every job it looked at (newest first). */
function NaukriTab({ nk, counts }) {
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => getLinkedInJobs({ platform: "naukri", status, page }).then((r) => { setData(r); setError(""); }).catch((e) => setError(errorMessage(e, "Could not load the Naukri jobs."))), [status, page]);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 20000);
  return (
    <>
      <div className="job-count-grid">
        <CountTile label="Naukri: applied today" value={number(nk.today)} tone="is-success" />
        <CountTile label="Naukri: applied (all time)" value={number(counts.applied)} />
        <CountTile label="Sent to company sites" value={number(counts.external)} note="Open on the company's site: the company queue fills them" />
        <CountTile label="Skipped" value={number(counts.skipped)} />
        <CountTile label="Failed" value={number(counts.failed)} tone={counts.failed ? "is-active" : ""} />
      </div>
      <p className="wa-muted">{nk.enabled ? "Naukri is on" : "Naukri is off"} · {nk.from || "—"} to {nk.to || "—"} (India time) · up to {number(nk.dailyLimit)} a day{nk.lastStatus ? ` · now: ${nk.lastStatus}` : ""}{nk.lastStatusAt ? ` (${fmt(nk.lastStatusAt)})` : ""}</p>
      <Section id="naukri-jobs" title={`Naukri jobs${data ? ` (${number(data.total)})` : ""}`}
        actions={<select className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          {[["all", "All"], ["applied", "Applied"], ["external", "Company site"], ["skipped", "Skipped"], ["failed", "Failed"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>}>
        {error ? <p className="wa-error">{error}</p> : null}
        {!data ? <Skeleton lines={5} /> : !data.jobs.length ? <p className="wa-muted">Nothing here yet.</p> : (
          <ul className="job-applied">
            {data.jobs.map((j) => (
              <li key={j.id}>
                <span><strong>{j.title}</strong><span className="wa-muted">{j.company}{j.location ? ` · ${j.location}` : ""}</span></span>
                <span className="job-applied__meta">
                  <span className="rd-pill">{NK_STATUS[j.status] || j.status}</span>
                  {j.result && j.status !== "applied" ? <span className="wa-muted">{String(j.result).slice(0, 90)}</span> : null}
                  <time className="wa-muted">{fmt(j.updatedAt || j.appliedAt)}</time>
                  {j.url ? <a href={j.url} target="_blank" rel="noopener noreferrer">Open ↗</a> : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {data && data.pages > 1 ? (
          <nav className="job-pager" aria-label="Pages">
            <button type="button" className="rd-btn" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>‹ Previous</button>
            <span className="wa-muted">Page {data.page} of {data.pages}</span>
            <button type="button" className="rd-btn" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}>Next ›</button>
          </nav>
        ) : null}
      </Section>
    </>
  );
}

const TABS = [["home", "Overview"], ["easy", "Easy Apply"], ["naukri", "Naukri"], ["company", "Company jobs"], ["hand", "Apply yourself"], ["settings", "Settings"]];

export default function LinkedInApply() {
  // A link from Telegram (?application=…) opens the company tab, where that application is.
  const [linked] = useState(() => new URLSearchParams(window.location.search).get("application") || "");
  const [tab, setTab] = useState(() => linked ? "company" : "home");
  const [data, setData] = useState(null);
  const [gmail, setGmail] = useState(null);
  const [error, setError] = useState("");
  const [gmailError, setGmailError] = useState("");
  const jobsRequest = useRef(null);
  const gmailRequest = useRef(null);
  // The application overview is the page's critical request. Never make it wait for Gmail,
  // whose token check and event counts can be slower or unavailable independently.
  const load = useCallback(() => {
    if (jobsRequest.current) return jobsRequest.current;
    const request = getLinkedIn()
      .then((result) => {
        setData(result);
        setError("");
      })
      .catch((reason) => {
        setError(errorMessage(reason, "Could not load Job Apply."));
      })
      .finally(() => { jobsRequest.current = null; });
    jobsRequest.current = request;
    return request;
  }, []);

  const loadGmail = useCallback(() => {
    if (gmailRequest.current) return gmailRequest.current;
    const request = getLinkedInGmail()
      .then((result) => {
        setGmail(result);
        setGmailError("");
      })
      .catch((reason) => {
        setGmailError(errorMessage(reason, "Could not load Gmail monitor status."));
      })
      .finally(() => { gmailRequest.current = null; });
    gmailRequest.current = request;
    return request;
  }, []);

  useEffect(() => {
    void load();
    void loadGmail();
  }, [load, loadGmail]);
  usePolling(load, 30000);
  usePolling(loadGmail, 60000);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("google");
    if (result === "gmail_connected") toast.success("Gmail connected to Job Apply.");
    else if (result === "missing_scope") toast.error("Google did not grant read-only Gmail access. Connect again and approve the requested permission.");
    else if (result === "error") toast.error("Google could not complete the Gmail connection.");
    else if (result === "cancelled") toast.info("Gmail connection was cancelled.");
  }, []);

  if (error && !data) return <div className="rd-page"><Section title="Job Apply"><p className="wa-error">{error}</p></Section></div>;
  if (!data) return <div className="rd-page"><Skeleton /></div>;

  const s = data.settings || {};
  const n = data.numbers || {};

  return (
    <div className="rd-page wa-page job-apply-page">
      <header className="rd-pagehead">
        <h1>Job Apply</h1>
        {s.lastStatus ? <p>Tablet: {s.lastStatus}</p> : null}
        <p><Link to="/linkedin/companies">Applied companies (table) →</Link></p>
      </header>
      {error ? <p className="wa-error">{error}</p> : null}

      <TabletHelp />
      <nav className="job-tabs">{TABS.map(([k, label]) => <button key={k} type="button" className={tab === k ? "is-on" : ""} onClick={() => setTab(k)}>{label}</button>)}</nav>

      {tab === "home" ? <>
        <div className="job-count-grid">
          <CountTile label="Applied: lifetime (all)" value={number(n.total)} />
          <CountTile label="Applied: today (all)" value={number(n.today)} tone="is-success" />
          <CountTile label="Easy Apply (LinkedIn): lifetime" value={number(n.easy)} />
          <CountTile label="Easy Apply (LinkedIn): today" value={number(n.easyToday)} tone="is-success" />
          <CountTile label="Company forms: lifetime" value={number(n.company)} note={n.unconfirmed ? `${n.unconfirmed} more not confirmed (see Apply yourself)` : ""} />
          <CountTile label="Company forms: today" value={number(n.companyToday)} tone="is-success" />
          <CountTile label="Queue: company forms" value={number(n.companyQueue)} />
          <CountTile label={n.countsSince ? "Errors since reset" : "Errors today"} value={number(n.errors)} tone={n.errors ? "is-active" : ""} />
          <CountTile label={n.countsSince ? "Company forms failed since reset" : "Company forms failed today"} value={number(n.failedForms)} tone={n.failedForms ? "is-active" : ""} />
        </div>
        {data.coverage ? (
          <Section title="Companies applied to" subtitle="Confirmed applications only. A company counts once however many roles you applied to there.">
            <div className="wa-table-wrap"><table className="wa-table">
              <thead><tr><th /><th>Different companies</th><th>Applications</th></tr></thead>
              <tbody>
                {[["Since " + new Date(data.coverage.from).toLocaleDateString(), data.coverage.recent], ["All time", data.coverage.all]].map(([name, c]) => (
                  <React.Fragment key={name}>
                    <tr><td><strong>{name}: total</strong></td><td><strong>{number(c.companies).toLocaleString()}</strong></td><td><strong>{number(c.applications).toLocaleString()}</strong></td></tr>
                    <tr><td>Easy Apply</td><td>{number(c.easyCompanies).toLocaleString()}</td><td>{number(c.easyApplications).toLocaleString()}</td></tr>
                    <tr><td>Company sites</td><td>{number(c.portalCompanies).toLocaleString()}</td><td>{number(c.portalApplications).toLocaleString()}</td></tr>
                  </React.Fragment>
                ))}
              </tbody>
            </table></div>
          </Section>
        ) : null}
        <p className="wa-muted">
          {n.countsSince ? `Counted since ${new Date(n.countsSince).toLocaleString()}. ` : ""}
          <button className="rd-btn" onClick={() => resetJobCounts().then(load).catch((e) => toast.error(errorMessage(e, "Could not reset the counts.")))}>Reset counts</button>
        </p>
        <Controls s={s} company={data.company} nk={data.naukri || {}} allOn={Boolean(data.applyAll && data.applyAll.on)} today={data.today} onChanged={load} />
        <WaitingForYou queue={data.companyQueue} questions={data.asking} needsInput={data.needsInput || []} onChanged={load} />
      </> : null}

      {tab === "easy" ? <>
        <Applied type="easy" title="Easy Apply: applied" />
      </> : null}

      {tab === "naukri" ? <NaukriTab nk={data.naukri || {}} counts={data.naukriCounts || {}} onChanged={load} /> : null}

      {tab === "company" ? <>
        {linked ? <Section id="linked-application" title="From Telegram"><CompanyApplicationDetail id={linked} onChanged={load} /></Section> : null}
        <CompanyQueue queue={data.companyQueue} onChanged={load} />
        <p className="wa-muted"><Link to="/linkedin/companies">Forms sent per company, with the resume that went with each →</Link></p>
        <Applied type="company" title="Company jobs: applied" />
      </> : null}

      {tab === "hand" ? <>
      <Section id="apply-by-hand" title={`Apply yourself (${(data.manual || []).length})`} subtitle="Good openings the tablet could not send. Open the link and apply by hand.">
        <div className="job-list">
        {(data.manual || []).map((j) => (
          <div className="wa-row" key={j.id}>
            <a className="rd-btn" href={j.link} target="_blank" rel="noopener noreferrer">Open</a>
            <span><strong>{j.title}</strong> · {j.company}{j.location ? ` · ${j.location}` : ""} <small className="wa-muted">({j.why})</small></span>
          </div>
        ))}
        </div>
      </Section>

      </> : null}

      {tab === "settings" ? <>
        <details className="job-apply-settings">
          <summary>Resumes, job titles and cities</summary>
          <JobResumes />
        </details>
        <Learning />
        <JobFacts />
        <GmailMonitor state={gmail} error={gmailError} loading={false} onRefresh={loadGmail} />
      </> : null}
    </div>
  );
}

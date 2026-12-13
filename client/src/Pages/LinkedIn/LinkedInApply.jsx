import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import {
  getLinkedIn, saveLinkedInSettings, saveNaukriSettings, runLinkedInSearchNow, saveCompanyApplySettings,
  getLinkedInGmail, startLinkedInGmail, scanLinkedInGmail, setLinkedInGmailMonitor,
  resolveLinkedInEmailEvent, disconnectLinkedInGmail
} from "../../api/client";
import { Section, Skeleton } from "../Render/RenderUi";
import WaitingForYou, { ApprovalCard } from "./WaitingForYou";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "../WhatsApp/WhatsAppSender.css";
import "./JobApply.css";
import CompanyApplications from "./CompanyApplications";
import JobFacts from "./JobFacts";
import Paged from "./Paged";
import JobResumes from "./JobResumes";

const number = (value) => Math.max(0, Number(value) || 0);
const fmt = (value) => value ? new Date(value).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "—";
const EMAIL_LABEL = { assessment: "Assessment", interview: "Interview", action: "Action needed", offer: "Offer" };
const EMAIL_ICON = { assessment: "🧪", interview: "🗓️", action: "⚡", offer: "🎉" };

const QUEUE_LABEL = { submitting: "Submitting", filling: "Filling now", awaiting_approval: "Waiting for your ✅ in Telegram", ready_to_apply: "In line" };

/** One switch with its daily limit. */
function ApplySwitch({ label, on, limit, max, sent, onSave }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (body) => {
    setBusy(true);
    try { await onSave(body); setValue(""); toast.success("Saved."); }
    catch (err) { toast.error(errorMessage(err)); }
    finally { setBusy(false); }
  };
  return (
    <div className="wa-row">
      <label className="wa-check"><input type="checkbox" checked={!!on} disabled={busy} onChange={() => save({ on: !on })} /> <strong>{label}</strong> {on ? "on" : "off"}</label>
      <label>Daily limit <input className="input" type="number" min="1" max={max} style={{ width: 90 }} value={value === "" ? (limit ?? "") : value} onChange={(e) => setValue(e.target.value)} /></label>
      <button className="rd-btn" type="button" disabled={busy || value === "" || Number(value) === limit} onClick={() => save({ dailyLimit: Number(value) })}>Save</button>
      <small className="wa-muted">Sent today: {sent} · most allowed: {max}</small>
    </div>
  );
}

function Hours({ from, to, onSave }) {
  const [v, setV] = useState({ from: from || "00:00", to: to || "23:59" });
  const save = async () => { try { await onSave(v); toast.success("Saved."); } catch (err) { toast.error(errorMessage(err)); } };
  return (
    <div className="wa-row job-sub">
      <label>From <input className="input" type="time" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} /></label>
      <label>To <input className="input" type="time" value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} /></label>
      <button className="rd-btn" type="button" disabled={v.from === from && v.to === to} onClick={save}>Save hours</button>
    </div>
  );
}

function Ratio({ company, easy, onSave }) {
  const [c, setC] = useState(company || 1);
  const [e, setE] = useState(easy || 1);
  const save = async () => { try { await onSave({ ratioCompany: Number(c), ratioEasy: Number(e) }); toast.success("Saved."); } catch (err) { toast.error(errorMessage(err)); } };
  return (
    <div className="wa-row">
      <strong>Ratio</strong>
      <label>Company <input className="input" type="number" min="1" max="20" style={{ width: 70 }} value={c} onChange={(x) => setC(x.target.value)} /></label>
      <label>: Easy Apply <input className="input" type="number" min="1" max="20" style={{ width: 70 }} value={e} onChange={(x) => setE(x.target.value)} /></label>
      <button className="rd-btn" type="button" disabled={Number(c) === company && Number(e) === easy} onClick={save}>Save ratio</button>
    </div>
  );
}

const QUEUE_VIEWS = [["approve", "Needs your approval"], ["line", "In line"]];

/** Company jobs: what waits for your Submit (first), or what waits for the tablet. */
function CompanyQueue({ queue = [], onChanged }) {
  const [view, setView] = useState("approve");
  const lists = { approve: queue.filter((j) => j.status === "awaiting_approval" && !j.approved), line: queue.filter((j) => !(j.status === "awaiting_approval" && !j.approved)) };
  const list = lists[view];
  return (
    <Section id="apply-queue" title="Company jobs">
      <nav className="job-tabs">{QUEUE_VIEWS.map(([k, label]) => <button key={k} type="button" className={view === k ? "is-on" : ""} onClick={() => setView(k)}>{label} ({lists[k].length})</button>)}</nav>
      {!list.length ? <p className="wa-muted">{view === "approve" ? "Nothing waits for your approval." : "Nothing is in line."}</p> : null}
      {view === "approve" ? list.map((j) => <ApprovalCard key={j.id} job={j} onChanged={onChanged} />) : (
        <div className="job-list">
          {list.map((j) => (
            <div className="wa-row" key={j.id}>
              {j.link ? <a className="rd-btn" href={j.link} target="_blank" rel="noopener noreferrer">Open</a> : null}
              <span><strong>{j.title}</strong> · {j.company}{j.location ? ` · ${j.location}` : ""} <small className="wa-muted">({j.approved ? "Approved: the tablet sends it" : QUEUE_LABEL[j.status] || j.status})</small></span>
            </div>
          ))}
        </div>
      )}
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

function SettingsCard({ s, onSaved }) {
  const [f, setF] = useState(() => ({
    ...s,
    searchesText: (s.searches || []).map((x) => x.keywords + " | " + x.location).join("\n"),
    avoidText: (s.avoid || []).join(", ")
  }));
  const [busy, setBusy] = useState(false);
  const set = (key, value) => setF((current) => ({ ...current, [key]: value }));
  const save = async () => {
    setBusy(true);
    try {
      await saveLinkedInSettings({
        dailyLimit: Number(f.dailyLimit),
        gapMin: Number(f.gapMin),
        gapMax: Number(f.gapMax),
        from: f.from,
        to: f.to,
        learnAt: f.learnAt,
        minScore: Number(f.minScore),
        searches: f.searchesText.split("\n").map((line) => line.split("|"))
          .filter((parts) => parts[0] && parts[0].trim())
          .map((parts) => ({ keywords: parts[0].trim(), location: (parts[1] || "").trim() })),
        avoid: f.avoidText.split(",").map((word) => word.trim()).filter(Boolean)
      });
      toast.success("LinkedIn settings saved.");
      await onSaved();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section id="linkedin-settings" title="LinkedIn automation settings" subtitle="India time. The tablet processes one application at a time and respects reminders and WhatsApp work.">
      <div className="wa-row">
        <label className="wa-label">Applications a day <input className="wa-input is-short" type="number" min="1" max="50" value={f.dailyLimit} onChange={(e) => set("dailyLimit", e.target.value)} /></label>
        <label className="wa-label">Gap from (minutes) <input className="wa-input is-short" type="number" min="1" value={f.gapMin} onChange={(e) => set("gapMin", e.target.value)} /></label>
        <label className="wa-label">to <input className="wa-input is-short" type="number" min="1" value={f.gapMax} onChange={(e) => set("gapMax", e.target.value)} /></label>
        <label className="wa-label">Apply from <input className="wa-input is-short" type="time" value={f.from} onChange={(e) => set("from", e.target.value)} /></label>
        <label className="wa-label">to <input className="wa-input is-short" type="time" value={f.to} onChange={(e) => set("to", e.target.value)} /></label>
        <label className="wa-label">Learning at <input className="wa-input is-short" type="time" value={f.learnAt} onChange={(e) => set("learnAt", e.target.value)} /></label>
        <label className="wa-label">Minimum match <input className="wa-input is-short" type="number" step="0.05" min="0" max="1" value={f.minScore} onChange={(e) => set("minScore", e.target.value)} /></label>
      </div>
      <label className="wa-label">Searches (one role per line: role | location)
        <textarea className="wa-input" rows={5} value={f.searchesText} onChange={(e) => set("searchesText", e.target.value)} />
      </label>
      <label className="wa-label">Never apply when the title contains (comma separated)
        <input className="wa-input" value={f.avoidText} onChange={(e) => set("avoidText", e.target.value)} />
      </label>
      <div className="wa-row"><button className="rd-btn is-primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save settings"}</button></div>
    </Section>
  );
}

function NaukriCard({ n, counts, onSaved }) {
  const [busy, setBusy] = useState(false);
  const put = async (body) => {
    setBusy(true);
    try {
      await saveNaukriSettings(body);
      await onSaved();
      toast.success("Naukri settings updated.");
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const toggle = (key) => {
    if (key === "submit" && !n.submit && !window.confirm("Really apply on Naukri? This sends the application. Continue?")) return;
    put({ [key]: !n[key] });
  };
  return (
    <Section id="naukri-settings" title="Naukri" subtitle={!n.enabled ? "Automation is off." : n.submit ? "Automation is on and applications may be submitted." : "Dry run: jobs are checked but applications are not submitted."}
      actions={<span className="wa-row" style={{ margin: 0 }}>
        <label className="wa-check"><input type="checkbox" checked={!!n.enabled} disabled={busy} onChange={() => toggle("enabled")} /> On</label>
        <label className="wa-check"><input type="checkbox" checked={!!n.submit} disabled={busy} onChange={() => toggle("submit")} /> Really apply</label>
      </span>}>
      <div className="wa-stats">
        <span><b>{number(n.today)}</b> today / {number(n.dailyLimit)}</span>
        <span><b>{counts.applied}</b> applied</span>
        <span><b>{counts.inLine}</b> in queue</span>
        <span><b>{counts.ready}</b> dry run</span>
        <span><b>{counts.failed}</b> failed</span>
      </div>
      {n.lastStatus ? <p className="wa-muted">Current Naukri status: {n.lastStatus}</p> : null}
    </Section>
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
            <span><b>{number(counts.assessment)}</b> assessments</span>
            <span><b>{number(counts.interview)}</b> interviews</span>
            <span><b>{number(counts.action)}</b> actions needed</span>
            <span><b>{number(counts.offer)}</b> offers</span>
            <span><b>{number(state.rejectedCount)}</b> rejected (count only)</span>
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

const TABS = [["home", "Overview"], ["company", "Company jobs"], ["hand", "Apply yourself"], ["settings", "Settings"]];

export default function LinkedInApply() {
  // A link from Telegram (?application=…) opens the company tab, where that application is.
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).has("application") ? "company" : "home");
  const [data, setData] = useState(null);
  const [gmail, setGmail] = useState(null);
  const [error, setError] = useState("");
  const [gmailError, setGmailError] = useState("");
  const [busy, setBusy] = useState(false);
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
  const n = data.naukri || {};
  const c = data.counts || {};
  const nk = data.naukriCounts || {};
  const keys = new Set([...Object.keys(c), ...Object.keys(nk)]);
  const all = {};
  for (const key of keys) all[key] = number(c[key]) + number(nk[key]);
  const total = Object.values(all).reduce((sum, value) => sum + value, 0);
  const inLine = number(all.found) + number(all.queued);
  const applying = number(all.applying) + number(all.acked);
  const waiting = number(all.needs_answer);
  const applied = number(all.applied);
  const ready = number(all.ready);
  const failed = number(all.failed);
  const activeAutomation = Boolean(s.enabled || n.enabled);
  let overall = "Not started";
  let overallNote = "Turn on job search when your profile and searches are ready.";
  if (applying > 0) {
    overall = "Applying now";
    overallNote = applying + " application(s) are being processed.";
  } else if (waiting > 0) {
    overall = "Waiting for your answer";
    overallNote = waiting + " application(s) need an answer before continuing.";
  } else if (inLine > 0) {
    overall = "In queue";
    overallNote = inLine + " job(s) are waiting for the tablet to process.";
  } else if (total > 0 && !activeAutomation) {
    overall = "Paused";
    overallNote = "Automation is off. Your counts and history remain saved.";
  } else if (total > 0 && (applied + ready + failed) > 0) {
    overall = "Current batch completed";
    overallNote = "No applications are currently in progress or queued.";
  } else if (activeAutomation) {
    overall = "Searching for jobs";
    overallNote = "Automation is enabled and waiting for matching jobs.";
  }

  const toggle = async (key) => {
    if (key === "submit" && !s.submit && !window.confirm("Really submit applications? Until now forms may have been filled in dry-run mode. Continue?")) return;
    setBusy(true);
    try {
      await saveLinkedInSettings({ [key]: !s[key] });
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const searchNow = async () => {
    setBusy(true);
    try {
      const result = await runLinkedInSearchNow();
      toast.success("Search sent to the tablet: " + (result.searching || "next saved role") + ".");
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rd-page wa-page job-apply-page">
      <header className="rd-pagehead">
        <h1>Job Apply</h1>
        <p>What needs you is on top. Everything else is in the tabs below it.</p>
      </header>
      {error ? <p className="wa-error">{error}</p> : null}

      {tab === "company" ? null : <WaitingForYou queue={data.companyQueue} questions={data.asking} onChanged={load} />}

      <nav className="job-tabs">{TABS.map(([k, label]) => <button key={k} type="button" className={tab === k ? "is-on" : ""} onClick={() => setTab(k)}>{label}</button>)}</nav>

      {tab === "home" ? <>
      <Section id="linkedin-send-control" title="Current application status"
        subtitle={overallNote}
        actions={<span className="wa-row" style={{ margin: 0 }}>
          <label className="wa-check"><input type="checkbox" checked={!!s.enabled} disabled={busy} onChange={() => toggle("enabled")} /> LinkedIn on</label>
          <label className="wa-check"><input type="checkbox" checked={!!s.submit} disabled={busy} onChange={() => toggle("submit")} /> Really submit</label>
          <button className="rd-btn" disabled={busy} onClick={searchNow}>Search now</button>
        </span>}>
        <div className="job-apply-overall">
          <span className="job-apply-overall__label">Overall status</span>
          <strong>{overall}</strong>
          <small>{s.from || "09:30"}–{s.to || "21:30"} · daily limit {number(s.dailyLimit)} · minimum match {Math.round(number(s.minScore) * 100)}%</small>
        </div>
        <div id="linkedin-jobs" className="job-count-grid">
          <CountTile label="Total tracked" value={total} />
          <CountTile label="In queue" value={inLine} />
          <CountTile label="Applying" value={applying} tone={applying ? "is-active" : ""} />
          <CountTile label="Applied" value={applied} tone="is-success" />
          <CountTile label="Waiting for answers" value={waiting} />
          <CountTile label="Dry run only" value={ready} />
          <CountTile label="Failed" value={failed} />
          <CountTile label="Rejected" value={number(gmail?.rejectedCount)} note="Count only" />
        </div>
        <div className="wa-muted job-apply-subcounts">
          Today: LinkedIn {number(data.today)} / {number(s.dailyLimit)} · Naukri {number(n.today)} / {number(n.dailyLimit)}
          {" · "}<span id="linkedin-questions">Questions awaiting you: {number(data.questionStats?.pending)}</span>
          {" · "}<span id="linkedin-answer-bank">AI answered: {number(data.questionStats?.aiAnswered)}</span>
        </div>
      </Section>

      <Section id="apply-limits" title="Apply switches and limits" subtitle="Turn each kind of applying on or off and set how many go out in a day. Hours are India time.">
        <ApplySwitch label="Company career sites" on={data.company?.on} limit={data.company?.limit} max={100} sent={number(data.company?.sent)}
          onSave={async (b) => { await saveCompanyApplySettings(b); await load(); }} />
        <Hours key={`c${data.company?.from}${data.company?.to}`} from={data.company?.from} to={data.company?.to}
          onSave={async (b) => { await saveCompanyApplySettings(b); await load(); }} />
        <ApplySwitch label="LinkedIn Easy Apply" on={s.enabled} limit={s.dailyLimit} max={50} sent={number(data.today)}
          onSave={async (b) => { await saveLinkedInSettings("on" in b ? { enabled: b.on } : b); await load(); }} />
        <Hours key={`e${s.from}${s.to}`} from={s.from} to={s.to} onSave={async (b) => { await saveLinkedInSettings(b); await load(); }} />
        <Ratio key={`r${data.company?.ratioCompany}-${data.company?.ratioEasy}`} company={data.company?.ratioCompany} easy={data.company?.ratioEasy}
          onSave={async (b) => { await saveCompanyApplySettings(b); await load(); }} />
        <div className="wa-row">
          <label className="wa-check"><input type="checkbox" checked={!!data.company?.autoSubmit} onChange={async () => {
            const on = !data.company?.autoSubmit;
            if (on && !window.confirm("Send company applications without asking you? Written answers go unread and privacy boxes are accepted. Forms that claim a skill or have other doubts still wait for you.")) return;
            try { await saveCompanyApplySettings({ autoSubmit: on }); await load(); } catch (err) { toast.error(errorMessage(err)); }
          }} /> <strong>Auto submit company applications</strong> {data.company?.autoSubmit ? "on" : "off"}</label>
        </div>
      </Section>

      <Section id="apply-numbers" title="All numbers" subtitle="Questions and applications, company career sites and Easy Apply side by side.">
        <h3 className="wa-muted">Questions</h3>
        <div className="job-count-grid">
          <CountTile label="Total questions" value={number(data.questionStats?.total)} />
          <CountTile label="Left to answer" value={number(data.questionStats?.pending)} note={`Company ${number(data.questionStats?.pendingCompany)} · Easy Apply ${number(data.questionStats?.pendingEasyApply)}`} />
          <CountTile label="Answered by models" value={number(data.questionStats?.byModels)} tone="is-success" />
          <CountTile label="From saved facts" value={number(data.questionStats?.bySaved)} />
          <CountTile label="Answered by you" value={number(data.questionStats?.byYou)} />
          <CountTile label="Not needed" value={number(data.questionStats?.ignored)} />
        </div>
        <h3 className="wa-muted">Company career sites</h3>
        <div className="job-count-grid">
          <CountTile label="Submitted" value={number(data.companyCounts?.submitted)} tone="is-success" />
          <CountTile label="Not confirmed" value={number(data.companyCounts?.submission_unconfirmed)} />
          <CountTile label="In line" value={number(data.companyCounts?.ready_to_apply)} />
          <CountTile label="Filling now" value={number(data.companyCounts?.filling) + number(data.companyCounts?.submitting)} />
          <CountTile label="Waiting for your approval" value={number(data.companyCounts?.awaiting_approval)} />
          <CountTile label="Waiting for answers" value={number(data.companyCounts?.needs_input)} />
          <CountTile label="Failed" value={number(data.companyCounts?.failed)} />
          <CountTile label="Removed" value={number(data.companyCounts?.withdrawn)} />
        </div>
        <h3 className="wa-muted">LinkedIn Easy Apply</h3>
        <div className="job-count-grid">
          <CountTile label="Applied" value={number(data.counts?.applied)} tone="is-success" />
          <CountTile label="In line" value={number(data.counts?.found) + number(data.counts?.queued)} />
          <CountTile label="Waiting for answers" value={number(data.counts?.needs_answer)} />
          <CountTile label="Failed" value={number(data.counts?.failed)} />
        </div>
      </Section>

      <Section id="apply-errors" title="Errors" subtitle="Saved in the database for a year.">
        <div className="job-count-grid">
          <CountTile label="Last 24 hours" value={number(data.errors?.day)} />
          <CountTile label="Last 7 days" value={number(data.errors?.week)} />
          <CountTile label="Last 30 days" value={number(data.errors?.month)} />
          {(data.errors?.areas || []).map((a) => <CountTile key={a.area} label={`7 days: ${a.area}`} value={number(a.count)} />)}
        </div>
      </Section>

      </> : null}

      {tab === "company" ? <>
      <CompanyQueue queue={data.companyQueue} onChanged={load} />

      <CompanyApplications />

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

      <JobFacts />

      <GmailMonitor state={gmail} error={gmailError} loading={false} onRefresh={loadGmail} />

      <details className="job-apply-settings">
        <summary>Naukri</summary>
        <NaukriCard n={n} onSaved={load} counts={{
          applied: number(nk.applied),
          inLine: number(nk.found) + number(nk.queued),
          ready: number(nk.ready),
          failed: number(nk.failed)
        }} />
      </details>

      <details className="job-apply-settings">
        <summary>LinkedIn automation settings</summary>
        <SettingsCard s={s} onSaved={load} />
      </details>
      </> : null}

    </div>
  );
}

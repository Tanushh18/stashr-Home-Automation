import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import { getLinkedIn, saveLinkedInSettings, saveNaukriSettings, answerLinkedInQuestion, suggestLinkedInQuestion, autoAnswerLinkedInQuestions, deleteLinkedInQuestion, linkedInJobAction, runLinkedInLearning, runLinkedInSearchNow, getLinkedInLogs, getLinkedInJobs } from "../../api/client";
import { Section, Skeleton } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import Pager from "../../Components/UI/Pager";
import { errorMessage } from "../Render/renderUtils";
import { ago } from "../../lib/smartHome";
import "../Render/RenderDashboard.css";
import "../WhatsApp/WhatsAppSender.css";

/*
 * LinkedIn auto-apply: the tablet (Stashr Hub, through Accessibility) searches LinkedIn and fills Easy Apply forms; Stashr picks the
 * jobs and answers each question from the answer bank, the resume rules and the AI model. A question nobody knows goes to Telegram,
 * and the job waits (not sent) until it is answered here or there. Every step of every job is shown below.
 */

const STATUS = {
  found: "In line", queued: "In line (again)", applying: "Applying now", needs_answer: "Waiting for your answer", applied: "Applied",
  ready: "Filled (dry run)", skipped: "Skipped", external: "Company website", failed: "Failed"
};
/** The dispatcher's state in plain words (the server's codes are short). */
const STATUS_TEXT = {
    "off": "off",
    "outside the time window": "waiting for the time window",
    "daily limit reached": "today's limit is reached",
    "waiting for the gap": "waiting for the gap between applications",
    "tablet offline": "waiting: the tablet is offline",
    "tablet busy": "waiting: the tablet is busy (WhatsApp, a reminder or the last job)",
    "a WhatsApp message is being sent": "waiting: a WhatsApp message goes first",
    "a WhatsApp message is due soon": "waiting: a WhatsApp message goes out in a few minutes",
    "a reminder is due soon": "waiting: a reminder goes out in a few minutes",
    "the tablet's queue is full": "waiting: the tablet has other work queued",
    "applying": "applying",
    "no searches set": "no searches are set",
    "searched recently": "nothing in line; it searches again soon",
};
const SOURCE = { telegram: "you (Telegram)", web: "you (website)", seed: "resume rules", profile: "profile", llm: "AI model", learned: "learned" };
const FILTERS = [["all", "All"], ["needs_answer", "Waiting for you"], ["applied", "Applied"], ["ready", "Dry run"], ["found", "In line"], ["failed", "Failed"], ["skipped", "Skipped"]];
const when = (v) => (v ? new Date(v).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

/* One page of an in-memory list; the page number is clamped when the list shrinks. */
function pageOf(list, page, size) {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const p = Math.min(Math.max(1, page), pages);
  return { rows: list.slice((p - 1) * size, p * size), page: p, pages };
}

function QuestionRow({ q, onSaved, suggestionsEnabled = true }) {
  const [v, setV] = useState(q.answer || q.suggestion || "");
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestionSource, setSuggestionSource] = useState(q.suggestion ? `AI suggestion · ${q.aiProvider || "available models"}${q.aiModelsChecked ? ` · ${q.aiModelsChecked} models checked` : ""}` : "");
  const suggest = async () => {
    setSuggesting(true);
    try {
      const r = await suggestLinkedInQuestion(q.id);
      if (!r.suggestion) { toast.info(r.reason || "No confident AI suggestion available."); return; }
      setV(r.suggestion);
      setSuggestionSource(r.provider ? `AI suggestion · ${r.provider} · review/edit before saving` : "AI suggestion · review/edit before saving");
    } catch (e) { toast.error(errorMessage(e, "Could not suggest an answer.")); }
    finally { setSuggesting(false); }
  };
  useEffect(() => {
    setV(q.answer || q.suggestion || "");
    setSuggestionSource(q.suggestion ? `AI suggestion · ${q.aiProvider || "available models"}${q.aiModelsChecked ? ` · ${q.aiModelsChecked} models checked` : ""}` : "");
  }, [q.answer, q.suggestion, q.aiProvider, q.aiModelsChecked]);
  // Automatically prepare a model suggestion for each unanswered question; the user reviews/edits it before saving.
  useEffect(() => {
    if (!suggestionsEnabled || q.status !== "pending" || q.answer || q.suggestion) return undefined;
    let live = true;
    setSuggesting(true);
    suggestLinkedInQuestion(q.id).then((r) => {
      if (!live) return;
      if (r.suggestion) {
        setV(r.suggestion);
        setSuggestionSource(r.provider ? `AI suggestion · ${r.provider} · review/edit before saving` : "AI suggestion · review/edit before saving");
      } else {
        setSuggestionSource(r.reason || "No confident AI suggestion yet · retry when ready");
      }
    }).catch((e) => {
      if (live) setSuggestionSource(errorMessage(e, "AI suggestion unavailable · you can retry"));
    }).finally(() => { if (live) setSuggesting(false); });
    return () => { live = false; };
  }, [q.id, q.status, q.answer, q.suggestion, suggestionsEnabled]);
  const save = async (value) => {
    setBusy(true);
    try { const r = await answerLinkedInQuestion(q.id, value); toast.success(r.released ? `Saved. ${r.released} job(s) go back in line.` : "Saved."); await onSaved(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const forget = async () => {
    if (!window.confirm(`Forget “${q.text}”? It is asked again the next time a form has it.`)) return;
    try { await deleteLinkedInQuestion(q.id); await onSaved(); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <tr>
      <td>{q.text}{q.status === "pending" ? <div className="wa-muted">{q.jobs} job(s) waiting{q.askedAt ? ` · asked in Telegram ${ago(q.askedAt)}` : ""}</div> : null}</td>
      <td>
        <span className="wa-row" style={{ margin: 0 }}>
          {q.options.length ? (
            <select className="wa-input is-short" value={v} disabled={busy} onChange={(e) => setV(e.target.value)}>
              <option value="">—</option>
              {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : (
            <input className="wa-input is-short" value={v} disabled={busy} inputMode={q.kind === "number" ? "decimal" : "text"} placeholder={q.kind === "number" ? "a number" : "answer"} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && v.trim()) save(v.trim()); }} />
          )}
          <button className="rd-btn" disabled={busy || !v.trim() || v === q.answer} onClick={() => save(v.trim())}>{busy ? "Saving…" : "Save"}</button>
        </span>
      </td>
      <td>
        {q.status === "pending" ? <span className="wa-pill is-warn">waiting</span> : <>{SOURCE[q.source] || q.source}{(q.source === "llm" || q.source === "learned") ? <div><span className="wa-pill">AI answered</span>{q.aiProvider ? <div className="wa-muted">{q.aiProvider}{q.aiModelsChecked ? ` · ${q.aiModelsChecked} models checked` : ""}</div> : null}</div> : null}</>}
        {q.status === "pending" ? <div><button className="rd-btn" disabled={suggesting || busy} onClick={suggest}>{suggesting ? "Preparing suggestion…" : suggestionSource && v ? "Regenerate suggestion" : "Try AI suggestion"}</button><div className="wa-muted">AI drafts from your resume and saved answers. Review or edit the answer before saving.</div></div> : null}
        {suggestionSource ? <div className="wa-muted">{suggestionSource}</div> : null}
        {q.sentUses ? <div className="wa-muted">in {q.sentUses} sent</div> : null}
      </td>
      <td><button className="rd-btn" onClick={forget}>Forget</button></td>
    </tr>
  );
}

function JobRow({ j, onChanged }) {
  const [open, setOpen] = useState(false);
  const act = async (a) => { try { await linkedInJobAction(j.id, a); toast.success(a === "retry" ? "Back in line." : "Skipped."); await onChanged(); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <>
      <tr onClick={() => setOpen(!open)} style={{ cursor: "pointer" }}>
        <td><span className={`wa-pill${j.platform === "naukri" ? " is-naukri" : ""}`} style={{ marginRight: 6 }}>{j.platform === "naukri" ? "Naukri" : "LinkedIn"}</span><b>{j.title}</b><div className="wa-muted">{j.company}{j.location ? ` · ${j.location}` : ""}</div></td>
        <td><span className={`wa-pill${["needs_answer", "failed"].includes(j.status) ? " is-warn" : ""}`}>{STATUS[j.status] || j.status}</span>{j.result ? <div className="wa-muted">{j.result.slice(0, 120)}</div> : null}</td>
        <td>{Math.round((j.score || 0) * 100)}%<div className="wa-muted">{j.scoreWhy}</div></td>
        <td>{ago(j.updatedAt)}</td>
      </tr>
      {open ? (
        <tr><td colSpan={4}>
          <ol className="wa-muted" style={{ margin: "4px 0 8px 18px" }}>
            {(j.events || []).map((e, i) => <li key={i}>{when(e.at)} — <b>{e.step}</b>{e.note ? `: ${e.note}` : ""}</li>)}
          </ol>
          {j.answers && j.answers.length ? <details><summary>Answers it gave ({j.answers.length})</summary><ul>{j.answers.map((a, i) => <li key={i}>{a.q} → <b>{a.a}</b> <span className="wa-muted">({SOURCE[a.source] || a.source})</span></li>)}</ul></details> : null}
          <div className="wa-row">
            {j.status !== "applying" && j.status !== "applied" ? <button className="rd-btn" onClick={() => act("retry")}>Try again</button> : null}
            {!["applying", "applied", "skipped"].includes(j.status) ? <button className="rd-btn" onClick={() => act("skip")}>Never apply</button> : null}
          </div>
        </td></tr>
      ) : null}
    </>
  );
}

function SettingsCard({ s, onSaved }) {
  const [f, setF] = useState(() => ({ ...s, searchesText: (s.searches || []).map((x) => `${x.keywords} | ${x.location}`).join("\n"), avoidText: (s.avoid || []).join(", ") }));
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((c) => ({ ...c, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      await saveLinkedInSettings({
        dailyLimit: Number(f.dailyLimit), gapMin: Number(f.gapMin), gapMax: Number(f.gapMax), from: f.from, to: f.to, learnAt: f.learnAt, minScore: Number(f.minScore),
        searches: f.searchesText.split("\n").map((l) => l.split("|")).filter((p) => p[0] && p[0].trim()).map((p) => ({ keywords: p[0].trim(), location: (p[1] || "").trim() })),
        avoid: f.avoidText.split(",").map((w) => w.trim()).filter(Boolean)
      });
      toast.success("Settings saved."); await onSaved();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Section id="linkedin-settings" title="Settings" subtitle="India time. One application at a time, never while the tablet sends a WhatsApp message or a reminder.">
      <div className="wa-row">
        <label className="wa-label">Applications a day <input className="wa-input is-short" type="number" min="1" max="50" value={f.dailyLimit} onChange={(e) => set("dailyLimit", e.target.value)} /></label>
        <label className="wa-label">Gap from (minutes) <input className="wa-input is-short" type="number" min="1" value={f.gapMin} onChange={(e) => set("gapMin", e.target.value)} /></label>
        <label className="wa-label">to <input className="wa-input is-short" type="number" min="1" value={f.gapMax} onChange={(e) => set("gapMax", e.target.value)} /></label>
        <label className="wa-label">Apply from <input className="wa-input is-short" type="time" value={f.from} onChange={(e) => set("from", e.target.value)} /></label>
        <label className="wa-label">to <input className="wa-input is-short" type="time" value={f.to} onChange={(e) => set("to", e.target.value)} /></label>
        <label className="wa-label">Nightly learning at <input className="wa-input is-short" type="time" value={f.learnAt} onChange={(e) => set("learnAt", e.target.value)} /></label>
        <label className="wa-label">Minimum match <input className="wa-input is-short" type="number" step="0.05" min="0" max="1" value={f.minScore} onChange={(e) => set("minScore", e.target.value)} /></label>
      </div>
      <label className="wa-label">Searches (one per line: keywords | location)
        <textarea className="wa-input" rows={6} value={f.searchesText} onChange={(e) => set("searchesText", e.target.value)} />
      </label>
      <label className="wa-label">Never apply when the title has (comma separated)
        <input className="wa-input" value={f.avoidText} onChange={(e) => set("avoidText", e.target.value)} />
      </label>
      <div className="wa-row"><button className="rd-btn is-primary" disabled={busy} onClick={save}>Save settings</button></div>
    </Section>
  );
}

/** Naukri: its own on/off, real applying, limit, gaps and searches. The answers and the learning are LinkedIn's. */
function NaukriCard({ n, counts, onSaved }) {
  const [f, setF] = useState(() => ({ ...n, searchesText: (n.searches || []).map((x) => `${x.keywords} | ${x.location}`).join("\n") }));
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((c) => ({ ...c, [k]: v }));
  const put = async (body, ok) => { setBusy(true); try { await saveNaukriSettings(body); if (ok) toast.success(ok); await onSaved(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } };
  const toggle = (k) => {
    if (k === "submit" && !n.submit && !window.confirm("Really apply on Naukri? Naukri has no review page: pressing Apply sends the application. Until now each job was only opened and read (dry run).")) return;
    put({ [k]: !n[k] });
  };
  const save = () => put({
    dailyLimit: Number(f.dailyLimit), gapMin: Number(f.gapMin), gapMax: Number(f.gapMax), from: f.from, to: f.to, minScore: Number(f.minScore),
    searches: f.searchesText.split("\n").map((l) => l.split("|")).filter((p) => p[0] && p[0].trim()).map((p) => ({ keywords: p[0].trim(), location: (p[1] || "").trim() }))
  }, "Naukri settings saved.");
  return (
    <Section id="naukri-settings" title={`Naukri: ${!n.enabled ? "off" : n.submit ? "on, applying" : "on, dry run (reads jobs, never presses Apply)"}`}
      subtitle={`${n.from}–${n.to} · at most ${n.dailyLimit} a day · ${n.gapMin}–${n.gapMax} minutes apart${n.enabled && n.lastStatus ? ` · now: ${STATUS_TEXT[n.lastStatus] || n.lastStatus}` : ""}. Same answers, Telegram questions and tablet rules as LinkedIn; one of them runs at a time.`}
      actions={<span className="wa-row" style={{ margin: 0 }}>
        <label className="wa-check"><input type="checkbox" checked={!!n.enabled} disabled={busy} onChange={() => toggle("enabled")} /> On</label>
        <label className="wa-check"><input type="checkbox" checked={!!n.submit} disabled={busy} onChange={() => toggle("submit")} /> Really apply</label>
      </span>}>
      <div className="wa-stats">
        <span><b>{n.today}</b> today of {n.dailyLimit}</span>
        <span><b>{counts.applied}</b> applied</span>
        <span><b>{counts.inLine}</b> in line</span>
        <span><b>{counts.ready}</b> read (dry run)</span>
      </div>
      <details><summary>Naukri settings</summary>
        <div className="wa-row">
          <label className="wa-label">Applications a day <input className="wa-input is-short" type="number" min="0" max="40" value={f.dailyLimit} onChange={(e) => set("dailyLimit", e.target.value)} /></label>
          <label className="wa-label">Gap from (minutes) <input className="wa-input is-short" type="number" min="0" value={f.gapMin} onChange={(e) => set("gapMin", e.target.value)} /></label>
          <label className="wa-label">to <input className="wa-input is-short" type="number" min="0" value={f.gapMax} onChange={(e) => set("gapMax", e.target.value)} /></label>
          <label className="wa-label">Apply from <input className="wa-input is-short" type="time" value={f.from} onChange={(e) => set("from", e.target.value)} /></label>
          <label className="wa-label">to <input className="wa-input is-short" type="time" value={f.to} onChange={(e) => set("to", e.target.value)} /></label>
          <label className="wa-label">Minimum match <input className="wa-input is-short" type="number" step="0.05" min="0" max="1" value={f.minScore} onChange={(e) => set("minScore", e.target.value)} /></label>
        </div>
        <label className="wa-label">Naukri searches (one per line: keywords | location)
          <textarea className="wa-input" rows={5} value={f.searchesText} onChange={(e) => set("searchesText", e.target.value)} />
        </label>
        <div className="wa-row"><button className="rd-btn is-primary" disabled={busy} onClick={save}>Save Naukri settings</button></div>
      </details>
    </Section>
  );
}

const stamp = (v) => (v ? new Date(v).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "");

/** Every line of the run log, newest first: what the server decided each minute, each search's result, and the tablet's own steps. */
function RunLog() {
  const [res, setRes] = useState(null);                 // { lines, total, page, pages, pageSize }
  const [err, setErr] = useState("");
  const [src, setSrc] = useState("all");
  const [problems, setProblems] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const load = useCallback(async () => {
    try {
      const r = await getLinkedInLogs({ page, pageSize, src: src === "all" ? undefined : src, problems: problems ? 1 : undefined });
      setRes(r); setErr("");
      if (r.page !== page) setPage(r.page);               // the log shrank under the page (it keeps 60 days): go to the last page
    } catch (e) { setErr(errorMessage(e, "Could not load the log.")); }
  }, [page, pageSize, src, problems]);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 15000);
  const lines = (res && res.lines) || [];
  return (
    <Section id="linkedin-run-log" title="Run log" subtitle="Every step, newest first: what the server decided each minute (dispatch), what each search found (search), and what the tablet did. Refreshes by itself."
      actions={<span className="wa-row" style={{ margin: 0 }}>
        <select className="wa-input is-short" value={src} onChange={(e) => { setSrc(e.target.value); setPage(1); }}><option value="all">All</option><option value="server">Server</option><option value="tablet">Tablet</option></select>
        <label className="wa-check"><input type="checkbox" checked={problems} onChange={() => { setProblems((v) => !v); setPage(1); }} /> Problems only</label>
        <button className="rd-btn" onClick={load}>Refresh</button>
      </span>}>
      {err ? <p className="wa-error">{err}</p> : null}
      {res === null ? <p className="wa-muted">Loading…</p> : lines.length === 0 ? <p className="wa-muted">No lines yet.</p> : (
        <div className="wa-table-wrap" style={{ maxHeight: 480, overflow: "auto" }}><table className="wa-table">
          <thead><tr><th>Time</th><th>From</th><th>Step</th><th>What happened</th></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={`${l.at}-${i}`}>
              <td style={{ whiteSpace: "nowrap" }}>{stamp(l.at)}</td>
              <td>{l.src}{l.level !== "info" ? <> <span className="wa-pill is-warn">{l.level}</span></> : null}</td>
              <td>{l.step}</td>
              <td style={{ wordBreak: "break-word" }}>{l.msg}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {res ? <Pager page={res.page} pages={res.pages} total={res.total} pageSize={res.pageSize} shown={lines.length} sizes={[25, 50, 100, 200]} onPage={setPage} onSize={(n) => { setPageSize(n); setPage(1); }} /> : null}
    </Section>
  );
}

export default function LinkedInApply() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [pendPage, setPendPage] = useState(1);
  const [pendSize, setPendSize] = useState(10);
  const [knownPage, setKnownPage] = useState(1);
  const [knownSize, setKnownSize] = useState(25);
  const [jobsPage, setJobsPage] = useState(1);
  const [jobsSize, setJobsSize] = useState(25);
  const [jobsData, setJobsData] = useState(null);           // { jobs, total, page, pages, pageSize }: one page of the jobs table, paged by the server
  const [busy, setBusy] = useState(false);
  const [autoAnswering, setAutoAnswering] = useState(false);
  const autoAnswerRunning = useRef(false);
  const processedPendingKey = useRef("");
  const load = useCallback(async () => {
    try { setData(await getLinkedIn()); setError(""); } catch (e) { setError(errorMessage(e, "Could not load LinkedIn.")); }
  }, []);
  const loadJobs = useCallback(async () => {
    try {
      const r = await getLinkedInJobs({ page: jobsPage, pageSize: jobsSize, status: filter });
      setJobsData(r);
      if (r.page !== jobsPage) setJobsPage(r.page);        // the list shrank under the page: the server gave the last one
    } catch (e) { setError(errorMessage(e, "Could not load the jobs.")); }
  }, [jobsPage, jobsSize, filter]);
  const reload = useCallback(() => Promise.all([load(), loadJobs()]), [load, loadJobs]);
  const autoAnswer = useCallback(async () => {
    if (autoAnswerRunning.current) return;
    autoAnswerRunning.current = true;
    setAutoAnswering(true);
    try {
      const result = await autoAnswerLinkedInQuestions(6);
      if (result.answered || result.ignored) toast.success(`Auto-checked: ${result.answered || 0} answered from resume/AI, ${result.ignored || 0} removed as unrelated. ${result.remaining || 0} still need review.`);
      await load();
    } catch (e) { toast.error(errorMessage(e, "Could not auto-answer the question queue.")); }
    finally { autoAnswerRunning.current = false; setAutoAnswering(false); }
  }, [load]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadJobs(); }, [loadJobs]);
  useEffect(() => {
    const items = (data && data.questions || []).filter((q) => q.status === "pending");
    const key = items.map((q) => q.id).join(",");
    if (!key || key === processedPendingKey.current || autoAnswerRunning.current) return;
    processedPendingKey.current = key;
    autoAnswer();
  }, [data, autoAnswer]);
  usePolling(load, 20000);
  usePolling(loadJobs, 20000);

  if (error && !data) return <div className="rd-page"><Section title="LinkedIn auto-apply"><p className="wa-error">{error}</p></Section></div>;
  if (!data) return <div className="rd-page"><Skeleton /></div>;
  const s = data.settings || {};
  const c = data.counts || {};
  const pending = data.questions.filter((q) => q.status === "pending");
  const pendingBatchKey = pending.map((q) => q.id).join(",");
  const automaticBatchPending = Boolean(pendingBatchKey && pendingBatchKey !== processedPendingKey.current);
  const known = data.questions.filter((q) => q.status === "answered");
  const ignoredCount = data.questions.filter((q) => q.status === "ignored").length;
  const aiAnswered = known.filter((q) => q.source === "llm" || q.source === "learned").length;
  const aiAnsweredMost = known.length > 0 && aiAnswered > known.length / 2;
  const pendingPg = pageOf(pending, pendPage, pendSize);
  const knownPg = pageOf(known, knownPage, knownSize);
  const jobRows = (jobsData && jobsData.jobs) || [];
  const nk = data.naukriCounts || {};
  const toggle = async (k) => {
    if (k === "submit" && !s.submit && !window.confirm("Really submit applications? Until now every form was filled and then closed without sending (dry run).")) return;
    setBusy(true);
    try { await saveLinkedInSettings({ [k]: !s[k] }); await reload(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const searchNow = async () => {
    setBusy(true);
    try { const r = await runLinkedInSearchNow(); toast.success(`Search sent to the tablet: “${r.searching}”${r.location ? ` in ${r.location}` : ""}. The result appears in the Run log in a minute or two.`); await reload(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const learn = async () => {
    setBusy(true);
    try { const r = await runLinkedInLearning(); toast.success(`Learned: ${r.learned.answered} answers known, ${r.learned.merged} merged, ${r.learned.promoted} trusted.`); await reload(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <div className="rd-page wa-page">
      <header className="rd-pagehead"><h1>Job auto-apply: LinkedIn and Naukri</h1><p>The tablet searches LinkedIn (and Naukri) for jobs that fit your resume and fills their Easy Apply forms. Unknown questions get an AI draft from your saved resume and answer bank when it can. Review or edit each draft before saving; personal details it cannot verify are still left for you. It learns every night.</p></header>
      {error ? <p className="wa-error">{error}</p> : null}

      <Section id="linkedin-send-control" title={!s.enabled ? "Off" : s.submit ? "On: applying" : "On: dry run (fills forms, never submits)"}
        subtitle={`${s.from}–${s.to} · at most ${s.dailyLimit} a day · ${s.gapMin}–${s.gapMax} minutes apart${s.nextAt && new Date(s.nextAt) > new Date() ? ` · next not before ${when(s.nextAt)}` : ""}${s.enabled && s.lastStatus ? ` · now: ${STATUS_TEXT[s.lastStatus] || s.lastStatus}` : ""}`}
        actions={<span className="wa-row" style={{ margin: 0 }}>
          <label className="wa-check"><input type="checkbox" checked={!!s.enabled} disabled={busy} onChange={() => toggle("enabled")} /> On</label>
          <label className="wa-check"><input type="checkbox" checked={!!s.submit} disabled={busy} onChange={() => toggle("submit")} /> Really submit</label>
          <button className="rd-btn" disabled={busy} onClick={searchNow}>Search now</button>
        </span>}>
        <div className="wa-stats">
          <span><b>{data.today}</b> today of {s.dailyLimit}</span>
          <span><b>{c.applied || 0}</b> applied</span>
          <span><b>{(c.found || 0) + (c.queued || 0)}</b> in line</span>
          <span><b>{c.needs_answer || 0}</b> waiting for you</span>
          <span><b>{pending.length}</b> questions to answer</span>
          <span><b>{aiAnswered}</b> AI answered</span>
          {aiAnsweredMost ? <span className="wa-pill">AI answered most</span> : null}
          {ignoredCount ? <span><b>{ignoredCount}</b> unrelated questions removed</span> : null}
        </div>
      </Section>

      {data.naukri ? <NaukriCard n={data.naukri} onSaved={reload} counts={{
        applied: nk.applied || 0,
        inLine: (nk.found || 0) + (nk.queued || 0),
        ready: nk.ready || 0 }} /> : null}

      {pending.length ? (
        <Section id="linkedin-questions" title="Questions waiting for you" subtitle="Stashr automatically checks the saved resume, answer bank, all configured cloud/Groq providers and installed Ollama models. Demographic, government-ID, reference and marketing questions are removed from the queue.">
          <div className="wa-row" style={{ margin: "0 0 12px" }}><span className="wa-pill">{autoAnswering ? "AI checking models…" : "Automatic AI checking enabled"}</span><span className="wa-muted">{aiAnswered} AI answers saved · {ignoredCount} unrelated questions removed</span></div>
          <div className="wa-table-wrap"><table className="wa-table"><tbody>{pendingPg.rows.map((q) => <QuestionRow key={q.id} q={q} onSaved={reload} suggestionsEnabled={!autoAnswering && !automaticBatchPending} />)}</tbody></table></div>
          <Pager page={pendingPg.page} pages={pendingPg.pages} total={pending.length} pageSize={pendSize} shown={pendingPg.rows.length} onPage={setPendPage} onSize={(n) => { setPendSize(n); setPendPage(1); }} />
        </Section>
      ) : null}

      <Section id="linkedin-jobs" title="Jobs" subtitle="Tap a job to see every step the tablet took." actions={
        <select className="wa-input is-short" value={filter} onChange={(e) => { setFilter(e.target.value); setJobsPage(1); }}>{FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}>
        {jobsData === null ? <p className="wa-muted">Loading…</p> : jobsData.total === 0 ? <p className="wa-muted">Nothing here yet. When it is on, the tablet searches within a few minutes.</p> : (
          <div className="wa-table-wrap"><table className="wa-table">
            <thead><tr><th>Job</th><th>Status</th><th>Match</th><th>Updated</th></tr></thead>
            <tbody>{jobRows.map((j) => <JobRow key={j.id} j={j} onChanged={reload} />)}</tbody>
          </table></div>
        )}
        {jobsData && jobsData.total > 0 ? <Pager page={jobsData.page} pages={jobsData.pages} total={jobsData.total} pageSize={jobsData.pageSize} shown={jobRows.length} onPage={setJobsPage} onSize={(n) => { setJobsSize(n); setJobsPage(1); }} /> : null}
      </Section>

      <Section id="linkedin-answer-bank" title="What the model knows" subtitle={`${known.length} answered questions. ${s.lastLearn ? `Last learning ${when(s.lastLearn.at)}: merged ${s.lastLearn.merged}, trusted ${s.lastLearn.promoted}, ${s.lastLearn.titleWords || 0} title words weighted, ${s.lastLearn.rescored || 0} jobs re-scored${(s.lastLearn.learnedAvoid || []).length ? `, avoiding ${s.lastLearn.learnedAvoid.join(", ")}` : ""}.` : "It has not learned yet."}`}
        actions={<button className="rd-btn" disabled={busy} onClick={learn}>Learn now</button>}>
        {known.length === 0 ? <p className="wa-muted">Empty. It fills as forms are seen.</p> : (
          <div className="wa-table-wrap"><table className="wa-table">
            <thead><tr><th>Question</th><th>Answer</th><th>From</th><th /></tr></thead>
            <tbody>{knownPg.rows.map((q) => <QuestionRow key={q.id} q={q} onSaved={reload} />)}</tbody>
          </table></div>
        )}
        {known.length > 0 ? (
          <Pager page={knownPg.page} pages={knownPg.pages} total={known.length} pageSize={knownSize} shown={knownPg.rows.length} onPage={setKnownPage} onSize={(n) => { setKnownSize(n); setKnownPage(1); }} />
        ) : null}
      </Section>

      <RunLog />

      <SettingsCard s={s} onSaved={reload} />
    </div>
  );
}

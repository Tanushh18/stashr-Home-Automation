import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getLinkedIn, saveLinkedInSettings, saveNaukriSettings, answerLinkedInQuestion, deleteLinkedInQuestion, linkedInJobAction, runLinkedInLearning, runLinkedInSearchNow, getLinkedInLogs } from "../../api/client";
import { Section, Skeleton } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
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

function QuestionRow({ q, onSaved }) {
  const [v, setV] = useState(q.answer || "");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setV(q.answer || ""); }, [q.answer]);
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
        {q.options.length ? (
          <select className="wa-input is-short" value={v} disabled={busy} onChange={(e) => { setV(e.target.value); save(e.target.value); }}>
            <option value="">—</option>
            {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : (
          <span className="wa-row" style={{ margin: 0 }}>
            <input className="wa-input is-short" value={v} disabled={busy} inputMode={q.kind === "number" ? "decimal" : "text"} placeholder={q.kind === "number" ? "a number" : "answer"} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && v.trim()) save(v.trim()); }} />
            <button className="rd-btn" disabled={busy || !v.trim() || v === q.answer} onClick={() => save(v.trim())}>Save</button>
          </span>
        )}
      </td>
      <td>{q.status === "pending" ? <span className="wa-pill is-warn">waiting</span> : SOURCE[q.source] || q.source}{q.sentUses ? <div className="wa-muted">in {q.sentUses} sent</div> : null}</td>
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
    <Section title="Settings" subtitle="India time. One application at a time, never while the tablet sends a WhatsApp message or a reminder.">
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
    <Section title={`Naukri: ${!n.enabled ? "off" : n.submit ? "on, applying" : "on, dry run (reads jobs, never presses Apply)"}`}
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
  const [lines, setLines] = useState(null);
  const [err, setErr] = useState("");
  const [src, setSrc] = useState("all");
  const [problems, setProblems] = useState(false);
  const load = useCallback(async () => {
    try { setLines((await getLinkedInLogs(500)).lines || []); setErr(""); } catch (e) { setErr(errorMessage(e, "Could not load the log.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 15000);
  const shown = (lines || []).filter((l) => (src === "all" || l.src === src) && (!problems || l.level !== "info"));
  return (
    <Section title="Run log" subtitle="Every step, newest first: what the server decided each minute (dispatch), what each search found (search), and what the tablet did. Refreshes by itself."
      actions={<span className="wa-row" style={{ margin: 0 }}>
        <select className="wa-input is-short" value={src} onChange={(e) => setSrc(e.target.value)}><option value="all">All</option><option value="server">Server</option><option value="tablet">Tablet</option></select>
        <label className="wa-check"><input type="checkbox" checked={problems} onChange={() => setProblems((v) => !v)} /> Problems only</label>
        <button className="rd-btn" onClick={load}>Refresh</button>
      </span>}>
      {err ? <p className="wa-error">{err}</p> : null}
      {lines === null ? <p className="wa-muted">Loading…</p> : shown.length === 0 ? <p className="wa-muted">No lines yet.</p> : (
        <div className="wa-table-wrap" style={{ maxHeight: 480, overflow: "auto" }}><table className="wa-table">
          <thead><tr><th>Time</th><th>From</th><th>Step</th><th>What happened</th></tr></thead>
          <tbody>{shown.map((l, i) => (
            <tr key={`${l.at}-${i}`}>
              <td style={{ whiteSpace: "nowrap" }}>{stamp(l.at)}</td>
              <td>{l.src}{l.level !== "info" ? <> <span className="wa-pill is-warn">{l.level}</span></> : null}</td>
              <td>{l.step}</td>
              <td style={{ wordBreak: "break-word" }}>{l.msg}</td>
            </tr>))}</tbody>
        </table></div>
      )}
    </Section>
  );
}

export default function LinkedInApply() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await getLinkedIn()); setError(""); } catch (e) { setError(errorMessage(e, "Could not load LinkedIn.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 20000);

  if (error && !data) return <div className="rd-page"><Section title="LinkedIn auto-apply"><p className="wa-error">{error}</p></Section></div>;
  if (!data) return <div className="rd-page"><Skeleton /></div>;
  const s = data.settings || {};
  const c = data.counts || {};
  const pending = data.questions.filter((q) => q.status === "pending");
  const known = data.questions.filter((q) => q.status !== "pending");
  const jobs = filter === "all" ? data.jobs : data.jobs.filter((j) => j.status === filter || (filter === "found" && j.status === "queued"));
  const pages = Math.max(1, Math.ceil(jobs.length / pageSize));
  const cur = Math.min(page, pages - 1);                       // the list can shrink under the page (a filter, a job leaving it)
  const shownJobs = jobs.slice(cur * pageSize, cur * pageSize + pageSize);
  const toggle = async (k) => {
    if (k === "submit" && !s.submit && !window.confirm("Really submit applications? Until now every form was filled and then closed without sending (dry run).")) return;
    setBusy(true);
    try { await saveLinkedInSettings({ [k]: !s[k] }); await load(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const searchNow = async () => {
    setBusy(true);
    try { const r = await runLinkedInSearchNow(); toast.success(`Search sent to the tablet: “${r.searching}”${r.location ? ` in ${r.location}` : ""}. The result appears in the Run log in a minute or two.`); await load(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const learn = async () => {
    setBusy(true);
    try { const r = await runLinkedInLearning(); toast.success(`Learned: ${r.learned.answered} answers known, ${r.learned.merged} merged, ${r.learned.promoted} trusted.`); await load(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <div className="rd-page wa-page">
      <header className="rd-pagehead"><h1>Job auto-apply: LinkedIn and Naukri</h1><p>The tablet searches LinkedIn (and Naukri) for jobs that fit your resume and fills their Easy Apply forms. Questions it cannot answer come to you in Telegram; the job waits, not sent, until you answer, and is then filled again. It learns every night.</p></header>
      {error ? <p className="wa-error">{error}</p> : null}

      <Section title={!s.enabled ? "Off" : s.submit ? "On: applying" : "On: dry run (fills forms, never submits)"}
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
        </div>
      </Section>

      {data.naukri ? <NaukriCard n={data.naukri} onSaved={load} counts={{
        applied: data.jobs.filter((j) => j.platform === "naukri" && j.status === "applied").length,
        inLine: data.jobs.filter((j) => j.platform === "naukri" && ["found", "queued"].includes(j.status)).length,
        ready: data.jobs.filter((j) => j.platform === "naukri" && j.status === "ready").length }} /> : null}

      {pending.length ? (
        <Section title="Questions waiting for you" subtitle="Answer here or in Telegram. Each answer is kept and used for every job that asks it.">
          <div className="wa-table-wrap"><table className="wa-table"><tbody>{pending.map((q) => <QuestionRow key={q.id} q={q} onSaved={load} />)}</tbody></table></div>
        </Section>
      ) : null}

      <Section title="Jobs" subtitle="Tap a job to see every step the tablet took." actions={
        <select className="wa-input is-short" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(0); }}>{FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}>
        {jobs.length === 0 ? <p className="wa-muted">Nothing here yet. When it is on, the tablet searches within a few minutes.</p> : (
          <div className="wa-table-wrap"><table className="wa-table">
            <thead><tr><th>Job</th><th>Status</th><th>Match</th><th>Updated</th></tr></thead>
            <tbody>{shownJobs.map((j) => <JobRow key={j.id} j={j} onChanged={load} />)}</tbody>
          </table></div>
        )}
        {jobs.length > 0 ? (
          <div className="wa-row" style={{ justifyContent: "space-between", flexWrap: "wrap", marginTop: 10 }}>
            <span className="wa-muted">{cur * pageSize + 1}–{Math.min(jobs.length, cur * pageSize + pageSize)} of {jobs.length}</span>
            <span className="wa-row" style={{ margin: 0 }}>
              <label className="wa-muted">Per page <select className="wa-input is-short" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(0); }}>{[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
              <button className="rd-btn" disabled={cur === 0} onClick={() => setPage(0)} aria-label="First page">«</button>
              <button className="rd-btn" disabled={cur === 0} onClick={() => setPage(cur - 1)}>Previous</button>
              <span className="wa-muted">Page {cur + 1} of {pages}</span>
              <button className="rd-btn" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>Next</button>
              <button className="rd-btn" disabled={cur >= pages - 1} onClick={() => setPage(pages - 1)} aria-label="Last page">»</button>
            </span>
          </div>
        ) : null}
      </Section>

      <Section title="What the model knows" subtitle={`${known.length} answered questions. ${s.lastLearn ? `Last learning ${when(s.lastLearn.at)}: merged ${s.lastLearn.merged}, trusted ${s.lastLearn.promoted}, ${s.lastLearn.titleWords || 0} title words weighted, ${s.lastLearn.rescored || 0} jobs re-scored${(s.lastLearn.learnedAvoid || []).length ? `, avoiding ${s.lastLearn.learnedAvoid.join(", ")}` : ""}.` : "It has not learned yet."}`}
        actions={<button className="rd-btn" disabled={busy} onClick={learn}>Learn now</button>}>
        {known.length === 0 ? <p className="wa-muted">Empty. It fills as forms are seen.</p> : (
          <div className="wa-table-wrap"><table className="wa-table">
            <thead><tr><th>Question</th><th>Answer</th><th>From</th><th /></tr></thead>
            <tbody>{known.map((q) => <QuestionRow key={q.id} q={q} onSaved={load} />)}</tbody>
          </table></div>
        )}
      </Section>

      <RunLog />

      <SettingsCard s={s} onSaved={load} />
    </div>
  );
}

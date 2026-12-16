import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getCompanyApplication, approveCompanyApplication, skipCompanyApplication, answerLinkedInQuestion, draftLinkedInAnswer } from "../../api/client";
import { Section } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import CompanyApplicationDetail from "./CompanyApplicationDetail";

/** One filled form asking to be sent: every answer on it, then Submit, Skip or Edit. */
export function ApprovalCard({ job, onChanged }) {
  const [data, setData] = useState(null);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => getCompanyApplication(job.id).then(setData).catch((e) => toast.error(errorMessage(e))), [job.id]);
  useEffect(() => { load(); }, [load]);

  const a = data?.application, progress = a?.progress || {};
  const fields = (progress.fields || []).filter((f) => f.kind !== "file" && f.value);
  const act = async (call, done) => {
    setBusy(true);
    try { await call(); toast.success(done); await onChanged(); }
    catch (e) { toast.error(errorMessage(e)); await load(); }
    finally { setBusy(false); }
  };

  return (
    <article className="job-ask">
      <header>
        <small className="job-from">Company site</small>
        <strong>{job.title}</strong>
        <span className="wa-muted">{job.company}{job.location ? ` · ${job.location}` : ""}{a?.resumeFileName ? ` · ${a.resumeFileName}` : ""}</span>
      </header>
      {!a ? <p className="wa-muted">Loading the answers…</p>
        : edit ? <CompanyApplicationDetail id={job.id} onChanged={onChanged} />
          : <dl className="job-ask__answers">{fields.map((f, i) => <div key={f.key || i}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>}
      <footer>
        <button className="rd-btn rd-btn--primary" disabled={busy || !progress.reviewHash || edit}
          onClick={() => act(() => approveCompanyApplication(job.id, progress.reviewHash), "Approved: the tablet will submit it.")}>✅ Submit</button>
        <button className="rd-btn" disabled={busy} onClick={() => act(() => skipCompanyApplication(job.id), "Skipped. Nothing was sent.")}>⏭ Skip</button>
        <button className="rd-btn" type="button" onClick={() => { setEdit(!edit); if (edit) load(); }}>{edit ? "Close edit" : "Edit answers"}</button>
        {job.link ? <a href={job.link} target="_blank" rel="noopener noreferrer">Job page ↗</a> : null}
      </footer>
    </article>
  );
}

/** One question a form asked that only you can answer. */
function QuestionCard({ q, onChanged }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (answer) => {
    if (!String(answer).trim()) return;
    setBusy(true);
    try { await answerLinkedInQuestion(q.id, String(answer).trim()); toast.success("Answer saved."); await onChanged(); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  // A written question gets its suggestion by itself; whatever you typed is left alone.
  useEffect(() => {
    if (!q.options.length && q.text.length > 60) draftLinkedInAnswer(q.id).then((r) => setValue((v) => v || r.draft || "")).catch(() => {});
  }, [q.id, q.options.length, q.text]);
  return (
    <article className="job-ask">
      <header><small className="job-from">{q.from}</small><strong>{q.text}</strong></header>
      {(q.about || []).map((j, i) => <span key={i} className="wa-muted">{j.title} · {j.company}{j.location ? ` · ${j.location}` : ""} · {j.pay || "pay not mentioned in the job"}{j.url ? <> · <a href={j.url} target="_blank" rel="noopener noreferrer">open job</a></> : null}</span>)}
      {q.options.length && (q.kind === "multi" || q.options.length > 12) ? (
        <form onSubmit={(e) => { e.preventDefault(); send(value); }}>
          {q.kind === "multi"
            ? <div style={{ maxHeight: 260, overflow: "auto" }}>{q.options.map((o) => <label key={o} style={{ display: "block" }}><input type="checkbox" checked={value.split("; ").includes(o)} onChange={(e) => setValue(q.options.filter((x) => (x === o ? e.target.checked : value.split("; ").includes(x))).join("; "))} /> {o}</label>)}</div>
            : <select className="wa-input" value={value} onChange={(e) => setValue(e.target.value)}><option value="">Choose…</option>{q.options.map((o) => <option key={o}>{o}</option>)}</select>}
          <button className="rd-btn rd-btn--primary" disabled={busy || !value}>Send</button>
        </form>
      ) : q.options.length ? (
        <footer>{q.options.map((o) => <button key={o} className="rd-btn" disabled={busy} onClick={() => send(o)}>{o}</button>)}</footer>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); send(value); }}>
          <textarea className="wa-input" rows={value.length > 90 ? 6 : 2} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Your answer" />
          <button className="rd-btn rd-btn--primary" disabled={busy || !value.trim()}>Send</button>
        </form>
      )}
    </article>
  );
}

/** A form the tablet could not finish: what it needs, and the job page to do it yourself. */
function NeedsInputCard({ j }) {
  return (
    <article className="job-ask">
      <header>
        <small className="job-from">Company site · needs your input</small>
        <strong>{j.title}</strong>
        <span className="wa-muted">{j.company}{j.location ? ` · ${j.location}` : ""}{j.resume ? ` · ${j.resume}` : ""}</span>
      </header>
      {j.note ? <p className="wa-muted">{j.note}</p> : null}
      <footer>{j.link ? <a href={j.link} target="_blank" rel="noopener noreferrer">Job page ↗</a> : null}</footer>
    </article>
  );
}

/** Everything Telegram is asking you, answerable here too. */
export default function WaitingForYou({ queue = [], questions = [], needsInput = [], onChanged }) {
  const approvals = queue.filter((j) => j.status === "awaiting_approval" && !j.approved);
  const pending = questions.filter((q) => q.status === "pending");
  const count = approvals.length + pending.length + needsInput.length;
  return (
    <Section id="waiting-for-you" title={`Waiting for you (${count})`} subtitle={count ? "The same requests Telegram sends. Check the answers before you press Submit." : "Nothing needs you right now."}>
      {approvals.map((j) => <ApprovalCard key={j.id} job={j} onChanged={onChanged} />)}
      {pending.map((q) => <QuestionCard key={q.id} q={q} onChanged={onChanged} />)}
      {needsInput.map((j) => <NeedsInputCard key={j.id} j={j} />)}
    </Section>
  );
}

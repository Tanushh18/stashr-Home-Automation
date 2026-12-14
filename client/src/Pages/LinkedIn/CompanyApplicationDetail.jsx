import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getCompanyApplication, editCompanyApplication, approveCompanyApplication, openApplicationResume } from "../../api/client";
import { Skeleton } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";

const when = (v) => v ? new Date(v).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "—";
const HIDDEN = "•••";

/** One application: the job, everything on the form (editable), what the site said and the history. */
export default function CompanyApplicationDetail({ id, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [edits, setEdits] = useState({});
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData(await getCompanyApplication(id)); setError(""); }
    catch (e) { setError(errorMessage(e, "Could not load this application.")); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (error) return <p className="wa-error">{error}</p>;
  if (!data) return <Skeleton lines={5} />;
  const a = data.application, p = data.posting, progress = a.progress || {}, submission = a.submission || {};
  const fields = (progress.fields || []).filter((f) => f.kind !== "file");
  const changed = Object.entries(edits).filter(([, v]) => v.trim()).map(([label, value]) => ({ label, value }));

  const save = async (resubmit) => {
    if (resubmit && ["submitted", "submission_unconfirmed"].includes(a.status)
      && !window.confirm("This application was already sent. Sending it again can create a duplicate application at the company. Send again?")) return;
    setBusy(true);
    try {
      await editCompanyApplication(a.id, { answers: changed, remember, resubmit });
      toast.success(resubmit ? "Saved. It is back in line and will be filled with your changes." : "Saved.");
      setEdits({});
      await load();
      onChanged();
    } catch (e) { toast.error(errorMessage(e, "Could not save.")); }
    finally { setBusy(false); }
  };
  const approve = async () => {
    setBusy(true);
    try { await approveCompanyApplication(a.id, progress.reviewHash); toast.success("Approved: the tablet will submit it."); await load(); onChanged(); }
    catch (e) { toast.error(errorMessage(e, "Could not approve.")); }
    finally { setBusy(false); }
  };

  return (
    <div className="job-detail">
      <dl className="job-facts">
        <div><dt>Company</dt><dd>{a.company}</dd></div>
        <div><dt>Location</dt><dd>{a.location || "—"}</dd></div>
        <div><dt>Resume used</dt><dd>{a.resumeFileName || "—"}{progress.resumeUploaded ? " ✓ attached" : ""}{a.resumeFileName ? (<>{" "}<button type="button" className="rd-btn" onClick={() => openApplicationResume(a.id, "pdf").catch((e) => toast.error(errorMessage(e, "Could not open the resume.")))}>View PDF</button>{a.resumeGenerated ? (<>{" "}<button type="button" className="rd-btn" onClick={() => openApplicationResume(a.id, "tex").catch((e) => toast.error(errorMessage(e, "Could not open the LaTeX.")))}>LaTeX</button></>) : null}</>) : null}</dd></div>
        <div><dt>Match score</dt><dd>{a.matchScore ?? "—"}</dd></div>
        <div><dt>Site</dt><dd>{a.ats} · found on {a.source}</dd></div>
        <div><dt>Submitted</dt><dd>{when(submission.intentAt)}</dd></div>
        <div><dt>Posted</dt><dd>{when(p?.postedAt)}</dd></div>
        <div><dt>Follow up</dt><dd>{when(a.followUpAt)}</dd></div>
      </dl>
      <p><a href={a.applyUrl || a.url} target="_blank" rel="noopener noreferrer">Open the job page ↗</a></p>
      {a.matchWhy ? <p className="wa-muted">{a.matchWhy}</p> : null}
      {p?.match?.missingMandatory?.length ? <p className="wa-muted">Skills the job asks for that your resume does not show: {p.match.missingMandatory.join(", ")}</p> : null}
      {submission.evidence?.text ? <p><strong>What the site said:</strong> <span className="wa-muted">{submission.evidence.text}</span></p> : null}
      {a.nextAction ? <p><strong>Next:</strong> {a.nextAction}</p> : null}
      {progress.blockers?.length ? <p className="wa-muted">{progress.blockers.map((b) => b.text).join(" · ")}</p> : null}

      <h4>What is on the form</h4>
      {!fields.length ? <p className="wa-muted">Not filled yet.</p> : (
        <div className="job-fields">{fields.map((f, i) => (
          <label key={f.key || i} className={!f.value && f.required ? "is-missing" : ""}>
            <span>{f.label}{f.required ? " *" : ""}<small>{f.source && f.source !== "none" ? ` from ${f.source}` : ""}</small></span>
            <input className="wa-input" value={edits[f.label] ?? (f.value === HIDDEN ? "" : f.value || "")}
              placeholder={f.value === HIDDEN ? "Hidden for privacy: type to change it" : f.required ? "Needs your answer" : "Left empty"}
              onChange={(e) => setEdits({ ...edits, [f.label]: e.target.value })} />
          </label>
        ))}</div>
      )}
      {fields.length ? (
        <div className="job-detail__actions">
          <label className="job-switch"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Use these answers on later forms too</label>
          <button className="rd-btn" disabled={busy || !changed.length} onClick={() => save(false)}>Save</button>
          <button className="rd-btn rd-btn--primary" disabled={busy} onClick={() => save(true)}>{changed.length ? "Save and submit again" : "Fill and submit again"}</button>
          {a.status === "awaiting_approval" && progress.reviewHash && !changed.length ? <button className="rd-btn rd-btn--primary" disabled={busy} onClick={approve}>Approve and submit</button> : null}
        </div>
      ) : null}

      <details><summary>History</summary>
        <ul className="job-log">{(a.logs || []).slice().reverse().map((l, i) => <li key={i}><time>{when(l.at)}</time> {l.msg}</li>)}</ul>
      </details>
    </div>
  );
}

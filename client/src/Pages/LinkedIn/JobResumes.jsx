import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getJobResumes, uploadJobResume, updateJobResume, deleteJobResume, downloadRoleResume, sendResumeToWhatsApp } from "../../api/client";
import { Section, Skeleton, Empty } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";

const CITIES = ["Gurugram", "Noida", "Delhi", "Bengaluru", "Hyderabad", "Pune", "Mumbai", "Chennai", "Remote"];
const toBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
const has = (list, value) => list.some((x) => x.toLowerCase() === value.toLowerCase());

/** A list you add to and remove from: job titles, or cities. */
function Tags({ label, hint, values, onChange, suggestions = [], placeholder }) {
  const [text, setText] = useState("");
  const add = (raw) => {
    const next = [...values];
    for (const v of String(raw).split(",").map((x) => x.trim()).filter(Boolean)) if (!has(next, v)) next.push(v);
    if (next.length !== values.length) onChange(next);
    setText("");
  };
  return (
    <div className="job-tags">
      <span className="job-tags__label">{label}</span>
      <div className="wa-chips">
        {values.map((v) => <button type="button" key={v} className="wa-chip is-on" title="Remove" onClick={() => onChange(values.filter((x) => x !== v))}>{v} ×</button>)}
        {suggestions.filter((v) => !has(values, v)).map((v) => <button type="button" key={v} className="wa-chip" onClick={() => add(v)}>+ {v}</button>)}
      </div>
      <div className="job-tags__add">
        <input className="wa-input" value={text} placeholder={placeholder} aria-label={label} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(text); } }} />
        <button type="button" className="rd-btn" disabled={!text.trim()} onClick={() => add(text)}>Add</button>
      </div>
      <small className="wa-muted">{hint}</small>
    </div>
  );
}

/** Type a job role (and, if you like, the company and the job text): a resume written for it is downloaded as PDF or LaTeX. */
function RoleResume() {
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState("");
  const make = async (format) => {
    if (!title.trim()) { toast.error("Type the job role first."); return; }
    setBusy(format);
    try {
      const r = await downloadRoleResume({ title: title.trim(), company: company.trim(), description }, format);
      toast.success(`Resume written for "${title.trim()}"${r.category ? ` (${r.category} version${r.matched ? `, matched: ${r.matched}` : ""})` : ""}.`);
    } catch (e) {
      toast.error(errorMessage(e, "Could not write the resume. Save your resume data first."));
    } finally { setBusy(""); }
  };
  const sendWhatsApp = async () => {
    setBusy("wa");
    try {
      const r = await sendResumeToWhatsApp(title.trim());
      toast.success(`${r.fileName || "Resume"} is going to your WhatsApp from the tablet.`);
    } catch (e) {
      toast.error(errorMessage(e, "Could not queue the resume on the tablet."));
    } finally { setBusy(""); }
  };
  return (
    <article className="job-resume" id="role-resume">
      <header><strong>Write a resume for a job role</strong><span className="wa-muted">Type the role; the resume is written for it from your saved resume data and downloaded.</span></header>
      <div className="job-tags__add">
        <input className="wa-input" value={title} placeholder="Job role, e.g. Python Backend Developer" aria-label="Job role" maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <input className="wa-input" value={company} placeholder="Company (optional)" aria-label="Company" maxLength={120} onChange={(e) => setCompany(e.target.value)} />
      </div>
      <textarea className="wa-input" rows={4} value={description} placeholder="Paste the job description (optional: the skills it asks for come first in the resume)" aria-label="Job description" maxLength={20000} onChange={(e) => setDescription(e.target.value)} />
      <footer>
        <button type="button" className="rd-btn rd-btn--primary" disabled={Boolean(busy)} onClick={() => make("pdf")}>{busy === "pdf" ? "Writing…" : "Download PDF"}</button>
        <button type="button" className="rd-btn" disabled={Boolean(busy)} onClick={() => make("tex")}>{busy === "tex" ? "Writing…" : "Download LaTeX"}</button>
        <button type="button" className="rd-btn" disabled={Boolean(busy)} onClick={sendWhatsApp}>{busy === "wa" ? "Queuing…" : "Send to my WhatsApp"}</button>
      </footer>
    </article>
  );
}

/** Your resumes: which jobs and which cities each one is sent to. */
export default function JobResumes() {
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setList((await getJobResumes()).resumes); setError(""); }
    catch (e) { setError(errorMessage(e, "Could not load your resumes.")); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (fn, done) => {
    setBusy(true);
    try { await fn(); if (done) toast.success(done); await load(); }
    catch (e) { toast.error(errorMessage(e, "Could not save the change.")); }
    finally { setBusy(false); }
  };
  const upload = async (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    for (const file of files) {
      if (file.size > 5 * 1024 * 1024) { toast.error(`${file.name} is larger than 5 MB.`); continue; }
      await act(async () => uploadJobResume({ fileName: file.name, label: file.name.replace(/\.(pdf|docx)$/i, ""), dataBase64: await toBase64(file) }), `Uploaded ${file.name}. Now add its job titles and cities.`);
    }
  };

  return (
    <Section id="job-resumes" title="Resumes" subtitle="One per kind of role. Each job gets the resume whose job titles and city fit it; new jobs are also searched for with these titles and cities."
      actions={<label className={"rd-btn rd-btn--primary" + (busy ? " is-busy" : "")}>Upload resume<input type="file" accept=".pdf,.docx" multiple hidden disabled={busy} onChange={upload} /></label>}>
      {error ? <p className="wa-error">{error}</p> : null}
      <RoleResume />
      {!list ? <Skeleton lines={4} /> : !list.length ? <Empty icon="📄" title="No resume yet">Upload a PDF or DOCX.</Empty> : (
        <div className="job-resume-list">{list.map((r) => (
          <article key={r.id} className={"job-resume" + (r.enabled ? "" : " is-off")}>
            <header>
              <input className="wa-input" defaultValue={r.label || r.fileName} aria-label="Resume name" maxLength={80}
                onBlur={(e) => { const label = e.target.value.trim(); if (label && label !== (r.label || r.fileName)) act(() => updateJobResume(r.id, { label })); }} />
              <span className="wa-muted">{r.fileName}{r.summary ? ` · ${r.summary.skills} skills read` : ""}{r.primary ? " · default" : ""}</span>
            </header>
            <Tags label="Job titles" values={r.categories || []} placeholder="e.g. Java Developer" hint="Used to pick this resume and to search. Separate several with commas."
              onChange={(categories) => act(() => updateJobResume(r.id, { categories }))} />
            <Tags label="Locations" values={r.locations || []} suggestions={CITIES} placeholder="Add another city" hint={(r.locations || []).length ? "Only jobs in these places get this resume." : "No city chosen: jobs anywhere in your countries."}
              onChange={(locations) => act(() => updateJobResume(r.id, { locations }))} />
            <footer>
              <label className="job-switch"><input type="checkbox" checked={r.enabled} disabled={busy} onChange={(e) => act(() => updateJobResume(r.id, { enabled: e.target.checked }))} /> Use this resume</label>
              {!r.primary ? <button className="rd-btn" disabled={busy} onClick={() => act(() => updateJobResume(r.id, { primary: true }), "Default resume changed.")}>Make default</button> : null}
              <button className="rd-btn" disabled={busy} onClick={() => { if (window.confirm(`Delete ${r.fileName}?`)) act(() => deleteJobResume(r.id), "Deleted."); }}>Delete</button>
            </footer>
          </article>
        ))}</div>
      )}
    </Section>
  );
}

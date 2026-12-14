import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getAppliedCompanies, openApplicationResume } from "../../api/client";
import { Section, Skeleton } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "../WhatsApp/WhatsAppSender.css";
import "./JobApply.css";

const day = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");

const VIA = { linkedin: "Easy Apply", naukri: "Naukri", company: "Company portal", you: "By you" };

/** The forms sent to one company: role, way, date, and the resume that went with a portal form. */
function Forms({ forms }) {
  const [err, setErr] = useState("");
  const open = (id, fmt) => openApplicationResume(id, fmt).catch((e) => setErr(errorMessage(e, "Could not open the resume.")));
  return (
    <div className="job-table-scroll">
      {err ? <p className="wa-error">{err}</p> : null}
      <table className="job-limits">
        <thead><tr><th>#</th><th>Role</th><th>Sent via</th><th>Date</th><th>Status</th><th>Resume sent</th></tr></thead>
        <tbody>
          {forms.map((f, i) => (
            <tr key={f.id}>
              <td>{forms.length - i}</td>
              <td>{f.link ? <a href={f.link} target="_blank" rel="noreferrer">{f.title}</a> : f.title}{f.location ? <span className="wa-muted job-roles">{f.location}</span> : null}</td>
              <td>{VIA[f.via] || f.via}</td>
              <td>{day(f.at)}</td>
              <td>{f.via === "linkedin" || f.via === "naukri" || f.confirmed ? "Sent" : "Not confirmed"}</td>
              <td>
                {f.hasResume ? (
                  <>
                    <span className="wa-muted">{f.resumeFileName}{f.resumeTailored ? " (written for this job)" : ""}</span>{" "}
                    <button type="button" className="rd-btn" onClick={() => open(f.applicationId, "pdf")}>View PDF</button>{" "}
                    {f.resumeTailored ? <button type="button" className="rd-btn" onClick={() => open(f.applicationId, "tex")}>LaTeX</button> : null}
                  </>
                ) : <span className="wa-muted">{f.via === "company" ? "not recorded" : "your saved LinkedIn resume"}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every company applied to, Easy Apply and company portal together, with search and pages. */
export default function AppliedCompanies() {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [openName, setOpenName] = useState("");

  useEffect(() => { const t = setTimeout(() => { setQ(typed.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [typed]);
  const load = useCallback(() => getAppliedCompanies({ page, q }).then((r) => { setData(r); setError(""); }).catch((e) => setError(errorMessage(e, "Could not load the companies."))), [page, q]);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 60000);

  const t = data?.totals;
  return (
    <div className="rd-page wa-page job-apply-page">
      <header className="rd-pagehead">
        <h1>Applied companies</h1>
        <p><Link to="/linkedin">← Jobs</Link></p>
      </header>
      {error ? <p className="wa-error">{error}</p> : null}
      <Section id="applied-companies" title={t ? `${t.total} applications to ${t.companies} companies` : "Applications"}
        subtitle={t ? `Easy Apply ${t.easy} · Company portal ${t.company}${t.unconfirmed ? ` · ${t.unconfirmed} not confirmed (not in the total)` : ""}` : ""}>
        <div className="wa-row">
          <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search company" aria-label="Search company" />
        </div>
        {!data ? <Skeleton lines={6} /> : !data.companies.length ? <p className="wa-muted">No company found.</p> : (
          <div className="job-table-scroll">
            <table className="job-limits">
              <thead><tr><th>Company</th><th>Forms sent</th><th>Easy Apply</th><th>Company portal</th><th>Not confirmed</th><th>Last applied</th></tr></thead>
              <tbody>
                {data.companies.map((c) => (
                  <React.Fragment key={c.name}>
                    <tr>
                      <th scope="row">
                        <button type="button" className="rd-btn" aria-expanded={openName === c.name} onClick={() => setOpenName(openName === c.name ? "" : c.name)}>{openName === c.name ? "▾" : "▸"}</button>{" "}
                        {c.name}<span className="wa-muted job-roles">{c.roles.join(" · ")}</span>
                      </th>
                      <td><b>{c.total}</b></td><td>{c.easy}</td><td>{c.company}</td><td>{c.unconfirmed || ""}</td><td>{day(c.last)}</td>
                    </tr>
                    {openName === c.name ? <tr><td colSpan={6}><Forms forms={c.forms || []} /></td></tr> : null}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.pages > 1 ? (
          <nav className="job-pager" aria-label="Pages">
            <button type="button" className="rd-btn" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>‹ Previous</button>
            <span className="wa-muted">Page {data.page} of {data.pages}</span>
            <button type="button" className="rd-btn" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}>Next ›</button>
          </nav>
        ) : null}
      </Section>
    </div>
  );
}

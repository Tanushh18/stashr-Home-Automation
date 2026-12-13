import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getAppliedCompanies } from "../../api/client";
import { Section, Skeleton } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "../WhatsApp/WhatsAppSender.css";
import "./JobApply.css";

const day = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");

/** Every company applied to, Easy Apply and company portal together, with search and pages. */
export default function AppliedCompanies() {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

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
              <thead><tr><th>Company</th><th>Easy Apply</th><th>Company portal</th><th>Not confirmed</th><th>Total</th><th>Last applied</th></tr></thead>
              <tbody>
                {data.companies.map((c) => (
                  <tr key={c.name}>
                    <th scope="row">{c.name}<span className="wa-muted job-roles">{c.roles.join(" · ")}</span></th>
                    <td>{c.easy}</td><td>{c.company}</td><td>{c.unconfirmed || ""}</td><td><b>{c.total}</b></td><td>{day(c.last)}</td>
                  </tr>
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

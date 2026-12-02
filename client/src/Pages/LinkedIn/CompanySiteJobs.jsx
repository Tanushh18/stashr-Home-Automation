import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getCompanySiteJobs, companySiteJobAction } from "../../api/client";
import { Section, Skeleton, Empty } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import { ago } from "../../lib/smartHome";
import "../Render/RenderDashboard.css";
import "../WhatsApp/WhatsAppSender.css";

/** Jobs that LinkedIn / Naukri send to the company's own website: one list to apply from yourself. */
export default function CompanySiteJobs() {
  const [jobs, setJobs] = useState(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try { const r = await getCompanySiteJobs(all ? "all" : ""); setJobs(r.jobs || []); setError(""); }
    catch (e) { setError(errorMessage(e, "Could not load the jobs.")); }
  }, [all]);
  useEffect(() => { load(); }, [load]);

  const act = async (j, action) => {
    setBusy(j.id);
    try {
      await companySiteJobAction(j.id, action);
      toast.success(action === "applied" ? `Marked applied: ${j.title}` : action === "hide" ? "Hidden" : "Back in the list");
      await load();
    } catch (e) { toast.error(errorMessage(e, "Could not update the job.")); }
    finally { setBusy(""); }
  };

  return (
    <div className="rd-page wa-page">
      <header className="rd-pagehead">
        <h1>Company-site jobs</h1>
        <p>Jobs from LinkedIn and Naukri that are not Easy Apply: they send you to the company's own careers site. Open one, apply there, then mark it applied here.</p>
      </header>
      <Section title={jobs ? `${jobs.length} job${jobs.length === 1 ? "" : "s"}` : "Jobs"}
        actions={<div className="wa-row">
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show applied and hidden</label>
          <button className="rd-btn" onClick={load}>Refresh</button>
        </div>}>
        {error ? <p className="wa-error">{error}</p> : null}
        {!jobs ? <Skeleton lines={6} /> : !jobs.length ? <Empty icon="🏢" title="No company-site jobs yet">When the tablet finds a job that applies on the company's website, it shows up here.</Empty> : (
          <div className="wa-table-wrap"><table className="wa-table">
            <thead><tr><th>Job</th><th>Company</th><th>Where</th><th>From</th><th>Found</th><th>Status</th><th /></tr></thead>
            <tbody>{jobs.map((j) => (
              <tr key={j.id}>
                <td><strong>{j.title}</strong></td>
                <td>{j.company}</td>
                <td>{j.location || "—"}</td>
                <td>{j.platform === "naukri" ? "Naukri" : "LinkedIn"}</td>
                <td>{j.updatedAt ? ago(j.updatedAt) : "—"}</td>
                <td>{j.status === "applied" ? "Applied" : j.status === "skipped" ? "Hidden" : "To apply"}</td>
                <td><div className="wa-row" style={{ flexWrap: "nowrap" }}>
                  <a className="rd-btn is-primary" href={j.link} target="_blank" rel="noopener noreferrer" title={j.direct ? "Open the company's apply page" : "No company link saved: opens the job search"}>{j.direct ? "Apply on site ↗" : "Find job ↗"}</a>
                  {j.status === "applied" || j.status === "skipped"
                    ? <button className="rd-btn" disabled={busy === j.id} onClick={() => act(j, "restore")}>Undo</button>
                    : <>
                      <button className="rd-btn" disabled={busy === j.id} onClick={() => act(j, "applied")}>Applied</button>
                      <button className="rd-btn" disabled={busy === j.id} onClick={() => act(j, "hide")}>Hide</button>
                    </>}
                </div></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
    </div>
  );
}

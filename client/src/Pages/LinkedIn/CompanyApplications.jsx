import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getCompanyApplications, retryCompanyApplication } from "../../api/client";
import { Section, Skeleton, Empty } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";

// Status -> [label, tile group]
const STATUS = {
  submitted: ["Submitted ✅", "sent"], submission_unconfirmed: ["Sent, not confirmed", "unconfirmed"], submitting: ["Submitting", "working"],
  filling: ["Filling the form", "working"], ready_to_apply: ["In line", "line"], awaiting_approval: ["Waiting for your approval", "you"],
  needs_input: ["Needs your answer", "you"], failed: ["Failed", "failed"]
};
const when = (v) => v ? new Date(v).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "—";

/** What the company-site applier on the tablet is doing: counts, and each application's latest update. */
export default function CompanyApplications() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setData(await getCompanyApplications()); setError(""); }
    catch (e) { setError(errorMessage(e, "Could not load the company-site applications.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 20000);
  const retry = async (a) => {
    try { await retryCompanyApplication(a.id); toast.success(`Back in line: ${a.title}`); await load(); }
    catch (e) { toast.error(errorMessage(e, "Could not retry.")); }
  };

  const rows = data?.applications || [];
  const count = (group) => rows.filter((a) => STATUS[a.status]?.[1] === group).length;
  return (
    <Section id="company-applications" title="Company career sites: live updates" subtitle="Applications the tablet fills on company career pages, newest first. Refreshes every 20 seconds."
      actions={<button className="rd-btn" onClick={load}>Refresh</button>}>
      {error ? <p className="wa-error">{error}</p> : null}
      {!data ? <Skeleton lines={5} /> : !rows.length ? <Empty icon="🏢" title="No company-site applications yet">They appear here as soon as a matching job is queued.</Empty> : <>
        <div className="job-count-grid">
          {[["Submitted", "sent", "is-success"], ["Not confirmed", "unconfirmed", ""], ["Working now", "working", "is-active"], ["In line", "line", ""], ["Waiting for you", "you", ""], ["Failed", "failed", ""]].map(([label, group, tone]) => (
            <div key={group} className={"job-count-tile " + tone}><b>{count(group)}</b><span>{label}</span></div>
          ))}
        </div>
        <div className="wa-table-wrap"><table className="wa-table">
          <thead><tr><th>Updated</th><th>Job</th><th>Status</th><th>Latest update</th></tr></thead>
          <tbody>{rows.map((a) => (
            <tr key={a.id}>
              <td>{when(a.updatedAt)}</td>
              <td><a href={a.url || a.applyUrl} target="_blank" rel="noopener noreferrer"><strong>{a.title}</strong></a><br /><span className="wa-muted">{a.company}{a.source === "linkedin" ? " · from LinkedIn" : ""}</span></td>
              <td>{STATUS[a.status]?.[0] || a.status.replace(/_/g, " ")}</td>
              <td className="wa-muted">{(a.status === "failed" ? a.error?.message : a.nextAction) || "—"}{a.status === "failed" ? <> <button className="rd-btn" onClick={() => retry(a)}>Try again</button></> : null}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </>}
    </Section>
  );
}

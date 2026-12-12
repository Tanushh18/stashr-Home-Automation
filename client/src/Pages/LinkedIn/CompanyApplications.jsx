import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getCompanyApplications, getJobQueue, retryCompanyApplication } from "../../api/client";
import { Section, Skeleton, Empty } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import CompanyApplicationDetail from "./CompanyApplicationDetail";
import Paged from "./Paged";

// Status -> [label, tile group]
const STATUS = {
  submitted: ["Submitted ✅", "sent"], submission_unconfirmed: ["Sent, not confirmed", "unconfirmed"], submitting: ["Submitting", "working"],
  filling: ["Filling the form", "working"], ready_to_apply: ["In line", "line"], awaiting_approval: ["Waiting for your approval", "you"],
  needs_input: ["Needs your answer", "you"]
};
const GROUPS = [["Submitted", "sent", "is-success"], ["Not confirmed", "unconfirmed", ""], ["Working now", "working", "is-active"], ["In line", "line", ""], ["Waiting for you", "you", ""]];
const when = (v) => v ? new Date(v).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "—";

/** The line the tablet works through, and where the next jobs come from. */
function Queue({ queue }) {
  if (!queue) return null;
  const c = queue.counts;
  return (
    <Section id="job-queue" title="Queue" subtitle={`New jobs join by themselves. ${queue.sources} company career boards, last read ${when(queue.lastSearchedAt)}.`}>
      <div className="job-count-grid">
        {[["Company sites, today", c.companyToday], ["Company sites, in all", c.companyTotal], ["Easy Apply, today", c.easyApplyToday], ["Easy Apply, in all", c.easyApplyTotal]].map(([label, value]) => (
          <div key={label} className="job-count-tile"><b>{value}</b><span>Submitted: {label}</span></div>
        ))}
      </div>
      <details className="job-fold">
      <summary>Next in line: {queue.company.length} company, {queue.linkedinCount} LinkedIn</summary>
      <div className="job-queues">
        <div>
          <h4>Company sites next ({queue.company.length})</h4>
          {!queue.company.length ? <p className="wa-muted">Nothing in line. It fills again as matching jobs are found.</p> :
            <Paged items={queue.company}>{(rows, first) => <ol className="job-queue" start={first + 1}>{rows.map((j) => <li key={j.id}><strong>{j.title}</strong><span className="wa-muted">{j.company} · {j.location || "location not given"} · {j.resume || "no resume"}{j.status === "filling" || j.status === "submitting" ? " · on the tablet now" : ""}</span></li>)}</ol>}</Paged>}
        </div>
        <div>
          <h4>LinkedIn next ({queue.linkedinCount})</h4>
          {!queue.linkedin.length ? <p className="wa-muted">Nothing in line.</p> :
            <Paged items={queue.linkedin}>{(rows, first) => <ol className="job-queue" start={first + 1}>{rows.map((j) => <li key={j.id}><strong>{j.title}</strong><span className="wa-muted">{j.company} · {j.location || "—"}{j.companySite ? " · company site" : " · Easy Apply"}</span></li>)}</ol>}</Paged>}
        </div>
      </div>
      </details>
    </Section>
  );
}

/** Every company-site application: counts, a filter, and each one in full. */
export default function CompanyApplications() {
  const [data, setData] = useState(null);
  const [queue, setQueue] = useState(null);
  const [error, setError] = useState("");
  const [group, setGroup] = useState("");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get("application") || "");
  const load = useCallback(async () => {
    try {
      const [list, q] = await Promise.all([getCompanyApplications(), getJobQueue()]);
      setData(list); setQueue(q); setError("");
    } catch (e) { setError(errorMessage(e, "Could not load the company-site applications.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 20000);
  const retry = async (a) => {
    try { await retryCompanyApplication(a.id); toast.success(`Back in line: ${a.title}`); await load(); }
    catch (e) { toast.error(errorMessage(e, "Could not retry.")); }
  };

  // Failed ones are removed by the server; skipped and removed ones are not listed.
  const rows = (data?.applications || []).filter((a) => STATUS[a.status] || a.id === open);
  const needle = search.trim().toLowerCase();
  const shown = rows.filter((a) => a.id === open || ((!group || STATUS[a.status]?.[1] === group) && (!needle || `${a.title} ${a.company} ${a.location}`.toLowerCase().includes(needle))));
  return (
    <>
      <Queue queue={queue} />
      <Section id="company-applications" title="Company career sites: applications" subtitle="Press a job to see everything that was filled, correct it and send it again. Refreshes every 20 seconds."
        actions={<button className="rd-btn" onClick={load}>Refresh</button>}>
        {error ? <p className="wa-error">{error}</p> : null}
        {!data ? <Skeleton lines={5} /> : !rows.length ? <Empty icon="🏢" title="No company-site applications yet">They appear here as soon as a matching job is queued.</Empty> : <>
          <div className="job-count-grid">
            {GROUPS.map(([label, key, tone]) => (
              <button type="button" key={key} aria-pressed={group === key} className={"job-count-tile " + tone + (group === key ? " is-picked" : "")} onClick={() => setGroup(group === key ? "" : key)}>
                <b>{rows.filter((a) => STATUS[a.status]?.[1] === key).length}</b><span>{label}</span>
              </button>
            ))}
          </div>
          <input className="wa-input" placeholder="Search by job, company or city" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Paged key={group + needle} items={shown}>{(rows) => <ul className="job-apps">{rows.map((a) => (
            <li key={a.id} className={open === a.id ? "is-open" : ""}>
              <button type="button" className="job-app" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? "" : a.id)}>
                <span><strong>{a.title}</strong><span className="wa-muted">{a.company} · {a.location || "—"} · {a.resumeFileName || "no resume"}</span></span>
                <span className="job-app__state"><span className="rd-pill">{STATUS[a.status]?.[0] || a.status.replace(/_/g, " ")}</span><time className="wa-muted">{when(a.updatedAt)}</time></span>
              </button>
              {a.status === "needs_input" ? <button className="rd-btn" onClick={() => retry(a)}>Fill again</button> : null}
              {open === a.id ? <CompanyApplicationDetail id={a.id} onChanged={load} /> : null}
            </li>
          ))}</ul>}</Paged>
        </>}
      </Section>
    </>
  );
}

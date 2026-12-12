import React, { useEffect, useState } from "react";
import { getJobFacts } from "../../api/client";
import { errorMessage } from "../Render/renderUtils";
import { Skeleton } from "../Render/RenderUi";
import Paged from "./Paged";

/** What every form is filled from, loaded when opened. */
export default function JobFacts() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (shown && !data) getJobFacts().then(setData).catch((e) => setError(errorMessage(e, "Could not load your information.")));
  }, [shown, data]);
  return (
    <details className="job-apply-settings" onToggle={(e) => setShown(e.currentTarget.open)}>
      <summary>Information used in forms</summary>
      {error ? <p className="wa-error">{error}</p> : !data ? <Skeleton lines={5} /> : <div className="job-facts">
        <p className="wa-muted">Every answer is checked against this before it is sent. What is not here is asked, never made up.</p>
        {data.sheet.map((g) => (
          <div key={g.group}>
            <h4>{g.group}</h4>
            <dl>{g.rows.map(([label, value, from]) => <div key={label}><dt>{label}</dt><dd>{value} <span className="rd-pill">{from}</span></dd></div>)}</dl>
          </div>
        ))}
        {data.corrected.length ? <div>
          <h4>Saved answers that are not used as saved ({data.corrected.length})</h4>
          <Paged items={data.corrected} size={8}>{(rows) => <ul className="job-corrected">{rows.map((c) => <li key={c.question}><strong>{c.question}</strong><span className="wa-muted">saved: {c.saved} · used: {c.used} · {c.why}</span></li>)}</ul>}</Paged>
        </div> : null}
      </div>}
    </details>
  );
}

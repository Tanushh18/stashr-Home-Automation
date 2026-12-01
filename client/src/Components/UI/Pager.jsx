import React from "react";
import "./Pager.css";

/** Shared server-backed pagination controls. */
export default function Pager({ page, pages = 1, total = null, pageSize, shown = 0, hasMore = false, sizes = [10, 25, 50, 100], loading = false, onPage, onSize }) {
  const known = Number.isFinite(total);
  const canNext = known ? page < pages : Boolean(hasMore);
  const from = shown ? (page - 1) * pageSize + 1 : 0;
  const to = shown ? (page - 1) * pageSize + shown : 0;
  return (
    <nav className="st-pager" aria-label="Pagination">
      <span className="st-pager__meta">{shown ? from + "–" + to + (known ? " of " + total : "") : "No rows"}</span>
      <div className="st-pager__controls">
        {onSize ? <label className="st-pager__size">Per page <select value={pageSize} disabled={loading} onChange={(e) => onSize(Number(e.target.value))}>{sizes.map((n) => <option key={n} value={n}>{n}</option>)}</select></label> : null}
        <button type="button" className="rd-btn" disabled={loading || page <= 1} onClick={() => onPage(1)} aria-label="First page">«</button>
        <button type="button" className="rd-btn" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <span className="st-pager__meta">{"Page " + page + (known ? " of " + pages : "")}</span>
        <button type="button" className="rd-btn" disabled={loading || !canNext} onClick={() => onPage(page + 1)}>Next</button>
        {known ? <button type="button" className="rd-btn" disabled={loading || page >= pages} onClick={() => onPage(pages)} aria-label="Last page">»</button> : null}
      </div>
    </nav>
  );
}

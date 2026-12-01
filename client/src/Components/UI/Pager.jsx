import React from "react";

/**
 * One pager for every long table. The server pages the data (page, pageSize, total); this only draws the controls.
 *   total: the whole count, or null when the list only knows "there is more" (then pass hasMore).
 *   shown: how many rows this page holds (for the "26–50 of 112" counter).
 * Styled with the wa-* / rd-* classes the sender pages already load.
 */
export default function Pager({ page, pages = 1, total = null, pageSize, shown = 0, hasMore = false, sizes = [10, 25, 50, 100], loading = false, onPage, onSize }) {
  const known = Number.isFinite(total);
  const canNext = known ? page < pages : Boolean(hasMore);
  const from = shown ? (page - 1) * pageSize + 1 : 0;
  const to = shown ? (page - 1) * pageSize + shown : 0;
  return (
    <div className="wa-row" style={{ justifyContent: "space-between", flexWrap: "wrap", marginTop: 10 }}>
      <span className="wa-muted">{shown ? `${from}–${to}${known ? ` of ${total}` : ""}` : "No rows"}</span>
      <span className="wa-row" style={{ margin: 0 }}>
        {onSize ? <label className="wa-muted">Per page <select className="wa-input is-short" value={pageSize} disabled={loading} onChange={(e) => onSize(Number(e.target.value))}>{sizes.map((n) => <option key={n} value={n}>{n}</option>)}</select></label> : null}
        <button type="button" className="rd-btn" disabled={loading || page <= 1} onClick={() => onPage(1)} aria-label="First page">«</button>
        <button type="button" className="rd-btn" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <span className="wa-muted">Page {page}{known ? ` of ${pages}` : ""}</span>
        <button type="button" className="rd-btn" disabled={loading || !canNext} onClick={() => onPage(page + 1)}>Next</button>
        {known ? <button type="button" className="rd-btn" disabled={loading || page >= pages} onClick={() => onPage(pages)} aria-label="Last page">»</button> : null}
      </span>
    </div>
  );
}

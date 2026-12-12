import React, { useState } from "react";

/** A long list, a page at a time. children(rows, firstIndex) draws the rows. */
export default function Paged({ items, size = 10, children }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const at = Math.min(page, pages - 1);
  return (
    <>
      {children(items.slice(at * size, (at + 1) * size), at * size)}
      {pages > 1 ? (
        <nav className="job-pager" aria-label="Pages">
          <button type="button" className="rd-btn" disabled={at === 0} onClick={() => setPage(at - 1)}>‹ Previous</button>
          <span className="wa-muted">Page {at + 1} of {pages} · {items.length} in all</span>
          <button type="button" className="rd-btn" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next ›</button>
        </nav>
      ) : null}
    </>
  );
}

import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { DIRECTORY_CATEGORIES, ROUTE_CATALOG, ROUTE_KIND_LABEL } from "../../lib/routeCatalog";
import "./AppIndex.css";

const KIND_CLASS = {
  route: "page",
  section: "section",
  dynamic: "dynamic",
  alias: "alias",
  wildcard: "wildcard",
  system: "system",
};

export default function AppIndex() {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [kind, setKind] = useState("all");
  const [page, setPage] = useState(1);
  const pageSize = 36;
  const kinds = [["all", "All destination types"], ["route", "Pages"], ["section", "Direct section links"], ["dynamic", "Needs data / ID"], ["alias", "Redirects"], ["wildcard", "App paths"], ["system", "System routes"]];
  const normalized = query.trim().toLowerCase();
  const visible = useMemo(() => ROUTE_CATALOG.filter((item) => {
    const inCategory = category === "All" || item.category === category;
    const inKind = kind === "all" || item.kind === kind;
    const haystack = [item.title, item.path, item.description, item.access, item.keywords, item.category].join(" ").toLowerCase();
    return inCategory && inKind && (!normalized || haystack.includes(normalized));
  }), [category, kind, normalized]);

  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  useEffect(() => { setPage(1); }, [normalized, category, kind]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);
  const pageItems = useMemo(() => visible.slice((page - 1) * pageSize, page * pageSize), [visible, page]);

  const groups = useMemo(() => {
    const byCategory = new Map();
    for (const item of pageItems) {
      if (!byCategory.has(item.category)) byCategory.set(item.category, []);
      byCategory.get(item.category).push(item);
    }
    return DIRECTORY_CATEGORIES.filter((name) => byCategory.has(name)).map((name) => [name, byCategory.get(name)]);
  }, [pageItems]);

  const screenCount = ROUTE_CATALOG.filter((item) => !item.path.includes("#") && !["section", "system"].includes(item.kind)).length;
  const deepCount = ROUTE_CATALOG.filter((item) => item.kind === "section" || item.category === "In-page destinations").length;

  return (
    <main className="page app-index" aria-labelledby="app-index-title">
      <div className="ui-page">
        <header className="app-index__hero">
          <div>
            <p className="app-index__eyebrow">STASHR / NAVIGATION DIRECTORY</p>
            <h1 id="app-index-title">Every Stashr destination, in one place.</h1>
            <p>Search the full route map, open any screen directly, or jump into a page’s smaller sections. Some destinations need a real record ID/token or only appear when matching data exists.</p>
          </div>
          <div className="app-index__stats" aria-label="Directory summary">
            <div><strong>{screenCount}</strong><span>Routes & app paths</span></div>
            <div><strong>{deepCount}</strong><span>Deep links & sections</span></div>
            <div><strong>{ROUTE_CATALOG.length}</strong><span>Indexed destinations</span></div>
          </div>
        </header>

        <section className="app-index__tools" aria-label="Search and filter destinations">
          <label className="app-index__search">
            <span aria-hidden="true">⌕</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search any page, route, feature or function…" aria-label="Search Stashr destinations" />
            {query ? <button type="button" onClick={() => setQuery("")} aria-label="Clear search">×</button> : null}
          </label>
          <div className="app-index__filters" role="group" aria-label="Filter by category">
            <button type="button" className={category === "All" ? "is-active" : ""} onClick={() => setCategory("All")}>All areas <span>{ROUTE_CATALOG.length}</span></button>
            {DIRECTORY_CATEGORIES.map((name) => {
              const count = ROUTE_CATALOG.filter((item) => item.category === name).length;
              return <button type="button" key={name} className={category === name ? "is-active" : ""} onClick={() => setCategory(name)}>{name}<span>{count}</span></button>;
            })}
          </div>
          <div className="app-index__control-row">
            <label className="app-index__type-filter">Destination type
              <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Filter by destination type">
                {kinds.map(([value, label]) => <option key={value} value={value}>{label}{value === "all" ? "" : ` · ${ROUTE_CATALOG.filter((item) => item.kind === value).length}`}</option>)}
              </select>
            </label>
            <p className="app-index__result" aria-live="polite">{visible.length} destination{visible.length === 1 ? "" : "s"} shown{normalized ? ` for “${query.trim()}”` : ""}</p>
            {(normalized || category !== "All" || kind !== "all") ? <button type="button" className="app-index__reset" onClick={() => { setQuery(""); setCategory("All"); setKind("all"); }}>Reset filters</button> : null}
          </div>
        </section>

        {visible.length > pageSize ? (
          <nav className="app-index__pagination" aria-label="Destination pages">
            <span>Showing <b>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, visible.length)}</b> of {visible.length}</span>
            <div>
              <button type="button" onClick={() => setPage(1)} disabled={page <= 1}>First</button>
              <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>Previous</button>
              <strong aria-live="polite">Page {page} of {pageCount}</strong>
              <button type="button" onClick={() => setPage((p) => Math.min(pageCount, p + 1))} disabled={page >= pageCount}>Next</button>
              <button type="button" onClick={() => setPage(pageCount)} disabled={page >= pageCount}>Last</button>
            </div>
          </nav>
        ) : null}

        {groups.length ? (
          <div className="app-index__groups">
            {groups.map(([name, items]) => (
              <section className="app-index__group" key={name} aria-labelledby={`app-index-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`}>
                <header className="app-index__group-head">
                  <div><span>{String(DIRECTORY_CATEGORIES.indexOf(name) + 1).padStart(2, "0")}</span><h2 id={`app-index-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`}>{name}</h2></div>
                  <small>{items.length} destination{items.length === 1 ? "" : "s"}</small>
                </header>
                <div className="app-index__grid">
                  {items.map((item) => (
                    <article className={`app-index__item app-index__item--${KIND_CLASS[item.kind] || "page"}`} key={item.path}>
                      <div className="app-index__item-top">
                        <span className={`app-index__kind app-index__kind--${KIND_CLASS[item.kind] || "page"}`}>{ROUTE_KIND_LABEL[item.kind] || "Page"}</span>
                        <span className="app-index__access">{item.access}</span>
                      </div>
                      <h3>{item.title}</h3>
                      <p>{item.description}</p>
                      <code>{item.path}</code>
                      <Link className="app-index__open" to={item.openTo}>
                        {item.kind === "dynamic" ? "Open parent page" : item.kind === "system" ? "Open directory" : item.kind === "section" ? "Open section" : item.kind === "alias" ? "Open redirect" : "Open page"}
                        <span aria-hidden="true">↗</span>
                      </Link>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="app-index__empty"><strong>No destinations match this search.</strong><span>Try a different feature name or clear the category filter.</span><button type="button" className="btn btn--quiet" onClick={() => { setQuery(""); setCategory("All"); setKind("all"); }}>Clear filters</button></div>
        )}
        {visible.length > pageSize ? (
          <nav className="app-index__pagination" aria-label="Destination pages">
            <span>Showing <b>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, visible.length)}</b> of {visible.length}</span>
            <div>
              <button type="button" onClick={() => setPage(1)} disabled={page <= 1}>First</button>
              <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>Previous</button>
              <strong aria-live="polite">Page {page} of {pageCount}</strong>
              <button type="button" onClick={() => setPage((p) => Math.min(pageCount, p + 1))} disabled={page >= pageCount}>Next</button>
              <button type="button" onClick={() => setPage(pageCount)} disabled={page >= pageCount}>Last</button>
            </div>
          </nav>
        ) : null}
        <footer className="app-index__footer">
          <span>Route patterns are listed exactly as registered in the app. Items marked “Needs ID / token” require a real record or share token.</span>
          <Link to="/dashboard">Back to Stashr Overview ↗</Link>
        </footer>
      </div>
    </main>
  );
}

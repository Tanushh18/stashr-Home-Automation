import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { DIRECTORY_CATEGORIES, ROUTE_CATALOG, ROUTE_KIND_LABEL } from "../../lib/routeCatalog";
import "./FunctionDirectory.css";

export default function FunctionDirectory() {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [expanded, setExpanded] = useState(() => new Set(["Overview", "Vault & account", "Home & automation"]));
  const needle = query.trim().toLowerCase();

  const visible = useMemo(() => ROUTE_CATALOG.filter((item) => {
    if (kind !== "all" && item.kind !== kind) return false;
    const haystack = [item.title, item.path, item.description, item.access, item.keywords, item.category].join(" ").toLowerCase();
    return !needle || haystack.includes(needle);
  }), [needle, kind]);

  const groups = useMemo(() => DIRECTORY_CATEGORIES
    .map((category) => [category, visible.filter((item) => item.category === category)])
    .filter(([, items]) => items.length), [visible]);

  const toggle = (category) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(category)) next.delete(category);
    else next.add(category);
    return next;
  });

  return (
    <section id="dashboard-all-functions" className="fd-section" aria-labelledby="fd-title">
      <header className="fd-heading">
        <div>
          <p className="ov-eyebrow">ALL FUNCTIONS / ROUTE DIRECTORY</p>
          <h2 id="fd-title">Every Stashr function</h2>
          <p>All screens, sub-pages and direct section links, organised by area. Search once and jump straight to the exact destination.</p>
        </div>
        <div className="fd-total"><strong>{ROUTE_CATALOG.length}</strong><span>indexed destinations</span></div>
      </header>

      <div className="fd-tools">
        <label className="fd-search">
          <span aria-hidden="true">⌕</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search any function, page, route or setting…" aria-label="Search all Stashr functions" />
          {query ? <button type="button" onClick={() => setQuery("")} aria-label="Clear search">×</button> : null}
        </label>
        <label className="fd-kind">
          <span>Destination type</span>
          <select value={kind} onChange={(event) => setKind(event.target.value)} aria-label="Filter destination type">
            <option value="all">All types</option>
            <option value="route">Pages</option>
            <option value="section">Direct section links</option>
            <option value="dynamic">Needs data / ID</option>
            <option value="alias">Redirects</option>
            <option value="wildcard">App paths</option>
            <option value="system">System routes</option>
          </select>
        </label>
        <span className="fd-result" aria-live="polite">{visible.length} of {ROUTE_CATALOG.length} destinations</span>
      </div>

      {groups.length ? (
        <div className="fd-groups">
          {groups.map(([category, items]) => {
            const open = needle ? true : expanded.has(category);
            return (
              <section className={"fd-group " + (open ? "is-open" : "")} key={category}>
                <button type="button" className="fd-group-toggle" aria-expanded={open} onClick={() => toggle(category)}>
                  <span className="fd-group-number">{String(DIRECTORY_CATEGORIES.indexOf(category) + 1).padStart(2, "0")}</span>
                  <span className="fd-group-name"><strong>{category}</strong><small>{items.length} destination{items.length === 1 ? "" : "s"}</small></span>
                  <span className="fd-group-chevron" aria-hidden="true">{open ? "−" : "+"}</span>
                </button>
                {open ? (
                  <div className="fd-items">
                    {items.map((item) => (
                      <article className="fd-item" key={item.path}>
                        <div className="fd-item-main">
                          <div className="fd-item-title"><strong>{item.title}</strong><span>{ROUTE_KIND_LABEL[item.kind] || "Page"}</span></div>
                          <p>{item.description}</p>
                          <code>{item.path}</code>
                        </div>
                        <Link className="fd-open" to={item.openTo}>{item.kind === "dynamic" ? "Open parent" : item.kind === "section" ? "Open section" : "Open"} <span aria-hidden="true">↗</span></Link>
                      </article>
                    ))}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="fd-empty"><strong>No matching function.</strong><span>Try another keyword or change the destination type.</span></div>
      )}
      <footer className="fd-footer"><span>Routes requiring a real ID or token open their parent page so you can choose a valid record.</span><Link to="/settings">Settings and integrations ↗</Link></footer>
    </section>
  );
}

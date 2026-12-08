import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "react-toastify";
import { API_URL, checkServer, getAllRenderServers } from "../../api/client";
import { useVault } from "../../state/vault";
import { collectServers, filterRows, groupByProject, isProblem, summarize } from "../../lib/projectServers";
import "./ProjectServers.css";

const bare = (u) => String(u || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
const CHECK_GAP_MS = 2100;          // the check route allows 30 a minute

function RenderChip({ r }) {
  if (!r) return <span className="ps-chip ps-chip--muted" title="Not found in the Render / hosting accounts connected to Stashr">no host info</span>;
  return (
    <span className={`ps-chip ${r.suspended ? "is-bad" : "is-ok"}`} title={[r.name, r.account].filter(Boolean).join(" · ")}>
      {r.provider} · {r.suspended ? "suspended" : "active"}{r.plan ? ` · ${r.plan}` : ""}{r.region ? ` · ${r.region}` : ""}
    </span>
  );
}

function Dot({ s }) {
  const state = s?.state;
  return <span className={`ps-dot ${state === "up" ? "is-up" : state === "down" ? "is-down" : ""}`} title={state === "up" ? "Answered" : state === "down" ? "No answer" : "Not checked yet"} aria-label={state === "up" ? "up" : state === "down" ? "down" : "not checked"} />;
}

/** Every server set up from Projects (each project's Servers tab) in one place: on/off, automatic or manual, its public list, its host, and a live check. */
export default function ProjectServers() {
  const { projects, profile } = useVault();
  const isAdmin = Boolean(profile?.isAdmin);
  const [render, setRender] = useState([]);
  const [renderNote, setRenderNote] = useState("");
  const [status, setStatus] = useState({});
  const [checking, setChecking] = useState(false);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState("all");
  const stop = useRef(false);

  const loadRender = useCallback(async (refresh = false) => {
    try { setRender((await getAllRenderServers({ refresh })).servers || []); setRenderNote(""); } catch { setRenderNote("Host details (Render) could not be loaded."); }
  }, []);
  useEffect(() => { void loadRender(); return () => { stop.current = true; }; }, [loadRender]);

  const rows = useMemo(() => collectServers(projects, render), [projects, render]);
  const sum = useMemo(() => summarize(rows, status), [rows, status]);
  const shown = useMemo(() => filterRows(rows, { q, only }, status), [rows, q, only, status]);
  const groups = useMemo(() => groupByProject(shown), [shown]);

  const checkAll = async () => {
    stop.current = false; setChecking(true);
    const urls = [...new Set(rows.map((r) => r.url))];
    for (let i = 0; i < urls.length && !stop.current; i++) {
      const url = urls[i];
      try { const res = await checkServer(url); setStatus((s) => ({ ...s, [url]: { state: res.data?.ok ? "up" : "down", at: Date.now() } })); }
      catch (e) {
        if (e?.response?.status === 429) { toast.info("Too many checks: wait a minute, then check again."); break; }
        setStatus((s) => ({ ...s, [url]: { state: "down", at: Date.now() } }));
      }
      if (i < urls.length - 1) await new Promise((r) => setTimeout(r, CHECK_GAP_MS));
    }
    setChecking(false);
  };

  return (
    <main className="ps-page">
      <header className="ps-head">
        <div>
          <h1>Project servers</h1>
          <p className="ps-dim">The backend servers you set up from <Link to="/projects">Projects</Link> (each project's Servers tab), all in one place. Change one inside its project; the switched-on ones are what the apps read from the public list.</p>
        </div>
        <div className="ps-actions">
          <button type="button" className="ps-btn" onClick={() => loadRender(true)}>Refresh host info</button>
          <button type="button" className="ps-btn ps-btn--main" disabled={!isAdmin || checking || !rows.length} onClick={checkAll} title={isAdmin ? "Ask every server if it answers" : "Checking servers is for the admin"}>{checking ? "Checking…" : "Check all"}</button>
        </div>
      </header>
      {renderNote && <p className="ps-note">{renderNote}</p>}

      <section id="project-servers-summary" className="ps-kpis">
        <div><span>Servers</span><b>{sum.servers}</b><small>in {sum.projects} project{sum.projects === 1 ? "" : "s"}</small></div>
        <div><span>Switched on</span><b>{sum.enabled}</b><small>{sum.off} off · {sum.auto} automatic · {sum.manual} manual</small></div>
        <div><span>Need a look</span><b className={sum.problems ? "ps-bad" : ""}>{sum.problems}</b><small>{sum.down} not answering · {sum.suspended} suspended</small></div>
        <div><span>Public lists</span><b>{sum.lists}</b><small>{sum.up} answered · {sum.unchecked} not checked</small></div>
      </section>

      <section id="project-servers-filters" className="ps-filters">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search project, address, list or host" aria-label="Search servers" />
        <select value={only} onChange={(e) => setOnly(e.target.value)} aria-label="Show">
          <option value="all">All servers</option>
          <option value="problems">Need a look</option>
          <option value="off">Switched off</option>
          <option value="auto">Automatic (from Render)</option>
          <option value="manual">Added by hand</option>
        </select>
        <span className="ps-dim">{shown.length} of {rows.length}</span>
      </section>

      {rows.length === 0 && (
        <section className="ps-card"><p className="ps-dim">No server is set up from a project yet. Open a project and use its <b>Servers</b> tab: servers of its Render repo appear by themselves.</p><Link className="ps-btn" to="/projects">Go to Projects</Link></section>
      )}
      {rows.length > 0 && groups.length === 0 && <section className="ps-card"><p className="ps-dim">Nothing matches this filter.</p></section>}

      {groups.map((g) => (
        <section id={"project-server-project-" + g.id} key={g.id} className="ps-card">
          <div className="ps-proj">
            <Link className="ps-proj-name" to={`/projects/${g.id}#servers`}>{g.name}</Link>
            {g.hosting && <span className="ps-chip">{g.hosting}</span>}
            {g.status && <span className="ps-chip ps-chip--muted">{g.status}</span>}
            {g.listName
              ? <a className="ps-chip is-link" href={`${API_URL()}/registry/${encodeURIComponent(g.listName)}`} target="_blank" rel="noreferrer noopener" title="The public list the apps read">list: {g.listName} ↗</a>
              : <span className="ps-chip ps-chip--muted" title="Not published as a list">not published</span>}
            <Link className="ps-manage" to={`/projects/${g.id}#servers`}>Manage →</Link>
          </div>
          {g.rows.map((r) => (
            <div key={r.key} className={`ps-row ${r.enabled ? "" : "is-off"} ${isProblem(r, status) ? "is-problem" : ""}`}>
              <Dot s={status[r.url]} />
              <a className="ps-url" href={r.url} target="_blank" rel="noreferrer noopener">{bare(r.url)}</a>
              <span className="ps-tags">
                <span className={`ps-chip ${r.enabled ? "is-ok" : "ps-chip--muted"}`}>{r.enabled ? "on" : "off"}</span>
                <span className="ps-chip ps-chip--muted">{r.auto ? "automatic" : "by hand"}</span>
                <RenderChip r={r.render} />
              </span>
            </div>
          ))}
        </section>
      ))}
    </main>
  );
}

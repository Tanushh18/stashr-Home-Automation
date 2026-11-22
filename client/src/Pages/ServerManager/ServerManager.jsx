import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "react-toastify";
import { Arrow } from "../../Components/Icons/Icons";
import * as api from "../../api/client";
import "./ServerManager.css";

const BUILD_POLL_MS = 8000;
const OVERVIEW_POLL_MS = 30000;

const ago = (value, now) => {
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.floor((now - t) / 1000));
  return s < 60 ? s + "s ago" : s < 3600 ? Math.floor(s / 60) + "m ago" : s < 86400 ? Math.floor(s / 3600) + "h ago" : Math.floor(s / 86400) + "d ago";
};
const dur = (from, to) => {
  const s = Math.max(0, Math.floor((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  return s < 60 ? s + "s" : Math.floor(s / 60) + "m " + (s % 60) + "s";
};
const host = (url) => String(url).replace(/^https?:\/\//, "");
const shortHost = (url) => host(url).replace(/\.onrender\.com$/, "").replace(/^password-manager-server-/, "pm-").replace(/\.sslip\.io$/, "");
const num = (n) => (n === null || n === undefined ? "–" : Number(n).toLocaleString());
const uptime = (s) => (s === null || s === undefined ? "–" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d");

function buildState(b) {
  if (!b || b.status === "none") return { tone: "idle", label: "No build yet" };
  if (b.status === "queued" || b.status === "waiting" || b.status === "requested" || b.status === "pending") return { tone: "run", label: "Waiting to start" };
  if (b.status === "in_progress") return { tone: "run", label: "Building" };
  if (b.conclusion === "success") return { tone: "ok", label: "Built" };
  if (b.conclusion === "cancelled") return { tone: "warn", label: "Cancelled" };
  if (b.conclusion === "skipped") return { tone: "idle", label: "Skipped" };
  return { tone: "bad", label: "Failed" };
}

function BuildCard({ app, build, now }) {
  const st = buildState(build);
  const running = st.tone === "run";
  const pct = running && build.step && build.step.total ? Math.round((build.step.done / build.step.total) * 100) : null;
  return (
    <li className={"sm__build sm__build--" + st.tone}>
      <div className="sm__build-top">
        <strong>{app.label}</strong>
        <span className={"sm__badge sm__badge--" + st.tone}>{running ? <i className="sm__spin" aria-hidden="true" /> : null}{st.label}</span>
      </div>
      {build && build.status !== "none" ? (
        <>
          {running ? (
            <>
              <div className="sm__bar" role="progressbar" aria-valuenow={pct || 0} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: (pct === null ? 8 : Math.max(6, pct)) + "%" }} />
              </div>
              <p className="sm__small">{build.status === "in_progress" ? (build.step && build.step.current ? build.step.current : "Starting") + (pct !== null ? " · step " + build.step.done + " of " + build.step.total : "") + " · running " + dur(build.startedAt, now) : "Queued for " + dur(build.startedAt, now) + ": GitHub has not started it yet (it waits if another run of the same app is still going)"}</p>
            </>
          ) : (
            <p className="sm__small">Run #{build.runNumber} · took {dur(build.startedAt, build.updatedAt)} · {ago(build.updatedAt, now)}</p>
          )}
          <p className="sm__small sm__muted" title={build.message}>{build.sha} · {build.message}</p>
          {!running && st.tone === "bad" && build.lastSuccess ? <p className="sm__small sm__muted">Last good build: #{build.lastSuccess.runNumber} ({ago(build.lastSuccess.at, now)})</p> : null}
          <a className="sm__link" href={build.url} target="_blank" rel="noreferrer">Open run on GitHub</a>
        </>
      ) : null}
    </li>
  );
}

/** A wide table that scrolls left and right: by touch, wheel or trackpad, and with the two arrow buttons. */
function Scroll({ children }) {
  const box = useRef(null);
  const go = (dir) => { if (box.current) box.current.scrollBy({ left: dir * Math.max(240, box.current.clientWidth * 0.7), behavior: "smooth" }); };
  return (
    <div className="sm__scrollwrap">
      <button type="button" className="sm__arrow sm__arrow--l" onClick={() => go(-1)} aria-label="Scroll left">‹</button>
      <div className="sm__scroll" ref={box} tabIndex={0}>{children}</div>
      <button type="button" className="sm__arrow sm__arrow--r" onClick={() => go(1)} aria-label="Scroll right">›</button>
    </div>
  );
}

function RequestCells({ s }) {
  if (!s.stats) return <span className="sm__muted" title={s.statsNote}>{s.statsNote ? "needs update" : "–"}</span>;
  const a = s.stats.apps;
  const part = (k, label) => <span key={k} className="sm__chip" title={label + ": " + num(a[k].last24h) + " in 24h, " + num(a[k].total) + " since start"}>{label} {num(a[k].lastHour)}</span>;
  return <span className="sm__chips">{part("stashr", "App")}{part("web", "Web")}{part("native", "Hub/TV/Cast/Loc")}{part("extension", "Ext")}</span>;
}

function Servers({ servers, now }) {
  return (
    <section className="card sm__card">
      <header className="sm__head"><h2>Servers</h2><span className="sm__hint">Live health, and requests in the last hour (hover for 24h and total)</span></header>
      <Scroll>
        <table className="sm__table">
          <thead><tr><th>Server</th><th>Where</th><th>State</th><th>Reply</th><th>Database</th><th>Running</th><th>Requests last hour</th></tr></thead>
          <tbody>
            {servers.map((s) => (
              <tr key={s.url}>
                <td><span className="sm__url">{host(s.url)}</span></td>
                <td>{s.provider}</td>
                <td><span className={"sm__badge sm__badge--" + (s.up ? "ok" : s.suspended ? "warn" : "bad")} title={s.suspended ? "Switched off on Render (suspended by you). It does not answer until it is resumed." : ""}>{s.up ? "Up" : s.suspended ? "Suspended on Render" : s.error || "Down"}</span></td>
                <td>{s.up ? s.ms + " ms" : "–"}</td>
                <td>{s.database === null ? "–" : s.database ? "Connected" : "Not connected"}</td>
                <td>{uptime(s.uptimeSeconds)}</td>
                <td><RequestCells s={s} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Scroll>
      <p className="sm__small sm__muted">Counts are kept in memory by each server, so a restart resets them. Hub, TV, Cast and Location look the same to the server and share one count. Updated {ago(now, now) || "now"}.</p>
    </section>
  );
}

function Matrix({ apps, servers }) {
  return (
    <section className="card sm__card">
      <header className="sm__head"><h2>Which app uses which server</h2><span className="sm__hint">✓ = the server address is built into the app. The number is requests in the last hour.</span></header>
      <Scroll>
        <table className="sm__table sm__matrix">
          <thead><tr><th>App</th>{servers.map((s) => <th key={s.url} title={host(s.url)}><span className={"sm__dot sm__dot--" + (s.up ? "up" : s.suspended ? "idle" : "down")} />{shortHost(s.url)}</th>)}<th>Devices and their version</th></tr></thead>
          <tbody>
            {apps.map((a) => (
              <tr key={a.key}>
                <td><strong>{a.label}</strong></td>
                {a.perServer.map((p) => (
                  <td key={p.url} className={p.configured ? "sm__yes" : "sm__no"}>
                    {p.configured ? "✓" : "–"}{p.lastHour ? <small> {num(p.lastHour)}</small> : null}
                  </td>
                ))}
                <td className="sm__devcell">{(a.devices || []).length ? a.devices.map((d, i) => <span key={i} className={"sm__chip" + (d.current ? " sm__chip--ok" : " sm__chip--old")} title={d.online ? "Online" : "Offline"}>{d.name} · v{d.version}{d.current ? " ✓" : ""}</span>) : <span className="sm__muted">–</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Scroll>
      <p className="sm__small sm__muted">Apps that have no built-in list (Location, Launcher) get their server from Hub or the Stashr registry, so they show no ticks.</p>
    </section>
  );
}

function Devices({ apps, now }) {
  const rows = apps.flatMap((a) => (a.devices || []).map((d) => ({ ...d, app: a.label, latest: a.latest && a.latest.version ? a.latest.version : "" })));
  return (
    <section className="card sm__card">
      <header className="sm__head"><h2>Every device and its version</h2><span className="sm__hint">{rows.length} device{rows.length === 1 ? "" : "s"} reporting</span></header>
      <Scroll>
        <table className="sm__table">
          <thead><tr><th>Device</th><th>App</th><th>Version on it</th><th>Latest</th><th>Status</th><th>Online</th><th>Last seen</th></tr></thead>
          <tbody>
            {rows.length ? rows.map((d, i) => (
              <tr key={i}>
                <td><strong>{d.name}</strong></td><td>{d.app}</td><td>v{d.version}</td><td>{d.latest ? "v" + d.latest : "–"}</td>
                <td><span className={"sm__badge sm__badge--" + (d.current ? "ok" : d.latest ? "warn" : "idle")}>{d.current ? "Up to date" : d.latest ? "Needs update" : "Unknown"}</span></td>
                <td><span className={"sm__dot sm__dot--" + (d.online ? "up" : "idle")} />{d.online ? "Online" : "Offline"}</td>
                <td>{d.lastSeen ? ago(d.lastSeen, now) : "–"}</td>
              </tr>
            )) : <tr><td colSpan={7} className="sm__muted">No device has reported yet.</td></tr>}
          </tbody>
        </table>
      </Scroll>
      <p className="sm__small sm__muted">Only apps that report as a device (Hub, TV and Location) are listed here.</p>
    </section>
  );
}

function AppDetail({ app, build, now }) {
  const versions = Object.entries(app.devicesByVersion || {});
  const latest = app.latest;
  return (
    <article className="card sm__app">
      <header className="sm__app-head">
        <h3>{app.label}</h3>
        {latest && latest.version ? <span className="sm__badge sm__badge--ok" title={(latest.publishedAt ? "Published " + ago(latest.publishedAt, now) : "") + (latest.stale ? " (last known; GitHub could not be read just now)" : "")}>Latest v{latest.version} · build {latest.versionCode}{latest.stale ? " *" : ""}</span> : <span className="sm__badge sm__badge--idle" title={latest && latest.error ? latest.error : ""}>{app.key === "web" || app.key === "extension" ? "No APK" : latest && latest.error ? "GitHub busy, retrying" : "No release found"}</span>}
      </header>
      <dl className="sm__dl">
        <dt>Server addresses inside the app</dt>
        <dd>{app.builtInUrls.length ? <ul className="sm__urls">{app.builtInUrls.map((u) => <li key={u}>{host(u)}</li>)}</ul> : <span className="sm__muted">None (gets it from Hub or the registry)</span>}<small className="sm__muted">{app.builtInUrls.length} address{app.builtInUrls.length === 1 ? "" : "es"}</small></dd>
        {app.deviceCount ? (<><dt>Devices and their version</dt><dd>{versions.map(([v, n]) => <span key={v} className={"sm__chip" + (latest && v === latest.version ? " sm__chip--ok" : " sm__chip--old")}>v{v} × {n}</span>)}</dd></>) : null}
        {app.versionsSeenOnServers && app.versionsSeenOnServers.length ? (<><dt>Versions seen by the servers</dt><dd>{app.versionsSeenOnServers.map((x) => <span key={x.version} className={"sm__chip" + (latest && x.version === latest.version ? " sm__chip--ok" : " sm__chip--old")}>v{x.version} · {num(x.requests)} requests</span>)}</dd></>) : null}
        <dt>Asked the registry (7 days)</dt><dd>{num(app.registryVisitors7d)} visitor{app.registryVisitors7d === 1 ? "" : "s"}</dd>
        {build && build.status !== "none" ? (<><dt>APK build</dt><dd>{buildState(build).label}{build.status === "completed" ? " · " + ago(build.updatedAt, now) : ""}</dd></>) : null}
      </dl>
      {app.note ? <p className="sm__small sm__muted">{app.note}</p> : null}
      {app.sharedKind ? <p className="sm__small sm__muted">{app.sharedKind}</p> : null}
    </article>
  );
}

export default function ServerManager() {
  const [overview, setOverview] = useState(null);
  const [builds, setBuilds] = useState(null);
  const [error, setError] = useState("");
  const [buildError, setBuildError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [live, setLive] = useState(true);
  const prevBuilds = useRef({});
  const busy = useRef({ o: false, b: false });

  const loadOverview = useCallback(async () => {
    if (busy.current.o) return;
    busy.current.o = true;
    try { setOverview(await api.getServerManager()); setError(""); }
    catch (err) { setError(api.errorMessage(err, "Could not load the servers.")); }
    finally { busy.current.o = false; }
  }, []);

  const loadBuilds = useCallback(async () => {
    if (busy.current.b) return;
    busy.current.b = true;
    try {
      const res = await api.getServerBuilds();
      // Tell the person the moment a build ends, without a reload.
      for (const b of res.builds) {
        const before = prevBuilds.current[b.key];
        if (before && before.status !== "completed" && b.status === "completed" && before.runNumber === b.runNumber) {
          const label = b.workflow.replace(/ Android Release.*$/, "");
          if (b.conclusion === "success") toast.success(label + " build finished");
          else toast.error(label + " build " + (b.conclusion || "ended"));
        }
        prevBuilds.current[b.key] = { status: b.status, runNumber: b.runNumber };
      }
      setBuilds(res); setBuildError("");
    } catch (err) { setBuildError(api.errorMessage(err, "Could not read the builds.")); }
    finally { busy.current.b = false; }
  }, []);

  useEffect(() => {
    loadOverview(); loadBuilds();
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const b = setInterval(() => { if (document.visibilityState === "visible") loadBuilds(); }, BUILD_POLL_MS);
    const o = setInterval(() => { if (document.visibilityState === "visible") loadOverview(); }, OVERVIEW_POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") { loadBuilds(); loadOverview(); } setLive(document.visibilityState === "visible"); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(tick); clearInterval(b); clearInterval(o); document.removeEventListener("visibilitychange", onVisible); };
  }, [loadOverview, loadBuilds]);

  const buildOf = (key) => (builds ? builds.builds.find((x) => x.key === key) : null);
  const buildApps = overview ? overview.apps.filter((a) => a.key !== "web" && a.key !== "extension" && a.key !== "stashr").concat([]) : [];
  const buildList = [
    { key: "stashr", label: "Stashr (Android app)" }, { key: "hub", label: "Stashr Hub" }, { key: "tv", label: "Stashr TV" },
    { key: "cast", label: "Stashr Cast" }, { key: "where", label: "Stashr Location" }, { key: "launcher", label: "Stashr Launcher" }, { key: "ci", label: "Checks (CI)" }
  ];
  const running = builds ? builds.builds.filter((b) => b.status === "in_progress" || b.status === "queued").length : 0;
  void buildApps;

  return (
    <div className="sm page">
      <div className="shell-narrow sm__wrap">
        <header className="settings__top">
          <Link to="/servers" className="proj-back"><Arrow size={14} style={{ transform: "rotate(180deg)" }} /> Server URLs</Link>
          <h1 className="vault__title">Stashr Server Manager</h1>
          <p className="vault__count">Which app runs on which server, what version it is on, and how each APK build is going. This page updates by itself.</p>
          <p className="sm__live"><span className={"sm__dot sm__dot--" + (live ? "up" : "idle")} /> {live ? "Live" : "Paused while this tab is hidden"}{running ? " · " + running + " build" + (running === 1 ? "" : "s") + " running" : ""}
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => { loadBuilds(); loadOverview(); }}>Refresh now</button>
          </p>
        </header>

        <section className="card sm__card">
          <header className="sm__head"><h2>APK builds</h2><span className="sm__hint">{builds ? "Checked " + ago(builds.generatedAt, now) : ""}</span></header>
          {buildError ? <p className="sm__error">{buildError}</p> : null}
          {!builds && !buildError ? <p className="sm__small sm__muted">Loading…</p> : null}
          {builds ? <ul className="sm__builds">{buildList.map((a) => <BuildCard key={a.key} app={a} build={buildOf(a.key)} now={now} />)}</ul> : null}
          <p className="sm__small sm__muted">The Stashr app also ships JavaScript changes by OTA; that goes out together with its build. The website deploys on Render by itself.</p>
        </section>

        {error ? <p className="sm__error">{error}</p> : null}
        {!overview && !error ? <p className="sm__small sm__muted">Checking every server…</p> : null}
        {overview ? <Servers servers={overview.servers} now={now} /> : null}
        {overview ? <Matrix apps={overview.apps} servers={overview.servers} /> : null}
        {overview ? <Devices apps={overview.apps} now={now} /> : null}
        {overview ? <div className="sm__apps">{overview.apps.map((a) => <AppDetail key={a.key} app={a} build={buildOf(a.key)} now={now} />)}</div> : null}
      </div>
    </div>
  );
}

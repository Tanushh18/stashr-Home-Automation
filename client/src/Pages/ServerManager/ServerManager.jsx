import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "react-toastify";
import { Arrow } from "../../Components/Icons/Icons";
import * as api from "../../api/client";
import { useDialogs } from "../../Components/UI/Dialogs";
import "./ServerManager.css";

const LIVE_POLL_MS = 5000;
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
          <thead><tr><th>Server</th><th>Where</th><th>Role</th><th>State</th><th>Reply</th><th>Database</th><th>Running</th><th>Requests last hour</th></tr></thead>
          <tbody>
            {servers.map((s) => (
              <tr key={s.url}>
                <td><span className="sm__url">{host(s.url)}</span></td>
                <td>{s.provider}</td>
                <td>{roleBadge(s.role) || <span className="sm__muted">–</span>}</td>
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

/* ── Leader server: one server serves every app, the others stand by ── */
function roleBadge(role, leaderDown) {
  if (role === "leader") return <span className="sm__badge sm__badge--ok">Leader</span>;
  if (role === "standby") return <span className={"sm__badge sm__badge--" + (leaderDown ? "warn" : "idle")} title={leaderDown ? "The leader is not answering, so this server is serving until it is back." : "Answers the apps with 503, so they move on to the leader."}>{leaderDown ? "Standby · serving" : "Standby"}</span>;
  return null;
}

function LeaderCard({ servers, leader, now, onChange }) {
  const { confirm } = useDialogs();
  const [busy, setBusy] = useState("");
  const lead = leader && leader.leader;
  const down = leader && leader.leaderDown;

  const make = async (s) => {
    const others = servers.filter((x) => x.url !== s.url && x.up).length;
    const ok = await confirm({
      title: "Make " + host(s.url) + " the leader?",
      message: "Every app, the website and the extension will be served by this server. The other " + others + " running server" + (others === 1 ? "" : "s") + " will answer the apps with 503, so the apps move on to the leader by themselves, whatever order their server list is in. Telegram will also call the leader. This page keeps working on every server.",
      confirmLabel: "Make leader"
    });
    if (!ok) return;
    setBusy(s.url);
    try { const res = await api.setLeader({ url: s.url }); toast.success(host(s.url) + " is the leader" + (res.botsMoved ? " · Telegram moved" : "")); onChange(); }
    catch (err) { toast.error(api.errorMessage(err, "Could not change the leader.")); }
    finally { setBusy(""); }
  };
  const turnOff = async () => {
    if (!(await confirm({ title: "Switch leader mode off?", message: "Every server will serve the apps again, as before.", confirmLabel: "Switch off" }))) return;
    setBusy("off");
    try { await api.setLeader({ url: null }); toast.success("Leader mode is off."); onChange(); }
    catch (err) { toast.error(api.errorMessage(err, "Could not switch it off.")); }
    finally { setBusy(""); }
  };
  const failOpen = async (value) => {
    setBusy("fo");
    try { await api.setLeader({ failOpen: value }); onChange(); }
    catch (err) { toast.error(api.errorMessage(err, "Could not save.")); }
    finally { setBusy(""); }
  };

  return (
    <section className="card sm__card" aria-label="Leader server">
      <header className="sm__head"><h2>Leader server</h2><span className="sm__hint">{lead ? "Leader since " + (leader.setAt ? ago(leader.setAt, now) : "–") + (leader.setBy ? " · by " + leader.setBy : "") : "No leader chosen: every server serves the apps"}</span></header>
      {down ? <p className="sm__alerts-line">⚠ The leader is not answering. The standby servers are serving until it is back{leader.failOpen ? "." : " — NOT: fail-open is off, so the apps get errors."}</p> : null}
      <ul className="sm__leaders">
        {servers.map((s) => {
          const isLead = lead && s.url === lead;
          return (
            <li key={s.url} className={"sm__leader" + (isLead ? " sm__leader--on" : "")}>
              <div className="sm__leader-main">
                <span className={"sm__dot sm__dot--" + (s.up ? "up" : s.suspended ? "idle" : "down")} />
                <strong className="sm__url">{host(s.url)}</strong>
                <span className="sm__muted"> {s.provider}{s.up ? " · " + s.ms + " ms" : s.suspended ? " · suspended" : " · not answering"}</span>
              </div>
              <div className="sm__leader-side">
                {lead ? roleBadge(isLead ? "leader" : s.role === "standby" || s.up ? "standby" : null, down) : null}
                {!isLead ? <button type="button" className="btn btn--primary btn--sm" disabled={!s.up || Boolean(busy)} title={s.up ? "" : "Only a server that is up can lead"} onClick={() => make(s)}>{busy === s.url ? "Switching…" : "Make leader"}</button> : null}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="sm__leader-foot">
        <label className="sm__check"><input type="checkbox" checked={!leader || leader.failOpen !== false} disabled={!lead || Boolean(busy)} onChange={(e) => failOpen(e.target.checked)} /> If the leader stops answering, let the other servers take over until it is back</label>
        {lead ? <button type="button" className="btn btn--ghost btn--sm" disabled={Boolean(busy)} onClick={turnOff}>Switch leader mode off</button> : null}
      </div>
      {leader && leader.history && leader.history.length ? (
        <details className="sm__small">
          <summary>Recent changes</summary>
          <ul className="sm__log">{leader.history.slice(0, 8).map((h, i) => <li key={i}>{ago(h.at, now)} · {h.by || "–"} · {h.note}{h.to ? " → " + host(h.to) : ""}</li>)}</ul>
        </details>
      ) : null}
      <p className="sm__small sm__muted">The leader answers every app request. Other servers answer 503 and the apps try the next server until they reach the leader. Health checks, this page, the server list (registry), the Telegram webhook and the monitoring tick stay open on every server.</p>
    </section>
  );
}

/* ── Live specs: one card per server, readings every 5 s, the last 10 minutes as small charts ── */
const bytes = (n) => (n === null || n === undefined ? "–" : n < 1024 ? n + " B/s" : n < 1048576 ? (n / 1024).toFixed(0) + " KB/s" : (n / 1048576).toFixed(1) + " MB/s");
const pctText = (v) => (v === null || v === undefined ? "–" : Math.round(v) + "%");
const tone = (v, warn, bad) => (v === null || v === undefined ? "idle" : v >= bad ? "bad" : v >= warn ? "warn" : "ok");

/** A small line chart of one reading. `max` fixes the top (100 for a percent); without it the chart scales to the data. */
function Spark({ values, max, label }) {
  const pts = values.filter((v) => v !== null && v !== undefined);
  if (pts.length < 2) return <svg className="sm__spark" viewBox="0 0 120 32" role="img" aria-label={label + ": waiting for data"} />;
  const top = max || Math.max(1, ...pts) * 1.15;
  const step = 120 / Math.max(1, values.length - 1);
  const line = values.map((v, i) => (v === null || v === undefined ? null : (i * step).toFixed(1) + "," + (30 - Math.min(1, v / top) * 28).toFixed(1))).filter(Boolean).join(" ");
  return <svg className="sm__spark" viewBox="0 0 120 32" preserveAspectRatio="none" role="img" aria-label={label}><polyline points={line} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" /></svg>;
}

function Gauge({ label, value, text, sub, warn, bad, history, max }) {
  return (
    <div className={"sm__gauge sm__gauge--" + tone(value, warn, bad)}>
      <span className="sm__gauge-label">{label}</span>
      <strong className="sm__gauge-value">{text}</strong>
      <Spark values={history} max={max} label={label + " over the last 10 minutes"} />
      {sub ? <small className="sm__muted">{sub}</small> : null}
    </div>
  );
}

function alertsOf(n) {
  if (!n) return [];
  const out = [];
  // The planned keep-busy burst (one low-priority core, 10 min an hour) is not a problem, so it never raises the CPU alert.
  if (n.cpu >= 90 && !(n.keepBusy && n.keepBusy.burning)) out.push("CPU is at " + Math.round(n.cpu) + "%");
  if (n.mem && n.mem.pct >= 90) out.push("Memory is " + Math.round(n.mem.pct) + "% full");
  if (n.disk && n.disk.pct >= 85) out.push("Disk is " + Math.round(n.disk.pct) + "% full");
  if (n.loopMs >= 200) out.push("The server is answering late (" + Math.round(n.loopMs) + " ms event-loop delay)");
  return out;
}

function LiveCard({ s, now }) {
  const sys = s.system, n = sys && sys.now, h = (sys && sys.history) || [];
  const col = (f) => h.map(f);
  const alerts = alertsOf(n);
  const kb = n && n.keepBusy;
  return (
    <article className={"card sm__live-card" + (alerts.length ? " sm__live-card--alert" : "")}>
      <header className="sm__app-head">
        <h3>{shortHost(s.url)}</h3>
        <span className="sm__chips">{roleBadge(s.role)}<span className={"sm__badge sm__badge--" + (s.up ? "ok" : s.suspended ? "warn" : "bad")}>{s.provider} · {s.up ? "Up" : s.suspended ? "Suspended" : s.error || "Down"}{s.up ? " · " + s.ms + " ms" : ""}</span></span>
      </header>
      {!s.up ? <p className="sm__small sm__muted">No readings: this server did not answer.</p> : !n ? <p className="sm__small sm__muted">{sys ? "Collecting the first reading…" : "This server has not been updated with the live specs yet."}</p> : (
        <>
          {alerts.length ? <ul className="sm__alerts">{alerts.map((a) => <li key={a}>⚠ {a}</li>)}</ul> : null}
          <div className="sm__gauges">
            <Gauge label="CPU" value={kb && kb.burning ? null : n.cpu} text={pctText(n.cpu)} sub={kb && kb.burning ? "keep-busy burst (planned, lowest priority)" : n.cores + " core" + (n.cores === 1 ? "" : "s") + " · this server " + pctText(n.procCpu)} warn={70} bad={90} history={col((r) => r.cpu)} max={100} />
            <Gauge label="Memory" value={n.mem.pct} text={pctText(n.mem.pct)} sub={n.mem.usedMb + " of " + n.mem.totalMb + " MB · server " + n.proc.rssMb + " MB" + (kb && kb.heldMb ? " (" + kb.heldMb + " MB of it keep-busy)" : "")} warn={80} bad={90} history={col((r) => r.mem.pct)} max={100} />
            <Gauge label="Disk" value={n.disk ? n.disk.pct : null} text={n.disk ? pctText(n.disk.pct) : "–"} sub={n.disk ? n.disk.usedGb + " of " + n.disk.totalGb + " GB" : "not readable"} warn={75} bad={85} history={col((r) => (r.disk ? r.disk.pct : null))} max={100} />
            <Gauge label="Response lag" value={n.loopMs} text={n.loopMs === null ? "–" : Math.round(n.loopMs) + " ms"} sub="event-loop delay (p99), lower is better" warn={80} bad={200} history={col((r) => r.loopMs)} />
            <Gauge label="Load" value={null} text={n.load[0].toFixed(2)} sub={"5 min " + n.load[1].toFixed(2) + " · 15 min " + n.load[2].toFixed(2)} history={col((r) => r.load[0])} />
            <Gauge label="Requests / min" value={null} text={num(n.reqPerMin)} sub="answered by this server" history={col((r) => r.reqPerMin)} />
            <Gauge label="Network in" value={null} text={bytes(n.netIn)} history={col((r) => r.netIn)} />
            <Gauge label="Network out" value={null} text={bytes(n.netOut)} history={col((r) => r.netOut)} />
          </div>
          <p className="sm__small sm__muted">
            {sys.machine.arch} · {sys.machine.cpuModel || sys.machine.platform} · Node {String(sys.machine.node).replace(/^v/, "")} · v{s.serverVersion} · running {uptime(s.uptimeSeconds)}
            {kb ? " · keep-busy " + (kb.on ? (kb.burning ? "burning now" : kb.lastBurstAt ? "last burst " + ago(kb.lastBurstAt, now) : "starts soon") + (kb.heldMb ? " · holding " + kb.heldMb + " MB" : "") + (kb.yielded ? " · stepped aside (" + kb.yieldReason + ")" : "") : "off") : ""}
          </p>
        </>
      )}
    </article>
  );
}

function LiveSpecs({ live, error, now }) {
  const order = (s) => (s.provider === "Oracle Cloud" ? 0 : s.up ? 1 : 2);
  const servers = live ? live.servers.slice().sort((a, b) => order(a) - order(b)) : [];
  const shown = servers.filter((s) => s.up || s.provider === "Oracle Cloud");
  const hidden = servers.length - shown.length;
  return (
    <section className="sm__livesec" aria-label="Live server specs">
      <header className="sm__head"><h2>Live server specs</h2><span className="sm__hint">{live ? "Updated " + ago(live.generatedAt, now) + " · every 5 s · charts show the last 10 minutes" : ""}</span></header>
      {error ? <p className="sm__error">{error}</p> : null}
      {!live && !error ? <p className="sm__small sm__muted">Reading every server…</p> : null}
      {live ? <div className="sm__live-grid">{shown.map((s) => <LiveCard key={s.url} s={s} now={now} />)}</div> : null}
      {hidden > 0 ? <p className="sm__small sm__muted">{hidden} other server{hidden === 1 ? " is" : "s are"} asleep or suspended and not shown.</p> : null}
    </section>
  );
}

export default function ServerManager() {
  const [overview, setOverview] = useState(null);
  const [builds, setBuilds] = useState(null);
  const [leader, setLeaderState] = useState(null);
  const [liveData, setLiveData] = useState(null);
  const [liveError, setLiveError] = useState("");
  const [error, setError] = useState("");
  const [buildError, setBuildError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [live, setLive] = useState(true);
  const prevBuilds = useRef({});
  const busy = useRef({ o: false, b: false, l: false });

  const loadOverview = useCallback(async () => {
    if (busy.current.o) return;
    busy.current.o = true;
    try { setOverview(await api.getServerManager()); setError(""); }
    catch (err) { setError(api.errorMessage(err, "Could not load the servers.")); }
    finally { busy.current.o = false; }
  }, []);

  const loadLeader = useCallback(async () => {
    try { setLeaderState(await api.getLeader()); } catch (err) { /* the card shows the last state; the overview reports connection problems */ }
  }, []);

  const loadLive = useCallback(async () => {
    if (busy.current.l) return;
    busy.current.l = true;
    try { setLiveData(await api.getServerLive()); setLiveError(""); }
    catch (err) { setLiveError(api.errorMessage(err, "Could not read the live specs.")); }
    finally { busy.current.l = false; }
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
    loadOverview(); loadBuilds(); loadLive(); loadLeader();
    const l = setInterval(() => { if (document.visibilityState === "visible") loadLive(); }, LIVE_POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const b = setInterval(() => { if (document.visibilityState === "visible") loadBuilds(); }, BUILD_POLL_MS);
    const o = setInterval(() => { if (document.visibilityState === "visible") { loadOverview(); loadLeader(); } }, OVERVIEW_POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") { loadBuilds(); loadOverview(); loadLive(); } setLive(document.visibilityState === "visible"); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(tick); clearInterval(l); clearInterval(b); clearInterval(o); document.removeEventListener("visibilitychange", onVisible); };
  }, [loadOverview, loadBuilds, loadLive, loadLeader]);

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
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => { loadBuilds(); loadOverview(); loadLive(); loadLeader(); }}>Refresh now</button>
          </p>
        </header>

        {overview ? <LeaderCard servers={overview.servers.filter((x) => x.up || !x.suspended)} leader={leader} now={now} onChange={() => { loadLeader(); loadOverview(); loadLive(); }} /> : null}

        <LiveSpecs live={liveData} error={liveError} now={now} />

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

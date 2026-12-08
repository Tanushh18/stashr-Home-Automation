import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Arrow } from "../../Components/Icons/Icons";
import * as api from "../../api/client";
import "./ServerManager.css";
import AIManagerPanel from "./AIManagerPanel";

const LIVE_POLL_MS = 5000;
const num = (value, digits = 0) => value === null || value === undefined || !Number.isFinite(Number(value))
  ? "–"
  : Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });
const pct = (value) => value === null || value === undefined ? "–" : Math.round(value) + "%";
const bytesPerSecond = (value) => {
  if (value === null || value === undefined) return "–";
  if (value < 1024) return num(value) + " B/s";
  if (value < 1048576) return (value / 1024).toFixed(1) + " KB/s";
  return (value / 1048576).toFixed(1) + " MB/s";
};
const duration = (seconds) => {
  if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds))) return "–";
  let left = Math.max(0, Math.floor(seconds));
  const days = Math.floor(left / 86400); left %= 86400;
  const hours = Math.floor(left / 3600); left %= 3600;
  const minutes = Math.floor(left / 60);
  return [days ? days + "d" : "", hours ? hours + "h" : "", minutes ? minutes + "m" : ""].filter(Boolean).join(" ") || "<1m";
};
const ago = (value) => {
  if (!value) return "–";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  return seconds < 60 ? seconds + "s ago" : seconds < 3600 ? Math.floor(seconds / 60) + "m ago" : seconds < 86400 ? Math.floor(seconds / 3600) + "h ago" : Math.floor(seconds / 86400) + "d ago";
};
const tone = (value, warn, bad) => value === null || value === undefined ? "idle" : value >= bad ? "bad" : value >= warn ? "warn" : "ok";

function Spark({ values = [], max = 100, label }) {
  if (values.filter((v) => Number.isFinite(v)).length < 2) {
    return <div className="sm__spark-empty" aria-label={label + ": collecting readings"} />;
  }
  const points = values.map((v, index) => Number.isFinite(v)
    ? (index * 120 / Math.max(1, values.length - 1)).toFixed(1) + "," + (30 - Math.min(1, v / (max || 1)) * 28).toFixed(1)
    : null).filter(Boolean).join(" ");
  return <svg className="sm__spark" viewBox="0 0 120 32" preserveAspectRatio="none" role="img" aria-label={label}>
    <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.7" vectorEffect="non-scaling-stroke" />
  </svg>;
}

function Metric({ label, value, displayValue, detail, history, max = 100, warn = 75, bad = 90, unit, showMeter = true }) {
  const current = value === null || value === undefined ? null : Number(value);
  const state = tone(current, warn, bad);
  const meterWidth = current === null ? 0 : Math.max(0, Math.min(100, (current / (max || 100)) * 100));
  return (
    <article className={"sm__metric sm__metric--" + state}>
      <div className="sm__metric-top">
        <span className="sm__metric-label">{label}</span>
        <span className="sm__metric-unit">{unit || "VM-wide"}</span>
      </div>
      <strong className="sm__metric-value">{displayValue || (current === null ? "–" : label === "CPU" || label === "Memory" || label === "Disk" ? pct(current) : num(current, 1))}</strong>
      {showMeter && current !== null ? <div className="sm__meter" aria-label={label + " level " + num(meterWidth) + "%"}><span style={{ width: meterWidth + "%" }} /></div> : null}
      <Spark values={history} max={max} label={label + " history"} />
      <small>{detail || "Waiting for the first system sample"}</small>
    </article>
  );
}

function StatusBadge({ service }) {
  if (!service.installed) return <span className="sm__badge sm__badge--idle">Not installed</span>;
  if (service.failed) return <span className="sm__badge sm__badge--bad">Failed</span>;
  if (service.active) return <span className="sm__badge sm__badge--ok">Active · {service.subState || "running"}</span>;
  return <span className="sm__badge sm__badge--warn">{service.activeState || "Inactive"}</span>;
}

function Services({ inventory, vmMemoryMb }) {
  const rows = inventory && Array.isArray(inventory.services) ? inventory.services : [];
  const summary = inventory && inventory.summary ? inventory.summary : {};
  const trackedMemory = Number.isFinite(summary.memoryMb) ? summary.memoryMb : null;
  const trackedMemoryPct = trackedMemory !== null && vmMemoryMb > 0 ? (trackedMemory / vmMemoryMb) * 100 : null;

  return (
    <section id="server-manager-services" className="card sm__card sm__services">
      <header className="sm__head">
        <div><h2>Services running on this VM</h2><p className="sm__subhead">Only application and related infrastructure services on this machine.</p></div>
        {inventory && inventory.available ? <span className="sm__badge sm__badge--ok">Systemd connected</span> : <span className="sm__badge sm__badge--warn">Inventory unavailable</span>}
      </header>
      {!inventory || !inventory.available ? (
        <p className="sm__empty">{inventory && inventory.error ? inventory.error : "Waiting for systemd service inventory."}</p>
      ) : (
        <>
          <div className="sm__service-summary">
            <div><strong>{num(summary.active)}</strong><span>Active</span></div>
            <div><strong>{num(summary.failed)}</strong><span>Failed</span></div>
            <div><strong>{num(summary.inactive)}</strong><span>Inactive</span></div>
            <div><strong>{trackedMemory === null ? "–" : trackedMemory.toFixed(0) + " MB"}</strong><span>Tracked service RAM</span></div>
          </div>
          {trackedMemoryPct !== null ? <p className="sm__small sm__muted">Tracked service RAM is {trackedMemoryPct.toFixed(1)}% of VM memory. The main RAM gauge above remains the authoritative whole-VM reading; these service figures are not added to it.</p> : null}
          <div className="sm__service-list">
            {rows.map((service) => (
              <article className={"sm__service" + (service.failed ? " sm__service--failed" : "")} key={service.unit}>
                <div className="sm__service-title">
                  <div className="sm__service-name"><strong>{service.label}</strong><small>{service.unit} · {service.kind}</small></div>
                  <StatusBadge service={service} />
                </div>
                <div className="sm__service-stats">
                  <div><span>PID</span><strong>{service.pid || "–"}</strong></div>
                  <div><span>Memory</span><strong>{service.memoryMb === null ? "–" : service.memoryMb + " MB"}</strong></div>
                  <div><span>CPU time</span><strong>{service.cpuSeconds === null ? "–" : duration(service.cpuSeconds)}</strong></div>
                  <div><span>Restarts</span><strong>{service.restarts === null ? "–" : num(service.restarts)}</strong></div>
                  <div><span>Tasks</span><strong>{service.tasks === null ? "–" : num(service.tasks)}</strong></div>
                </div>
                <div className="sm__service-foot">
                  {service.bind ? <span><b>Bind:</b> {service.bind}</span> : null}
                  {service.since ? <span><b>Since:</b> {ago(service.since)}</span> : null}
                  {service.unitFileState ? <span><b>Unit:</b> {service.unitFileState}</span> : null}
                  {service.publicUrl ? <a href={service.publicUrl} target="_blank" rel="noreferrer">Open service ↗</a> : null}
                </div>
              </article>
            ))}
            {!rows.length ? <p className="sm__empty">No matching application services were found.</p> : null}
          </div>
          <p className="sm__small sm__muted">Service memory and CPU time are read from systemd cgroups when accounting is enabled. CPU, RAM, disk and network at the top are measured once for the entire VM.</p>
        </>
      )}
    </section>
  );
}

function MachineDetails({ machine }) {
  const details = [
    ["Provider", machine.provider],
    ["Instance shape", machine.instanceShape],
    ["Region", machine.region],
    ["Hostname", machine.hostname],
    ["Operating system", machine.osName],
    ["OS version", machine.osVersion],
    ["Kernel", machine.kernel],
    ["Architecture", machine.arch],
    ["CPU model", machine.cpuModel],
    ["Logical CPU cores", machine.cores],
    ["Node runtime", machine.node],
    ["Public IP", machine.publicIp]
  ].filter(([, value]) => value !== null && value !== undefined && value !== "");
  return (
    <section id="server-manager-vm-specs" className="card sm__card">
      <header className="sm__head"><div><h2>VM specifications</h2><p className="sm__subhead">Hardware and operating-system details for the one monitored machine.</p></div></header>
      <dl className="sm__machine-grid">
        {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{String(value)}</dd></div>)}
      </dl>
    </section>
  );
}

function VmDashboard({ data, error }) {
  const vm = data && data.vm;
  const machine = vm && vm.machine;
  const n = vm && vm.now;
  const history = vm && Array.isArray(vm.history) ? vm.history : [];
  const services = data && data.services;
  const memory = n && n.mem;
  const disk = n && n.disk;
  const load = n && Array.isArray(n.load) ? n.load : [];
  const alerts = [];
  if (n && n.cpu >= 90 && !(n.keepBusy && n.keepBusy.burning)) alerts.push("VM CPU usage is " + Math.round(n.cpu) + "%.");
  if (memory && memory.pct >= 90) alerts.push("VM memory usage is " + Math.round(memory.pct) + "%.");
  if (disk && disk.pct >= 85) alerts.push("VM disk usage is " + Math.round(disk.pct) + "%.");
  if (services && services.summary && services.summary.failed) alerts.push(services.summary.failed + " tracked service(s) are failed.");

  return (
    <>
      <section id="server-manager-primary-vm" className="sm__vm-hero card">
        <div className="sm__vm-orb" aria-hidden="true">VM</div>
        <div className="sm__vm-ident">
          <div className="sm__vm-eyebrow">Single machine · {machine && machine.provider ? machine.provider : "Oracle Cloud"}</div>
          <h2>{machine && machine.hostname ? machine.hostname : "Oracle VM"}</h2>
          <p>{machine && machine.instanceShape ? machine.instanceShape + " · " : ""}{machine && machine.region ? machine.region + " · " : ""}{machine && machine.osName ? machine.osName : "Collecting operating system details"}</p>
        </div>
        <div className="sm__vm-live"><span className={"sm__dot sm__dot--" + (n ? "up" : "idle")} />{n ? "Receiving live metrics" : "Waiting for metrics"}</div>
      </section>

      {error ? <p className="sm__error">{error}</p> : null}
      {!vm ? <section className="card sm__card"><p className="sm__empty">Loading the VM's live system metrics…</p></section> : (
        <>
          {alerts.length ? <ul className="sm__alerts">{alerts.map((item) => <li key={item}>⚠ {item}</li>)}</ul> : null}
          <section id="server-manager-vm-stats" className="sm__vm-stats">
            <Metric label="CPU" value={n ? n.cpu : null} history={history.map((row) => row.cpu)} detail={n ? (n.cores || machine.cores) + " logical cores · whole-machine utilization" : "Sampling whole-machine CPU"} />
            <Metric label="Memory" value={memory ? memory.pct : null} history={history.map((row) => row.mem && row.mem.pct)} detail={memory ? num(memory.usedMb) + " MB used · " + num(Math.max(0, memory.totalMb - memory.usedMb)) + " MB free of " + num(memory.totalMb) + " MB" : "Reading VM RAM"} />
            <Metric label="Disk" value={disk ? disk.pct : null} history={history.map((row) => row.disk && row.disk.pct)} detail={disk ? num(disk.usedGb, 1) + " GB used · " + num(Math.max(0, disk.totalGb - disk.usedGb), 1) + " GB free of " + num(disk.totalGb, 1) + " GB" : "Reading VM disk"} />
            <Metric label="Network in" value={n ? n.netIn : null} displayValue={n ? bytesPerSecond(n.netIn) : "–"} max={Math.max(1024, ...history.map((row) => row.netIn || 0))} warn={Infinity} bad={Infinity} unit="Incoming" history={history.map((row) => row.netIn)} detail="Whole-VM receive rate" />
            <Metric label="Network out" value={n ? n.netOut : null} displayValue={n ? bytesPerSecond(n.netOut) : "–"} max={Math.max(1024, ...history.map((row) => row.netOut || 0))} warn={Infinity} bad={Infinity} unit="Outgoing" history={history.map((row) => row.netOut)} detail="Whole-VM transmit rate" />
            <Metric label="Load average" value={load.length ? load[0] : null} max={Math.max(1, machine.cores || 1, ...history.map((row) => row.load && row.load[0] || 0))} warn={machine.cores || 4} bad={(machine.cores || 4) * 1.5} unit="1 / 5 / 15 min" history={history.map((row) => row.load && row.load[0])} detail={load.length ? load.map((v) => Number(v).toFixed(2)).join(" / ") + " · 1, 5 and 15 minutes" : "Reading load averages"} />
            <Metric label="Requests / min" value={n ? n.reqPerMin : null} max={Math.max(1, ...history.map((row) => row.reqPerMin || 0))} warn={Infinity} bad={Infinity} unit="API traffic" history={history.map((row) => row.reqPerMin)} detail="Requests answered by Stashr's API process" />
            <Metric label="Uptime" value={machine.uptimeSeconds} displayValue={duration(machine.uptimeSeconds)} max={Math.max(1, machine.uptimeSeconds || 1)} warn={Infinity} bad={Infinity} unit="Since boot" showMeter={false} detail="Time since the operating system booted" />
          </section>

          <section id="server-manager-runtime-summary" className="sm__combined card">
            <div className="sm__combined-copy">
              <span className="sm__vm-eyebrow">Combined VM overview</span>
              <h2>{services && services.summary ? num(services.summary.active) + " active services" : "Service inventory loading"}</h2>
              <p>One set of machine-wide CPU, memory, disk and network readings shared by every app on this VM.</p>
            </div>
            <div className="sm__combined-stats">
              <div><strong>{services && services.summary ? num(services.summary.total) : "–"}</strong><span>Tracked units</span></div>
              <div><strong>{services && services.summary ? num(services.summary.failed) : "–"}</strong><span>Failed</span></div>
              <div><strong>{services && services.summary && Number.isFinite(services.summary.memoryMb) ? num(services.summary.memoryMb) + " MB" : "–"}</strong><span>Service RAM subtotal</span></div>
              <div><strong>{machine.uptimeSeconds === null ? "–" : duration(machine.uptimeSeconds)}</strong><span>VM uptime</span></div>
            </div>
          </section>

          <Services inventory={services} vmMemoryMb={memory ? memory.totalMb : 0} />
          <MachineDetails machine={machine} />
          <p className="sm__last-update">Last sample: {n && n.t ? new Date(n.t).toLocaleTimeString() : "–"} · dashboard refreshed {data.generatedAt ? new Date(data.generatedAt).toLocaleTimeString() : "–"} · auto-refresh every 5 seconds</p>
        </>
      )}
    </>
  );
}

export default function ServerManager() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [live, setLive] = useState(true);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    setLoading(true);
    try {
      const result = await api.getServerLive();
      setData(result);
      setError("");
    } catch (err) {
      setError(api.errorMessage(err, "Could not read this VM. Check that the Stashr API is running on the Oracle VM."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, LIVE_POLL_MS);
    const onVisible = () => {
      const visible = document.visibilityState === "visible";
      setLive(visible);
      if (visible) refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  return (
    <div className="sm page">
      <div className="shell-narrow sm__wrap">
        <header className="settings__top">
          <Link to="/servers" className="proj-back"><Arrow size={14} style={{ transform: "rotate(180deg)" }} /> Server URLs</Link>
          <h1 className="vault__title">VM Server Manager</h1>
          <p className="vault__count">One Oracle VM, all associated services, and combined live resource usage across the whole machine.</p>
          <p className="sm__live">
            <span className={"sm__dot sm__dot--" + (live && data ? "up" : "idle")} />
            {live ? (loading ? "Refreshing VM telemetry…" : "Live monitoring") : "Paused while this tab is hidden"}
            <span className="sm__live-time">· {data && data.generatedAt ? ago(data.generatedAt) : "Connecting"}</span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={refresh} disabled={loading}>Refresh now</button>
          </p>
        </header>
        <VmDashboard data={data} error={error} />
        <AIManagerPanel />
      </div>
    </div>
  );
}

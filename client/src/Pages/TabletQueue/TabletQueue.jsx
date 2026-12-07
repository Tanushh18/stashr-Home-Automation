import React, { useCallback, useEffect, useMemo, useState } from "react";
import { getHomeDevices, getReminderQueue, setHomeTabletStandby } from "../../api/client";
import { toast } from "react-toastify";
import { Section, Skeleton } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "../Reminders/Reminders.css";
import "./TabletQueue.css";

const ago = (value) => {
  if (!value) return "—";
  const ms = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(ms)) return "—";
  const mins = Math.max(0, Math.floor(ms / 60000));
  return mins < 1 ? "just now" : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`;
};
const nice = (value) => String(value || "unknown").replace(/[_-]/g, " ");
const tone = (status) => ({ online: "is-ok", done: "is-ok", sent: "is-ok", failed: "is-bad", offline: "is-bad", pending: "is-warn", queued: "is-warn", sending: "is-warn", standby: "is-warn" }[status] || "");

function Status({ value }) {
  return <span className={`ltq-pill ${tone(value)}`}>{nice(value)}</span>;
}

function QueueRows({ rows, empty = "Nothing waiting." }) {
  if (!rows?.length) return <p className="bl-dim">{empty}</p>;
  return <ul className="ltq-list">{rows.map((row, i) => (
    <li key={row.id || row._id || i}>
      <div className="ltq-rowhead"><b>{row.title || row.label || row.to || row.type || "Tablet job"}</b><Status value={row.status || "queued"} /></div>
      {row.text && <p>{row.text}</p>}
      {row.label && row.title && <p>{row.label}</p>}
      <small>{[row.device, row.to && `To ${row.to}`, row.kind, row.account && `${row.account} WhatsApp`, row.createdAt && ago(row.createdAt), row.queuedAt && `queued ${ago(row.queuedAt)}`, row.step].filter(Boolean).join(" · ")}</small>
      {row.result && <small>{row.result}</small>}
      {row.error && <small className="ltq-error">{row.error}</small>}
    </li>
  ))}</ul>;
}

export default function TabletQueue() {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [modeBusy, setModeBusy] = useState({});
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setBusy(true);
    try {
      const [deviceData, queueData] = await Promise.all([getHomeDevices(), getReminderQueue()]);
      setSnapshot({ devices: deviceData.devices || [], queue: queueData });
      setError("");
      setUpdatedAt(new Date());
    } catch (e) { setError(errorMessage(e, "Could not load the tablet queue.")); }
    finally { if (!quiet) setBusy(false); }
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(() => load(true), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const devices = snapshot?.devices || [];
  const hubs = devices.filter((d) => d.kind === "hub");
  const commands = useMemo(() => devices.flatMap((d) => (d.commands || []).map((c) => ({ ...c, device: d.name })))
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)), [devices]);
  const q = snapshot?.queue;
  const queued = q?.onTablet || [];
  const waiting = q?.dueReminders || [];
  const groupCommands = q?.commands || [];
  const tabletOnline = hubs.some((d) => d.online);
  const setTabletMode = async (device, enabled) => {
    setModeBusy((old) => ({ ...old, [device.id]: true }));
    try {
      await setHomeTabletStandby(device.id, !enabled);
      toast.success(enabled ? "Stashr mode ON requested. The tablet will resume on its next check-in." : "Stashr mode OFF requested. Tablet automations will wait on the server.");
      await load(true);
    } catch (e) {
      toast.error(errorMessage(e, "Could not change the tablet mode."));
    } finally {
      setModeBusy((old) => ({ ...old, [device.id]: false }));
    }
  };

  return (
    <main className="bl-page ltq-page">
      <header className="ltq-head">
        <div><h1>Live Tablet Queue</h1><p className="bl-dim">One place for jobs Stashr is handing to the home tablet and their latest reported status.</p></div>
        <button className="rd-btn rd-btn--primary" onClick={() => load()} disabled={busy}>{busy ? "Refreshing…" : "↻ Refresh"}</button>
      </header>
      {error && <p className="bl-bad" role="alert">{error}</p>}
      {!snapshot ? <Skeleton lines={8} /> : <>
        <div className="ltq-overview">
          <div><span>Tablet connection</span><b><Status value={hubs.length ? (tabletOnline ? "online" : hubs.some((d) => d.standby) ? "standby" : "offline") : "not linked"} /></b></div>
          <div><span>Queued WhatsApp jobs</span><b>{queued.length}</b></div>
          <div><span>Due reminders</span><b>{waiting.length}</b></div>
          <div><span>Recent device commands</span><b>{commands.length}</b></div>
        </div>
        {hubs.length > 0 && <Section title="Tablet mode" subtitle="Two-way switch. Tablet-side changes appear here; website changes are applied by the tablet's control check-in.">
          <div className="ltq-device-controls">{hubs.map((d) => (
            <div className="ltq-device-control" key={d.id}>
              <div className="ltq-device-info">
                <b>{d.name}</b>
                <span>{d.standby ? (d.standbyReachable ? "Stashr OFF · remote control connected" : "Stashr OFF · tablet not checking in") : d.online ? "Stashr ON · tablet connected" : "Stashr ON requested · waiting for tablet"}</span>
                <small>Last control check-in {ago(d.controlSeenAt)} · last full report {ago(d.lastSeen)}</small>
              </div>
              <label className="ltq-switch" title={d.standby ? "Turn Stashr on" : "Turn Stashr off"}>
                <input type="checkbox" checked={!d.standby} disabled={Boolean(modeBusy[d.id]) || d.syncPaused} onChange={(e) => setTabletMode(d, e.target.checked)} />
                <span className="ltq-switch-track" />
                <b>{modeBusy[d.id] ? "Updating…" : d.standby ? "OFF" : "ON"}</b>
              </label>
            </div>
          ))}</div>
          <p className="ltq-footnote">This controls Stashr's tablet mode, not Android's physical power. A fully powered-off tablet cannot receive a remote wake request; it applies the saved mode after it boots and checks in.</p>
        </Section>}
        <div className="ltq-meta"><span>{hubs.length ? hubs.map((d) => d.name + ": " + (d.online ? "online" : d.standby ? (d.standbyReachable ? "standby · control online" : "standby") : "offline") + " · last seen " + ago(d.lastSeen)).join(" · ") : "No tablet linked to this account."}</span><span>Auto-refresh: 5 seconds · Updated {updatedAt?.toLocaleTimeString("en-IN") || "—"}</span></div>
        <Section title="Jobs currently queued for WhatsApp"><QueueRows rows={queued} empty="No WhatsApp job is currently waiting on the tablet." /></Section>
        <Section title="Tablet command history" subtitle="Latest command records reported by each linked device.">
          <QueueRows rows={commands} empty="No recent device commands found." />
        </Section>
        <Section title="Due reminders waiting for the tablet"><QueueRows rows={waiting.map((r) => ({ ...r, title: r.title, to: r.to, text: `Due ${new Date(r.dueAt).toLocaleString("en-IN")} · ${r.status === "sending" ? "being sent" : tabletOnline ? "next in line" : "waiting for tablet"}`, status: r.status }))} /></Section>
        <Section title="Other queued device commands"><QueueRows rows={groupCommands.map((c) => ({ ...c, title: c.device, text: c.label, createdAt: c.at, status: c.status }))} /></Section>
        <Section title="Other tablet-bound work">
          <div className="ltq-mini-grid">
            <div><b>Bill / vehicle WhatsApp reminders</b><span>{q?.groupReminders?.length || 0} waiting</span></div>
            <div><b>Place automation messages</b><span>{q?.places?.length || 0} waiting</span></div>
            <div><b>Lead batches</b><span>{q?.leadBatches?.length || 0} active</span></div>
          </div>
          {q?.groupReminders?.length > 0 && <QueueRows rows={q.groupReminders.map((x, i) => ({ ...x, id: `group-${i}`, title: x.text, to: x.group, status: tabletOnline ? "queued" : "pending" }))} />}
          {q?.places?.length > 0 && <QueueRows rows={q.places.map((x, i) => ({ ...x, id: `place-${i}`, title: x.name, text: `${x.state === "in" ? "Arrival" : "Departure"} message to ${x.group || "group"}`, status: "pending" }))} />}
        </Section>
        <p className="ltq-footnote">This view combines the server’s current reminder/WhatsApp queue with the recent command history stored on linked Home devices. Completed command history is limited by the device record retention; this is not yet a permanent audit log of every server-to-tablet payload.</p>
      </>}
    </main>
  );
}

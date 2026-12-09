import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "react-toastify";
import {
  getHomeDevices, removeHomeDevice, renameHomeDevice, sendHomeCommand,
  getHomeEvents
} from "../../api/client";
import { Section, Skeleton, Empty, useConfirm } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import { stateOf, STATE_LABEL, fmtBytes, ago, nowPlaying, signalWord } from "../../lib/smartHome";
import { RoomLabCard } from "./RoomLab";
import LearnedPlacesCard from "./LearnedPlacesCard";
import { InsightsCard, AppCostCard, HomeScreenCard, FeaturesCard, PairCard, useHomeSettings, useHomePagination, HomePagination } from "./HomeExtras";
import "../Render/RenderDashboard.css";
import "./SmartHome.css";

const SMART_HOME_TABS = [["overview", "Overview"], ["devices", "Devices"], ["insights", "Insights"]];

const APPS = [
  ["Netflix", "com.netflix.ninja"], ["Prime Video", "com.amazon.amazonvideo.livingroom"], ["JioHotstar", "in.startv.hotstar"],
  ["YouTube", "com.google.android.youtube.tv"], ["MX Player", "com.mxtech.videoplayer.television"], ["Zee5", "com.graymatrix.did"]
];

/** Sends one command and tells you what happened. */
function useSend(reload) {
  return useCallback(async (id, type, args, doneText) => {
    try {
      await sendHomeCommand(id, type, args);
      toast.success(doneText || "Sent. The device picks it up within a minute.");
      reload();
    } catch (e) { toast.error(errorMessage(e, "Could not send that.")); }
  }, [reload]);
}

function Dot({ state }) { return <span className={"sh-dot is-" + state} aria-hidden="true" />; }

function Pending({ commands }) {
  const list = (commands || []).slice(0, 4);
  if (!list.length) return null;
  return (
    <ul className="sh-cmds" aria-label="Recent commands">
      {list.map((c) => (
        <li key={c.id} className={"is-" + c.status}>
          <b>{c.type.replace(/_/g, " ")}{c.args?.name ? ` · ${c.args.name}` : ""}</b>
          <span>{c.status === "done" ? "done" : c.status === "failed" ? "failed" : "waiting"}{c.result ? ` · ${c.result}` : ""}</span>
        </li>
      ))}
    </ul>
  );
}

function TvCard({ device, send, onChanged }) {
  const confirm = useConfirm();
  const s = device.status || {};
  const state = stateOf(device);
  const usb = s.usb || {};
  const movies = s.movies || [];
  const moviesPage = useHomePagination(movies, 8);
  const cmd = (type, args, text) => send(device.id, type, args, text);
  const usedPct = usb.total ? Math.round(100 * (1 - usb.free / usb.total)) : 0;
  const lk = state === "off" ? "Last known · " : "";        // a TV that is off cannot say what is on it now
  return (
    <Section title={device.name} subtitle={state === "off" ? `${STATE_LABEL[state]} · last seen ${ago(device.lastSeen)} · not live` : `${STATE_LABEL[state]} · seen ${ago(device.lastSeen)}`}
      actions={<><Dot state={state} /><DeviceMenu device={device} onChanged={onChanged} /></>}>
      {confirm.dialog}
      {state === "off" ? <p className="sh-stale" role="status">⚠ This TV is off or not connected, so the readings and the USB drive below are what it last reported{device.lastSeen ? `, ${ago(device.lastSeen)}` : ""}. Turn it on to see them live.</p> : null}
      <div className="sh-now">
        <strong>{state === "on" ? nowPlaying(s) : state === "standby" ? "Screen is off" : "Not connected"}</strong>
        <div className={"sh-chips" + (state === "off" ? " is-stale" : "")}>
          {s.wifi?.rssi ? <span>{lk}Wi-Fi {signalWord(s.wifi.rssi)} ({s.wifi.rssi} dBm)</span> : null}
          {s.volume?.max ? <span>{lk}Volume {s.volume.level}/{s.volume.max}</span> : null}
          {s.uptimeSec && state !== "off" ? <span>Up {Math.round(s.uptimeSec / 3600)} h</span> : null}
          {s.version ? <span>App {s.version}</span> : null}
        </div>
      </div>

      {state !== "off" && (
        <div className="sh-controls">
          <div className="sh-row">
            <button className="rd-btn rd-btn--quiet" onClick={() => cmd("media", { action: "previous" })} aria-label="Previous">⏮</button>
            <button className="rd-btn rd-btn--primary" onClick={() => cmd("media", { action: "play_pause" })} aria-label="Play or pause">⏯ Play / Pause</button>
            <button className="rd-btn rd-btn--quiet" onClick={() => cmd("media", { action: "next" })} aria-label="Next">⏭</button>
            <span className="sh-sep" />
            <button className="rd-btn rd-btn--quiet" onClick={() => cmd("volume", { action: "down" })}>Vol −</button>
            <button className="rd-btn rd-btn--quiet" onClick={() => cmd("volume", { action: "up" })}>Vol +</button>
            <button className="rd-btn rd-btn--quiet" onClick={() => cmd("volume", { action: "mute" })}>Mute</button>
            <span className="sh-sep" />
            <button className="rd-btn rd-btn--quiet" onClick={() => cmd("key", { key: "HOME" })}>Home</button>
            <button className="rd-btn rd-btn--quiet" onClick={() => cmd("key", { key: "BACK" })}>Back</button>
          </div>
          <div className="sh-row">
            {APPS.map(([label, pkg]) => <button key={pkg} className="rd-btn rd-btn--quiet" onClick={() => cmd("launch_app", { package: pkg }, `Opening ${label}…`)}>{label}</button>)}
          </div>
        </div>
      )}

      <div className="sh-block">
        <h4>USB drive</h4>
        {usb.present === false ? <p className="sh-dim">No USB drive is plugged in.</p> : usb.total ? (
          <>
            <div className="sh-bar" role="img" aria-label={`${usedPct}% used`}><i style={{ width: usedPct + "%" }} /></div>
            <p className="sh-dim">{fmtBytes(usb.free)} free of {fmtBytes(usb.total)}{usb.fs === "vfat" ? " · FAT32 (files must be under 4 GB)" : ""}</p>
          </>
        ) : <p className="sh-dim">No details yet.</p>}
        {state !== "off" && usb.present !== false && s.wifi?.ip ? (
          <p className="sh-dim">
            Fastest way to add a movie: on your home Wi-Fi, open{" "}
            <a href={`http://${s.wifi.ip}:${s.wifi.uploadPort || 8765}`} target="_blank" rel="noreferrer noopener">the TV's upload page</a>
            {" "}and drop the file in (the PIN is on the TV, on the USB tile). It goes straight to the USB drive, with nothing in between.
          </p>
        ) : null}
        {s.upload?.active ? (
          <div className="sh-up">
            <b>Receiving {s.upload.name}</b>
            <div className="sh-bar"><i style={{ width: Math.round(100 * (s.upload.done || 0) / Math.max(1, s.upload.size || 1)) + "%" }} /></div>
          </div>
        ) : null}
        {s.sync?.line ? <p className="sh-dim">{s.sync.line}</p> : null}
        {s.sync?.error ? <p className="sh-bad">Sync: {s.sync.error}</p> : null}
        {movies.length ? (
          <>
            <ul className="sh-movies">
              {moviesPage.items.map((m) => (
                <li key={m.name}>
                  <div><b>{m.name}</b><span>{fmtBytes(m.size)}</span></div>
                  <div className="sh-row">
                    {state === "on" && <button className="rd-btn rd-btn--quiet" onClick={() => cmd("play_movie", { name: m.name }, `Playing ${m.name}…`)}>Play on TV</button>}
                    <button className="rd-btn rd-btn--danger-quiet" onClick={async () => {
                      if (await confirm.ask({ title: "Remove from the USB drive?", message: `“${m.name}” will be deleted from the TV’s USB drive as soon as the TV is online. This cannot be undone.`, confirmLabel: "Remove", danger: true })) cmd("remove_movie", { name: m.name }, "Queued: it will be deleted from the TV as soon as the TV is online.");
                    }}>Remove</button>
                  </div>
                </li>
              ))}
            </ul>
            <HomePagination pagination={moviesPage} label="TV movies" />
          </>
        ) : <p className="sh-dim">No movies on the USB drive.</p>}
        <div className="sh-row"><button className="rd-btn rd-btn--quiet" onClick={() => cmd("sync_now", {}, "Asking the TV to sync…")}>Sync now</button></div>
      </div>
      <Pending commands={device.commands} />
    </Section>
  );
}

function DeviceMenu({ device, onChanged }) {
  const confirm = useConfirm();
  const rename = async () => {
    const name = window.prompt("Name for this device", device.name);
    if (name === null || !name.trim() || name.trim() === device.name) return;
    try { await renameHomeDevice(device.id, name.trim()); onChanged(); } catch (e) { toast.error(errorMessage(e, "Could not rename it.")); }
  };
  // A TV that reports through the tablet comes back by itself, so it cannot be removed here.
  if (device.viaHub) return <button className="rd-btn rd-btn--quiet" onClick={rename}>Rename</button>;
  const remove = async () => {
    if (!(await confirm.ask({ title: `Remove ${device.name}?`, message: "It stops reporting and its history is deleted. Sign in again on the tablet to bring it back.", confirmLabel: "Remove", danger: true }))) return;
    try { await removeHomeDevice(device.id); onChanged(); } catch (e) { toast.error(errorMessage(e, "Could not remove it.")); }
  };
  return (
    <>
      {confirm.dialog}
      <button className="rd-btn rd-btn--quiet" onClick={rename}>Rename</button>
      <button className="rd-btn rd-btn--danger-quiet" onClick={remove}>Remove</button>
    </>
  );
}

/** One card that fails to draw must not take the whole page down: it shows a short note instead and the rest keeps working. */
class CardBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.error("Smart home card failed:", error); } // eslint-disable-line no-console
  render() {
    if (!this.state.failed) return this.props.children;
    return <p className="sh-bad" role="alert">One card on this tab could not be shown. The rest still works; reloading the page usually fixes it.</p>;
  }
}

export default function SmartHome() {
  const [devices, setDevices] = useState(null);
  const [events, setEvents] = useState([]);
  const [error, setError] = useState("");
  const home = useHomeSettings();
  const load = useCallback(async () => {
    try {
      const [d, e] = await Promise.all([getHomeDevices(), getHomeEvents(30)]);
      setDevices(d.devices); setEvents(e.events); setError("");
    } catch (e) { setError(errorMessage(e, "Could not load your devices.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 15000);
  const send = useSend(load);
  const list = devices || [];
  const phones = list.filter((d) => d.kind === "phone");
  const tvDevices = list.filter((d) => d.kind === "tv").sort((a, b) => String(a.room || a.name || "").localeCompare(String(b.room || b.name || ""), undefined, { numeric: true, sensitivity: "base" }) || String(a.name || "").localeCompare(String(b.name || ""), undefined, { numeric: true, sensitivity: "base" }));
  const eventsPage = useHomePagination(events, 12);

  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTabState] = useState(() => {
    const fromUrl = searchParams.get("tab");
    if (SMART_HOME_TABS.some(([key]) => key === fromUrl)) return fromUrl;
    try { const stored = localStorage.getItem("smartHomeTab"); return SMART_HOME_TABS.some(([key]) => key === stored) ? stored : "overview"; }
    catch { return "overview"; }
  });
  useEffect(() => {
    const fromUrl = searchParams.get("tab");
    if (SMART_HOME_TABS.some(([key]) => key === fromUrl)) setTabState(fromUrl);
    else if (fromUrl) setTabState("overview");
  }, [searchParams]);
  const goTo = (t) => {
    setTabState(t);
    try { localStorage.setItem("smartHomeTab", t); } catch { /* optional */ }
    setSearchParams((current) => { const next = new URLSearchParams(current); next.set("tab", t); return next; });
    window.scrollTo?.({ top: 0 });
  };

  return (
    <main className="sh-page">
      <header className="sh-head">
        <div><h1>Smart home</h1><p className="sh-dim">Your TV, the Wi-Fi, the family's phones and the tablet camera, from anywhere.</p></div>
      </header>
      {error ? <p className="sh-bad" role="alert">{error}</p> : null}
      <nav className="sh-tabs" aria-label="Smart home sections">
        {SMART_HOME_TABS.map(([k, label]) => <button key={k} type="button" className={"sh-tab" + (tab === k ? " is-on" : "")} aria-current={tab === k ? "page" : undefined} onClick={() => goTo(k)}>{label}</button>)}
      </nav>
      {tab === "overview" ? (<CardBoundary key="overview"><>
        <HomeScreenCard />
        <FeaturesCard home={home} devices={list} goTo={goTo} />
        <Section id="sh-home-events" title="What happened" subtitle="The last 60 days are kept">
          {events.length ? (
            <>
              <ul className="sh-events">{eventsPage.items.map((e) => <li key={e.id}><span>{ago(e.at)}</span><b>{e.text}</b></li>)}</ul>
              <HomePagination pagination={eventsPage} label="home events" />
            </>
          ) : <p className="sh-dim">Nothing yet.</p>}
        </Section>
      </></CardBoundary>) : null}
      {tab === "devices" ? (<CardBoundary key="devices"><>
        {devices === null ? <Skeleton lines={5} /> : tvDevices.length === 0 ? (
          <Empty icon="📺" title="No TVs connected yet">Open Stashr TV on your television and link it with the home-device code below.</Empty>
        ) : tvDevices.map((d) => <TvCard key={d.id} device={d} send={send} onChanged={load} />)}
        <PairCard />
        <AppCostCard />
      </></CardBoundary>) : null}
      {tab === "insights" ? (<CardBoundary key="insights"><>
        <RoomLabCard />
        <LearnedPlacesCard phones={phones} />
        <InsightsCard />
      </></CardBoundary>) : null}
    </main>
  );
}

import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "react-toastify";
import {
  getHomeDevices, removeHomeDevice, renameHomeDevice, sendHomeCommand, labelHomeLan, mergeHomeLan, forgetHomeLan,
  getHomeEvents
} from "../../api/client";
import { Section, Skeleton, Empty, useConfirm } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import { stateOf, STATE_LABEL, fmtBytes, ago, nowPlaying, signalWord, groupByRoom, lanName, splitStale, TAG_LABEL } from "../../lib/smartHome";
import { LiveMapCard } from "./HomeMap";
import { RoomLabCard } from "./RoomLab";
import LearnedPlacesCard from "./LearnedPlacesCard";
import { InsightsCard, LocationsCard, HomeScreenCard, FeaturesCard, PairCard, PeopleCard, PhonesCard, useHomeSettings, useHomePagination, HomePagination } from "./HomeExtras";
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

function LanRow({ device, row, rows, onChanged, send }) {
  const confirm = useConfirm();
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState({ label: row.label || "", room: row.room || "", person: row.person || "", tag: row.tag || "", mac: row.wakeMac || "" });
  const [into, setInto] = useState("");
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    try { await labelHomeLan(device.id, row.key, f); setEdit(false); onChanged(); }
    catch (e) { toast.error(errorMessage(e, "Could not save.")); }
  };
  const merge = async () => {
    if (!into) return;
    try { await mergeHomeLan(device.id, row.key, into); setEdit(false); onChanged(); toast.success("Merged into one device."); }
    catch (e) { toast.error(errorMessage(e, "Could not merge.")); }
  };
  const forget = async () => {
    if (!(await confirm.ask({ title: `Forget ${lanName(row)}?`, message: "It disappears from the list and its name is deleted. If it comes back on the Wi-Fi, it shows up as a new device.", confirmLabel: "Forget", danger: true }))) return;
    try { await forgetHomeLan(device.id, row.key); onChanged(); } catch (e) { toast.error(errorMessage(e, "Could not remove it.")); }
  };
  const ph = row.phone;
  return (
    <li className={(row.up ? "" : "is-down") + (row.tag === "unknown" || (!row.tag && !row.label) ? " is-unknown" : "")}>
      {confirm.dialog}
      <Dot state={row.up ? "on" : "off"} />
      <div className="sh-lan__main">
        <b>{ph && !row.label ? ph.name : lanName(row)}{row.tag ? <em className={"sh-tag is-" + row.tag}>{TAG_LABEL[row.tag]}</em> : !row.label ? <em className="sh-tag is-new">Not named</em> : null}{row.person ? <em className="sh-tag">{row.person}</em> : null}</b>
        <span>{row.ip}{row.name && row.name !== lanName(row) ? " · " + row.name : ""}{row.vendor ? " · " + row.vendor : ""}{row.wakeMac ? " · " + row.wakeMac : ""}</span>
        <span>{row.up ? (row.pingMs ? `answers in ${row.pingMs} ms` : "online") : `last seen ${ago(row.lastSeen)}`} · first seen {ago(row.firstSeen)}{row.ports && row.ports.length ? ` · open ports ${row.ports.join(", ")}` : ""}</span>
        {(row.risks || []).map((r) => <span key={r.port} className="sh-bad">⚠ Port {r.port} is open: {r.why}. Turn it off in that device's settings if you did not mean it.</span>)}
      </div>
      {edit ? (
        <div className="sh-lan__edit">
          <div className="sh-row">
            <input value={f.label} onChange={set("label")} placeholder="Name" maxLength={60} aria-label="Device name" />
            <input value={f.room} onChange={set("room")} placeholder="Room" maxLength={60} aria-label="Room" />
            <input value={f.person} onChange={set("person")} placeholder="Whose? (for who is home)" maxLength={40} aria-label="Person" />
            <select value={f.tag} onChange={set("tag")} aria-label="Kind of device">
              <option value="">Not sorted</option><option value="mine">Mine</option><option value="family">Family</option><option value="guest">Guest</option><option value="unknown">Unknown</option>
            </select>
            <input value={f.mac} onChange={set("mac")} placeholder="MAC, for wake-up (optional)" maxLength={17} aria-label="MAC address" />
          </div>
          <div className="sh-row">
            <button className="rd-btn rd-btn--primary" onClick={save}>Save</button>
            <button className="rd-btn rd-btn--quiet" onClick={() => setEdit(false)}>Cancel</button>
            <span className="sh-sep" />
            <select value={into} onChange={(e) => setInto(e.target.value)} aria-label="Same device as">
              <option value="">Same device as…</option>
              {rows.filter((r) => r.key !== row.key).map((r) => <option key={r.key} value={r.key}>{lanName(r)} ({r.ip})</option>)}
            </select>
            <button className="rd-btn rd-btn--quiet" disabled={!into} onClick={merge}>Merge</button>
            <button className="rd-btn rd-btn--danger-quiet" onClick={forget}>Forget</button>
          </div>
        </div>
      ) : (
        <div className="sh-row">
          {row.wakeMac && !row.up && send ? <button className="rd-btn rd-btn--quiet" onClick={() => send(device.id, "wake", { mac: row.wakeMac }, `Waking ${lanName(row)}…`)}>Wake</button> : null}
          <button className="rd-btn rd-btn--quiet" onClick={() => setEdit(true)}>Name / room</button>
        </div>
      )}
    </li>
  );
}

function HubCard({ device, send, onChanged }) {
  const s = device.status || {};
  const state = stateOf(device);
  const [showOld, setShowOld] = useState(false);
  const smart = s.agent === "stashr-hub";
  const { fresh, old } = splitStale(device.lan);
  const freshPage = useHomePagination(fresh, 24);
  const oldPage = useHomePagination(old, 16);
  const groups = groupByRoom(freshPage.items);
  const up = (device.lan || []).filter((d) => d.up).length;
  const unnamed = fresh.filter((d) => !d.label && !d.tag).length;
  const sendHub = smart ? send : null;
  // The tablet's readings and Wi-Fi list are only live while it is on and scanning. Otherwise they are what it last reported, and say so.
  const scanAt = Number(s.scan?.at) || 0;
  const live = device.lanLive !== undefined ? device.lanLive : state !== "off" && scanAt > 0 && Date.now() - scanAt < 15 * 60 * 1000;
  const lk = live ? "" : "Last known · ";
  return (
    <Section title={device.name} subtitle={live ? `${STATE_LABEL[state]} · seen ${ago(device.lastSeen)} · ${up} of ${fresh.length} devices answering${unnamed ? ` · ${unnamed} not named yet` : ""}` : `${STATE_LABEL[state]} · last seen ${ago(device.lastSeen)} · not live`}
      actions={<><Dot state={live ? state : "off"} /><DeviceMenu device={device} onChanged={onChanged} /></>}>
      {!live ? <p className="sh-stale" role="status">⚠ {state === "off" ? "This tablet is off or not connected" : "This tablet has not scanned the Wi-Fi lately"}, so nothing here is live. The readings are what it last reported{scanAt ? `, ${ago(scanAt)}` : ""}, and devices it saw then are shown as “last seen”. Turn the tablet on to see the real Wi-Fi.</p> : null}
      <div className={"sh-chips" + (live ? "" : " is-stale")}>
        {s.wifi?.rssi ? <span>{lk}Wi-Fi {signalWord(s.wifi.rssi)} ({s.wifi.rssi} dBm)</span> : null}
        {s.scan?.at ? <span>Last scan {ago(s.scan.at)}{s.scan.ms ? ` (${Math.round(s.scan.ms / 1000)} s)` : ""}</span> : null}
        {s.scan?.subnet ? <span>{s.scan.subnet}</span> : null}
        {s.version ? <span>Stashr Hub {s.version}{s.updateWaiting ? " · update waiting for a tap on the tablet" : ""}</span> : null}
        {s.voice ? <span>🎤 “Hey Stashr” {s.voice === "on" ? "listening" : s.voice}</span> : null}
      </div>
      <p className="sh-dim">{smart
        ? "The tablet finds each device's own name where the device shares it (router, Bonjour, Windows), so a phone keeps its row and your label when its IP changes. Phone-specific details are shown only when that phone is paired with Stashr Hub."
        : "This tablet runs the older hub app, which only sees IP addresses. Install Stashr Hub from /apps for device names, the camera, voice and speed tests."}</p>
      <div className="sh-row">
        <button className="rd-btn rd-btn--quiet" onClick={() => send(device.id, "scan_now", {}, "Scanning the Wi-Fi…")}>Scan now</button>
        {smart ? <button className="rd-btn rd-btn--quiet" onClick={() => send(device.id, "check_update", {}, "Checking for a Stashr Hub update…")}>Check for update</button> : null}
        {smart ? <button className="rd-btn rd-btn--quiet" onClick={() => send(device.id, "screen_off", {}, "Putting the tablet screen to sleep…")}>Turn screen off</button> : null}
      </div>
      {groups.length ? groups.map(([room, rows]) => (
        <div className="sh-block" key={room}>
          <h4>{room}</h4>
          <ul className="sh-lan">{rows.map((r) => <LanRow key={r.key} device={device} row={r} rows={device.lan} onChanged={onChanged} send={sendHub} />)}</ul>
        </div>
      )) : <p className="sh-dim">{live || !old.length ? "No devices seen yet. The first scan takes about a minute." : "No device was seen in the last day. They appear again when the tablet is on and has scanned."}</p>}
      <HomePagination pagination={freshPage} label="Wi-Fi devices" />
      {old.length ? (
        <div className="sh-block">
          <button className="rd-btn rd-btn--quiet" onClick={() => setShowOld(!showOld)} aria-expanded={showOld}>{showOld ? "Hide" : "Show"} {old.length} device{old.length > 1 ? "s" : ""} not seen for a day</button>
          {showOld ? <><ul className="sh-lan">{oldPage.items.map((r) => <LanRow key={r.key} device={device} row={r} rows={device.lan} onChanged={onChanged} send={sendHub} />)}</ul><HomePagination pagination={oldPage} label="older Wi-Fi devices" /></> : null}
        </div>
      ) : null}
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
  const [people, setPeople] = useState([]);
  const [events, setEvents] = useState([]);
  const [error, setError] = useState("");
  const home = useHomeSettings();
  const load = useCallback(async () => {
    try {
      const [d, e] = await Promise.all([getHomeDevices(), getHomeEvents(30)]);
      setDevices(d.devices); setPeople(d.people || []); setEvents(e.events); setError("");
    } catch (e) { setError(errorMessage(e, "Could not load your devices.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 15000);
  const send = useSend(load);
  const list = devices || [];
  const phones = list.filter((d) => d.kind === "phone");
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
        <PeopleCard people={people} />
        {devices === null ? <Skeleton lines={5} /> : list.length === 0 ? (
          <Empty icon="📺" title="Nothing connected yet">Install Stashr Hub from /apps on the always-on tablet and type a code from “Link the home tablet or TV” below. Your TV joins by itself once its Stashr app is open.</Empty>
        ) : list.filter((d) => d.kind !== "phone").map((d) => d.kind === "tv"
          ? <TvCard key={d.id} device={d} send={send} onChanged={load} />
          : <HubCard key={d.id} device={d} send={send} onChanged={load} />)}
        <LocationsCard />
        <LiveMapCard />
        <PhonesCard phones={phones} onChanged={load} />
        <PairCard devices={list} onChanged={load} />
      </></CardBoundary>) : null}
      {tab === "insights" ? (<CardBoundary key="insights"><>
        <RoomLabCard />
        <LearnedPlacesCard phones={phones} />
        <InsightsCard />
      </></CardBoundary>) : null}
    </main>
  );
}

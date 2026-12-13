import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { Section, useConfirm } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import { getHomeDevices, removeHomeDevice } from "../../api/client";
import { ago } from "../../lib/smartHome";
import { PairCard } from "./HomeExtras";
import { LiveMapCard } from "./HomeMap";
import { TrailCard } from "./TrailMap";
import "../Render/RenderDashboard.css";
import "./SmartHome.css";

/** The family phones linked to this home, each with a Disconnect button. */
function ConnectedPhones() {
  const [phones, setPhones] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const confirm = useConfirm();
  const load = useCallback(() => getHomeDevices()
    .then((r) => { setPhones((r.devices || []).filter((d) => d.kind === "phone")); setError(""); })
    .catch((e) => setError(errorMessage(e, "Could not load the phones."))), []);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 60000);

  const disconnect = async (d) => {
    const name = d.person || d.name;
    if (!(await confirm.ask({
      title: `Disconnect ${name}'s phone?`,
      message: "It stops sharing its location and its history of events is removed. To connect it again, type the Stashr Where code in the app.",
      confirmLabel: "Disconnect"
    }))) return;
    setBusy(d.id);
    try { await removeHomeDevice(d.id); toast.success(`${name}'s phone is disconnected.`); await load(); }
    catch (e) { toast.error(errorMessage(e, "Could not disconnect it.")); }
    finally { setBusy(""); }
  };

  return (
    <Section id="connected-phones" title={`Connected phones${phones ? ` (${phones.length})` : ""}`}>
      {error ? <p className="sh-bad" role="alert">{error}</p> : null}
      {!phones ? <p className="sh-dim">Loading…</p> : !phones.length ? <p className="sh-dim">No family phone is connected. Link one in Stashr Where with the code above.</p> : phones.map((d) => (
        <div className="sh-row" key={d.id}>
          <span><strong>{d.person || d.name}</strong>{d.person && d.person !== d.name ? <span className="sh-dim"> · {d.name}</span> : null}</span>
          <span className="sh-dim">{d.online ? "online" : d.lastSeen ? `last seen ${ago(d.lastSeen)}` : "not seen yet"}</span>
          <button type="button" className="rd-btn rd-btn--quiet" disabled={busy !== ""} onClick={() => disconnect(d)}>Disconnect</button>
        </div>
      ))}
      {confirm.dialog}
    </Section>
  );
}

/** The phones of this home: their app codes, which are connected, and where they are. */
export default function PlacesPage() {
  return (
    <main className="sh-page">
      <header className="sh-head">
        <div>
          <h1>Phones</h1>
          <p className="sh-dim">Connected phones and their live location.</p>
        </div>
      </header>
      <PairCard />
      <ConnectedPhones />
      <LiveMapCard />
      <TrailCard />
    </main>
  );
}

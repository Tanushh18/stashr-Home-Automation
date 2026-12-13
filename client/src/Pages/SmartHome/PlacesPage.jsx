import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { Section } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import { getPlacesByPhone, renameLearnedPlace } from "../../api/client";
import { ago } from "../../lib/smartHome";
import ModelSwitch from "./ModelSwitch";
import { PairCard } from "./HomeExtras";
import { LiveMapCard } from "./HomeMap";
import { TrailCard } from "./TrailMap";
import "../Render/RenderDashboard.css";
import "./SmartHome.css";

const stay = (m) => (m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`);
const mapLink = (p) => `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=17/${p.lat}/${p.lon}`;

/** One phone: every place it goes to, with the usual times. */
function PhoneBlock({ g, onRename }) {
  const [edit, setEdit] = useState({ id: "", name: "" });
  const save = async () => { const name = edit.name.trim(); if (name) await onRename(edit.id, name); setEdit({ id: "", name: "" }); };
  return (
    <Section title={`📱 ${g.person}`} subtitle={`${g.places.length} place${g.places.length === 1 ? "" : "s"}${g.device && g.device !== g.person ? ` · ${g.device}` : ""}${g.lastSeen ? ` · last seen ${ago(g.lastSeen)}` : ""}`}>
      {g.places.length ? (
        <div className="sh-scroll">
          <table className="sh-data sh-data--sticky">
            <caption className="sh-sr">Places visited by {g.person}</caption>
            <thead><tr>
              <th scope="col">Place</th><th scope="col" className="num">Visits</th><th scope="col" className="num">Days</th><th scope="col">Usual times</th>
              <th scope="col" className="num">Stay</th><th scope="col">Last visit</th><th scope="col"><span className="sh-sr">Map</span></th>
            </tr></thead>
            <tbody>
              {g.places.map((p) => (
                <tr key={p.id}>
                  <th scope="row">
                    {edit.id === p.id ? (
                      <span>
                        <input value={edit.name} onChange={(e) => setEdit({ id: p.id, name: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEdit({ id: "", name: "" }); }} aria-label="Place name" autoFocus maxLength={60} />
                        <button type="button" className="sh-btn" onClick={save}>Save</button>
                      </span>
                    ) : (
                      <span>
                        {p.here ? <span className="sh-ok" title="Here now">● </span> : null}
                        <strong>{p.name || p.address || `${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}`}</strong>
                        {p.name && p.address ? <span className="sh-dim"> · {p.address}</span> : null}
                        {p.nameSource === "osm" || p.nameSource === "google" ? <span className="sh-dim"> · named from {p.nameSource === "osm" ? "OpenStreetMap" : "Google"}</span> : null}
                        {" "}<button type="button" className="sh-link" onClick={() => setEdit({ id: p.id, name: p.name || "" })}>Rename</button>
                      </span>
                    )}
                  </th>
                  <td className="num">{p.visits}</td>
                  <td className="num">{p.days}</td>
                  <td>{p.usually || <span className="sh-dim">still learning</span>}</td>
                  <td className="num">{stay(p.avgMin)}</td>
                  <td>{p.lastAt ? ago(p.lastAt) : "—"}</td>
                  <td><a href={mapLink(p)} target="_blank" rel="noreferrer">Map</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="sh-dim">No place is learned for this phone yet. A place needs 3 stays of 5 minutes or more on 2 different days.</p>}
    </Section>
  );
}

/**
 * Every place Stashr learned, grouped by the phone that goes there, with the usual arrive and leave times; and what each model has
 * learned and whether it is really being used. Data: GET /home/learned-places/by-phone and GET /home/models.
 */
export default function PlacesPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try { setData(await getPlacesByPhone()); setError(""); }
    catch (e) { setError(errorMessage(e, "Could not load the phones.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  usePolling(load, 60000);

  const rename = async (id, name) => {
    try { await renameLearnedPlace(id, name); toast.success("Saved."); await load(); }
    catch (e) { toast.error(errorMessage(e, "Could not rename it.")); }
  };

  return (
    <main className="sh-page">
      <header className="sh-head">
        <div>
          <h1>Phones</h1>
          <p className="sh-dim">Live location and learned places, grouped by each connected phone.</p>
        </div>
      </header>
      {error ? <p className="sh-bad" role="alert">{error}</p> : null}
      <PairCard />
      <LiveMapCard />
      <TrailCard />
      {!data && !error ? <p className="sh-dim">Loading…</p> : null}
      {data && data.pending ? <p className="sh-dim">Routines appear after tonight's training (03:00).</p> : null}
      {data && !data.phones.length ? <p className="sh-dim">No family phones are paired yet. Link one in Stashr Location.</p> : null}
      {data ? data.phones.map((g) => <PhoneBlock key={g.phoneId} g={g} onRename={rename} />) : null}
      <ModelSwitch />
    </main>
  );
}

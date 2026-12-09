import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { Section } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import { getPlacesByPhone, getModelStatus, renameLearnedPlace } from "../../api/client";
import { ago } from "../../lib/smartHome";
import ModelSwitch from "./ModelSwitch";
import { HouseMapCard, LiveMapCard } from "./HomeMap";
import { TrailCard } from "./TrailMap";
import "../Render/RenderDashboard.css";
import "./SmartHome.css";

const pct = (v) => (v === null || v === undefined ? "—" : Math.round(v * 100) + "%");
const stay = (m) => (m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`);
const mapLink = (p) => `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=17/${p.lat}/${p.lon}`;

/** What a model tells you, in a line each: ready or still learning, how much it has seen, how good it is. */
function LearnedPanel({ s }) {
  if (!s) return null;
  const p = s.places;
  const use = s.use || {};
  const events = (use.place_arrive || 0) + (use.place_leave || 0);
  const known = (use.auto_agree || 0) + (use.auto_disagree || 0);
  const row = (name, state, text) => <div key={name}><dt>{name} <span className={state === "ready" ? "sh-ok" : "sh-dim"}>· {state}</span></dt><dd>{text}</dd></div>;
  return (
    <Section title="What Stashr has learned" subtitle="The same numbers as /models on Telegram. Training runs every night at 03:00.">
      <dl className="sh-stats">
        {row("Places", p.places ? "ready" : "still learning",
          `${p.places} place${p.places === 1 ? "" : "s"} (${p.named} named) from ${p.samples.toLocaleString()} saved points${p.sinceDays != null ? ` over ${p.sinceDays} days` : ""}${p.trainedAt ? ` · trained ${ago(p.trainedAt)} · arrivals found ${pct(p.recall)} · correct ${pct(p.precision)}${p.nextPlace != null ? ` · next place guessed ${pct(p.nextPlace)}` : ""}` : " · not trained yet"}`)}
        {row("Routines", s.routines.count ? "learning" : "waiting for places", s.routines.count ? `${s.routines.count} usual patterns across ${s.routines.phones} phone${s.routines.phones === 1 ? "" : "s"}; ${s.routines.reliable} firm enough to save battery` : "needs 3 visits of the same kind to a place")}
        {row("Daily model", s.daily.ready ? "ready" : "learning", `${s.daily.days} finished day${s.daily.days === 1 ? "" : "s"} (it trusts a usual day after ${s.daily.needed})${s.daily.beatsNaive != null ? ` · beats “same as yesterday” on ${pct(s.daily.beatsNaive)} of numbers` : ""}`)}
        {row("Habits", s.habits.people ? "ready" : "learning", s.habits.people ? `usual leave and arrive times known for ${s.habits.people} ${s.habits.people === 1 ? "person" : "people"}` : "needs 5 days that agree")}
        {row("Rooms", s.rooms ? "trained" : "not trained", s.rooms ? `${s.rooms} labelled scans` : "stand in a room and tap “main yahan hoon” in Smart home")}
      </dl>
      <h3 className="sh-sub">Is it really working? <span className="sh-dim">(last 7 days)</span></h3>
      <ul className="sh-list">
        {events || use.auto_fired ? <li>📍 Place model recognised {events} arrival{events === 1 ? "" : "s"} and departure{events === 1 ? "" : "s"}.{use.auto_fired ? ` Your place automations fired ${use.auto_fired} time${use.auto_fired === 1 ? "" : "s"}; the model, working it out on its own, ${known ? `agreed ${use.auto_agree || 0} of ${known} (${Math.round(((use.auto_agree || 0) / known) * 100)}%)` : "had no opinion yet"}.` : ""}</li> : null}
        {use.plan_resting ? <li>🔋 Battery plan told resting phones to sleep {use.plan_resting} time{use.plan_resting === 1 ? "" : "s"}{use.plan_stretch ? `, ${use.plan_stretch} of them longer because of a routine (about ${Math.round((use.plan_added_sec || 0) / 1800)} location checks saved, an estimate)` : ""}.</li> : null}
        {(use.dest_confirmed || 0) + (use.dest_blocked || 0) ? <li>🚗 Destination model looked at {(use.dest_confirmed || 0) + (use.dest_blocked || 0)} trips that looked like heading home: {use.dest_confirmed || 0} confirmed, {use.dest_blocked || 0} stopped as a false “coming home”.</li> : null}
        {use.eta_estimate ? <li>⏱ ETA model worked out {use.eta_estimate} arrival times.</li> : null}
        {use.habit_late ? <li>⏰ Habits sent {use.habit_late} “late today” reminder{use.habit_late === 1 ? "" : "s"}.</li> : null}
        {!events && !use.auto_fired && !use.plan_resting && !use.eta_estimate && !use.dest_confirmed && !use.dest_blocked && !use.habit_late
          ? <li className="sh-dim">No decision has used a model yet. They start being used as soon as places are learned (about a week of normal days).</li> : null}
      </ul>
    </Section>
  );
}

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
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try { setData(await getPlacesByPhone()); setError(""); }
    catch (e) { setError(errorMessage(e, "Could not load the places.")); }
    try { setStatus(await getModelStatus()); } catch { /* the learned panel is a bonus */ }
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
          <h1>Places by phone</h1>
          <p className="sh-dim">Every place Stashr learned, grouped by the phone that goes there. The same list is on Telegram as /myplaces.</p>
        </div>
      </header>
      {error ? <p className="sh-bad" role="alert">{error}</p> : null}
      <LiveMapCard />
      <HouseMapCard />
      <TrailCard />
      {!data && !error ? <p className="sh-dim">Loading…</p> : null}
      {data && data.pending ? <p className="sh-dim">Routines appear after tonight's training (03:00).</p> : null}
      {data && !data.phones.length ? <p className="sh-dim">No family phones are paired yet. Link one in Stashr Location.</p> : null}
      {data ? data.phones.map((g) => <PhoneBlock key={g.phoneId} g={g} onRename={rename} />) : null}
      <LearnedPanel s={status} />
      <ModelSwitch />
    </main>
  );
}

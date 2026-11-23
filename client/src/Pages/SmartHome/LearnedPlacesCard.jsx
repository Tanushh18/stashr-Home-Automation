import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { Section, useConfirm } from "../Render/RenderUi";
import { usePolling } from "../Render/renderHooks";
import { errorMessage } from "../Render/renderUtils";
import {
  getLearnedPlaces, setLearnedPlacesSettings, trainLearnedPlaces, renameLearnedPlace, deleteLearnedPlace, mergeLearnedPlaces, wipeLearnedPlaces, getTrainingStats, downloadTrainingExport
} from "../../api/client";
import { ago } from "../../lib/smartHome";

const pct = (v) => (v === null || v === undefined ? "—" : Math.round(v * 100) + "%");
const minText = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

/**
 * The places Stashr learned from the family's phones: what they are called, how often they were visited, how sure the model is about each,
 * and who is where. Names come from the home spot, saved Places, or a question on Telegram, and can be changed here.
 * See docs/PLACE_LEARNING_PLAN.md and docs/PLACE_LEARNING_RESEARCH.md.
 */
export default function LearnedPlacesCard({ phones = [] }) {
  const confirm = useConfirm();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [edit, setEdit] = useState({ id: "", name: "" });
  const [mergeFrom, setMergeFrom] = useState("");
  const [kept, setKept] = useState(null);

  const load = useCallback(async () => {
    try { setData(await getLearnedPlaces()); setError(""); }
    catch (e) { setError(errorMessage(e, "Could not load the learned places.")); }
    try { setKept(await getTrainingStats()); } catch { /* the numbers are a bonus */ }
  }, []);
  const download = async () => {
    setBusy("download");
    try {
      const blob = await downloadTrainingExport();
      const url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url; a.download = `stashr-my-data-${new Date().toISOString().slice(0, 10)}.ndjson`; a.click(); URL.revokeObjectURL(url);
    } catch (e) { toast.error(errorMessage(e, "Could not download the data.")); }
    finally { setBusy(""); }
  };
  useEffect(() => { load(); }, [load]);
  usePolling(load, 60000);

  const run = async (key, fn, ok) => {
    setBusy(key);
    try { const r = await fn(); if (r && r.places) setData(r); else await load(); if (ok) toast.success(ok); return r; }
    catch (e) { toast.error(errorMessage(e, "That did not work.")); return null; }
    finally { setBusy(""); }
  };

  if (!data && !error) return <Section title="Places Stashr learned" subtitle="Loading…"><p className="sh-dim">Loading…</p></Section>;
  if (!data) return <Section title="Places Stashr learned"><p className="sh-bad" role="alert">{error}</p></Section>;

  const names = Object.fromEntries(data.places.map((p) => [p.id, p.name || "(no name yet)"]));
  const whoIs = (phoneId) => { const ph = phones.find((x) => x.id === phoneId); return ph ? (ph.person || ph.name) : "A phone"; };
  const acc = data.accuracy || {};
  const overall = acc.overall || {};
  const next = acc.nextPlace || {};
  const named = data.places.filter((p) => p.name).length;

  const save = async () => {
    const name = edit.name.trim();
    if (!name) return;
    const r = await run("rename", () => renameLearnedPlace(edit.id, name), "Saved.");
    if (r) setEdit({ id: "", name: "" });
  };
  const forget = async (p) => {
    if (!(await confirm.ask({ title: `Forget ${p.name || "this place"}?`, message: "Stashr stops treating it as a place. If your phones keep going there, it is learned again after a few more visits (and asked about again).", confirmLabel: "Forget", danger: true }))) return;
    run("forget", () => deleteLearnedPlace(p.id), "Forgotten.");
  };
  const merge = async (into) => {
    const from = mergeFrom; setMergeFrom("");
    if (!from || !into || from === into) return;
    if (!(await confirm.ask({ title: "Merge these two places?", message: `${names[from]} becomes part of ${names[into]}. Use this when they are really the same place.`, confirmLabel: "Merge" }))) return;
    run("merge", () => mergeLearnedPlaces(from, into), "Merged.");
  };
  const wipe = async () => {
    if (!(await confirm.ask({ title: "Delete everything Stashr collected for this?", message: `All ${data.samples} kept location and Wi-Fi samples and every learned place are deleted. Learning starts again from nothing if it stays switched on.`, confirmLabel: "Delete everything", danger: true }))) return;
    run("wipe", wipeLearnedPlaces, "Deleted.");
  };

  return (
    <Section
      title="Places Stashr learned"
      subtitle={data.enabled ? `${data.places.length} place${data.places.length === 1 ? "" : "s"} · ${named} named · learning from ${data.samples.toLocaleString()} samples${data.since ? ` since ${ago(data.since)}` : ""}` : "Learning is off"}
      actions={<label className="sh-switch"><input type="checkbox" checked={data.enabled} disabled={Boolean(busy)} onChange={(e) => run("on", () => setLearnedPlacesSettings({ enabled: e.target.checked }), e.target.checked ? "Learning is on." : "Learning is off. Nothing new is kept.")} />Learn places</label>}
    >
      {confirm.dialog}
      <p className="sh-dim">
        Each phone's reports (its position and the Wi-Fi networks nearby, never their names) are kept for 120 days. Every night a model learns the places a phone keeps going to,
        recognises them by position and Wi-Fi together, and tells you on Telegram when someone reaches or leaves one. Nothing is sent anywhere else.
      </p>

      {data.phones.some((x) => x.placeId) ? (
        <dl className="sh-stats">
          {data.phones.filter((x) => x.placeId).map((x) => (
            <div key={x.phone}><dt>{whoIs(x.phone)} is at</dt><dd>{names[x.placeId] || "a place"}{x.since ? <span className="sh-dim"> · since {ago(x.since)}</span> : null}</dd></div>
          ))}
        </dl>
      ) : null}

      {data.places.length ? (
        <div className="sh-scroll">
          <table className="sh-data sh-data--sticky">
            <caption className="sh-sr">Places Stashr learned</caption>
            <thead><tr>
              <th scope="col">Place</th><th scope="col" className="num">Visits</th><th scope="col" className="num">Days</th><th scope="col">Usually</th>
              <th scope="col" className="num">Stay</th><th scope="col" className="num">Arrivals right</th><th scope="col" className="num">Time off</th><th scope="col">Last visit</th><th scope="col"><span className="sh-sr">Actions</span></th>
            </tr></thead>
            <tbody>
              {data.places.map((p) => (
                <tr key={p.id}>
                  <th scope="row">
                    {edit.id === p.id ? (
                      <span className="sh-row">
                        <input value={edit.name} onChange={(e) => setEdit({ id: p.id, name: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEdit({ id: "", name: "" }); }} maxLength={24} placeholder="Name" aria-label="Place name" autoFocus />
                        <button type="button" className="rd-btn rd-btn--primary" disabled={busy === "rename"} onClick={save}>Save</button>
                        <button type="button" className="rd-btn rd-btn--quiet" onClick={() => setEdit({ id: "", name: "" })}>Cancel</button>
                      </span>
                    ) : (
                      <>{p.name || <em className="sh-tag is-new">Not named</em>}{p.source === "auto" ? <span className="sh-dim"> · from your settings</span> : null}</>
                    )}
                  </th>
                  <td className="num">{p.visits}</td><td className="num">{p.days}</td>
                  <td>{p.usually || "—"}</td>
                  <td className="num">{p.avgMin ? minText(p.avgMin) : "—"}</td>
                  <td className="num">{pct(p.precision)}</td>
                  <td className="num">{p.medianErrMin === null || p.medianErrMin === undefined ? "—" : `${p.medianErrMin} min`}</td>
                  <td>{p.lastVisitAt ? ago(p.lastVisitAt) : "—"}</td>
                  <td>
                    <span className="sh-row">
                      <button type="button" className="rd-btn rd-btn--quiet" onClick={() => setEdit({ id: p.id, name: p.name || "" })}>{p.name ? "Rename" : "Name it"}</button>
                      {mergeFrom === p.id ? (
                        <select value="" onChange={(e) => merge(e.target.value)} aria-label={`Merge ${names[p.id]} into`} autoFocus onBlur={() => setMergeFrom("")}>
                          <option value="">Same place as…</option>
                          {data.places.filter((x) => x.id !== p.id).map((x) => <option key={x.id} value={x.id}>{names[x.id]}</option>)}
                        </select>
                      ) : data.places.length > 1 ? <button type="button" className="rd-btn rd-btn--quiet" onClick={() => setMergeFrom(p.id)}>Merge</button> : null}
                      <button type="button" className="rd-btn rd-btn--danger-quiet" disabled={busy === "forget"} onClick={() => forget(p)}>Forget</button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sh-dim">{data.enabled ? "No place yet. Stashr needs about a week of normal days: a place has to be visited three times on two different days. The first model is made by itself as soon as there are enough samples." : "Switch learning on to start."}</p>
      )}

      {acc.trainedAt ? (
        <>
          <h3 className="sh-h3">How good is it?</h3>
          <dl className="sh-stats">
            <div><dt>Arrivals it got right</dt><dd>{pct(overall.precision)}</dd></div>
            <div><dt>Arrivals it caught</dt><dd>{pct(overall.recall)}</dd></div>
            <div><dt>Time off (median)</dt><dd>{overall.medianErrMin === null || overall.medianErrMin === undefined ? "—" : `${overall.medianErrMin} min`}</dd></div>
            <div><dt>Next place guessed</dt><dd>{pct(next.top1)}</dd></div>
          </dl>
          <p className="sh-dim">
            Scored by leaving out each of the last 14 days, learning from the rest, and replaying the day ({overall.n || 0} arrivals checked; {next.n || 0} next-place guesses).
            Learned {ago(acc.trainedAt)} from {acc.samples ? acc.samples.toLocaleString() : 0} samples. {acc.kept || ""}
          </p>
        </>
      ) : null}

      {kept ? (
        <>
          <h3 className="sh-h3">What is kept for training</h3>
          <div className="sh-scroll sh-scroll--fit">
            <table className="sh-data sh-data--narrow">
              <caption className="sh-sr">Training data kept</caption>
              <thead><tr><th scope="col">Data</th><th scope="col" className="num">Rows</th><th scope="col">Since</th><th scope="col" className="num">Kept for</th></tr></thead>
              <tbody>
                {[["Positions and Wi-Fi heard", kept.samples, kept.keptDays.samples], ["Devices on the home Wi-Fi", kept.lan, kept.keptDays.lan], ["Every fix and decision", kept.train, kept.keptDays.train], ["Home timeline", kept.events, kept.keptDays.events]].map(([name, x, days]) => (
                  <tr key={name}><th scope="row">{name}</th><td className="num">{x.rows.toLocaleString()}</td><td>{x.from ? ago(x.from) : "—"}</td><td className="num">{days} days</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sh-dim">All of your phones' reports are saved as they are (Wi-Fi network ids hashed, no names). After a week or a month, download everything and train a model on it.</p>
        </>
      ) : null}

      <div className="sh-row">
        <button type="button" className="rd-btn rd-btn--primary" disabled={Boolean(busy)} onClick={download}>{busy === "download" ? "Preparing…" : "Download all my data"}</button>
        <label className="sh-switch"><input type="checkbox" checked={data.askNames} disabled={Boolean(busy) || !data.enabled} onChange={(e) => run("ask", () => setLearnedPlacesSettings({ askNames: e.target.checked }))} />Ask me on Telegram what a new place is called</label>
        <button type="button" className="rd-btn rd-btn--quiet" disabled={Boolean(busy) || !data.enabled} onClick={() => run("train", trainLearnedPlaces, "Learned again.")}>{busy === "train" ? "Learning…" : "Learn again now"}</button>
        <button type="button" className="rd-btn rd-btn--danger-quiet" disabled={Boolean(busy)} onClick={wipe}>Delete collected data</button>
      </div>
    </Section>
  );
}

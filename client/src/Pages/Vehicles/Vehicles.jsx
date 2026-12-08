import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { getVehicles, getVehicleSettings, saveVehicleSettings, addVehicle, saveVehicle, deleteVehicle, addVehicleDoc, saveVehicleDoc, deleteVehicleDoc } from "../../api/client";
import { Section, Skeleton, useConfirm } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import "../Render/RenderDashboard.css";
import "../Bills/Bills.css";
import "./Vehicles.css";

const KINDS = [["car", "🚗 Car"], ["bike", "🏍️ Bike"], ["scooter", "🛵 Scooter"], ["ev", "⚡ EV"], ["truck", "🚚 Truck"], ["other", "🚘 Other"]];
const FUELS = [["", "—"], ["petrol", "Petrol"], ["diesel", "Diesel"], ["cng", "CNG"], ["electric", "Electric"], ["hybrid", "Hybrid"], ["other", "Other"]];
const ICON = Object.fromEntries(KINDS.map(([k, l]) => [k, l.split(" ")[0]]));
const TONE = { expired: "bad", today: "bad", soon: "warn", ok: "ok", none: "" };
const EMPTY_V = { name: "", kind: "car", fuel: "", year: "", regNo: "", makeModel: "", chassis: "", engine: "", notes: "" };
const EMPTY_D = { type: "puc", label: "", issuedOn: "", expiresOn: "", number: "", provider: "", notes: "" };
/** How long a paper usually lasts, to fill the expiry from the issue date (months). */
const VALID_MONTHS = { puc: 6, insurance: 12, fitness: 24, road_tax: 12, fastag: 60, service: 6 };

const addMonths = (day, n) => {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, last) - 1 || 1).padStart(2, "0")}`;
};
const nice = (day) => (day ? new Date(day + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "");
export function expiryWord(d) {
  if (d.state === "none") return "No expiry";
  const n = d.daysLeft;
  if (n < 0) return `Expired ${-n} day${n === -1 ? "" : "s"} ago`;
  if (n === 0) return "Expires today";
  if (n === 1) return "Expires tomorrow";
  if (n <= 60) return `${n} days left`;
  const months = Math.round(n / 30.4);
  return months < 24 ? `${months} months left` : `${Math.round(n / 365)} years left`;
}

/** Reminders to a WhatsApp group (the home tablet sends them with normal WhatsApp). Uses the bill reminders' group until one is saved. */
function WhatsAppReminders() {
  const [cfg, setCfg] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { getVehicleSettings().then(setCfg).catch(() => setCfg({ group: "", days: [15, 7, 3, 1, 0] })); }, []);
  if (!cfg) return null;
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      const days = String(cfg.daysText ?? cfg.days.join(",")).split(/[ ,]+/).filter(Boolean).map(Number);
      setCfg(await saveVehicleSettings({ group: cfg.group, days })); toast.success(cfg.group ? "Saved. Reminders will go to the group." : "Saved. No group reminders.");
    } catch (err) { toast.error(errorMessage(err, "Could not save.")); } finally { setBusy(false); }
  };
  return (
    <Section id="vehicles-whatsapp-reminders" title="WhatsApp group reminders" subtitle={"Before a paper runs out, Stashr sends the vehicle, the paper and its date to your WhatsApp group (from 9 am, once per step, never the numbers). Needs your home tablet online." + (cfg.fromBills ? " Using your bills' group until you save one here." : "")}>
      <form className="bl-form" onSubmit={save}>
        <label>Group name (exactly as in WhatsApp)<input value={cfg.group} maxLength={80} onChange={(e) => setCfg({ ...cfg, group: e.target.value })} placeholder="We three" /></label>
        <label>Days before expiry (0 = the day itself)<input value={cfg.daysText ?? cfg.days.join(", ")} onChange={(e) => setCfg({ ...cfg, daysText: e.target.value })} placeholder="15, 7, 3, 1, 0" /></label>
        <button type="submit" className="rd-btn" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </form>
    </Section>
  );
}

function VehicleForm({ initial, onDone, onCancel }) {
  const [f, setF] = useState({ ...EMPTY_V, ...initial, year: initial?.year ?? "" });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      const body = { name: f.name, kind: f.kind, fuel: f.fuel, year: f.year === "" ? null : Number(f.year), regNo: f.regNo, makeModel: f.makeModel, chassis: f.chassis, engine: f.engine, notes: f.notes };
      if (initial?.id) await saveVehicle(initial.id, body); else await addVehicle(body);
      toast.success(initial?.id ? "Saved." : "Vehicle added. Now add its papers."); onDone();
    } catch (err) { toast.error(errorMessage(err, "Could not save.")); } finally { setBusy(false); }
  };
  return (
    <Section id="vehicle-editor" title={initial?.id ? "Edit vehicle" : "Add a vehicle"} subtitle="Registration, chassis and engine numbers are encrypted with your vault key.">
      <form className="bl-form" onSubmit={save}>
        <label>Name<input value={f.name} onChange={set("name")} maxLength={60} placeholder="Creta, Papa's Activa" required autoFocus /></label>
        <label>Kind<select className="vh-select" value={f.kind} onChange={set("kind")}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label>Registration no.<input value={f.regNo} onChange={set("regNo")} maxLength={20} placeholder="HR26 AB 1234" /></label>
        <label>Make and model<input value={f.makeModel} onChange={set("makeModel")} maxLength={60} placeholder="Hyundai Creta SX" /></label>
        <label>Fuel<select className="vh-select" value={f.fuel} onChange={set("fuel")}>{FUELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label>Year<input value={f.year} onChange={set("year")} inputMode="numeric" maxLength={4} placeholder="2021" /></label>
        <label>Chassis no.<input value={f.chassis} onChange={set("chassis")} maxLength={40} /></label>
        <label>Engine no.<input value={f.engine} onChange={set("engine")} maxLength={40} /></label>
        <label className="bl-wide">Notes<input value={f.notes} onChange={set("notes")} maxLength={300} placeholder="Tyre size, key code, dealer…" /></label>
        <div className="bl-row bl-wide"><button type="submit" className="rd-btn rd-btn--primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button><button type="button" className="rd-btn" onClick={onCancel}>Cancel</button></div>
      </form>
    </Section>
  );
}

function DocForm({ vehicle, initial, docTypes, onDone, onCancel }) {
  const [f, setF] = useState({ ...EMPTY_D, ...initial });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => {
    const next = { ...x, [k]: e.target.value };
    // A new issue date fills the usual expiry (PUC 6 months, insurance 1 year…) unless an expiry was typed.
    if (k === "issuedOn" && next.issuedOn && VALID_MONTHS[next.type] && (!x.expiresOn || x.autoExpiry)) { next.expiresOn = addMonths(next.issuedOn, VALID_MONTHS[next.type]); next.autoExpiry = true; }
    if (k === "expiresOn") next.autoExpiry = false;
    return next;
  });
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    try {
      const body = { type: f.type, label: f.label, issuedOn: f.issuedOn, expiresOn: f.expiresOn, number: f.number, provider: f.provider, notes: f.notes };
      if (initial?.id) await saveVehicleDoc(vehicle.id, initial.id, body); else await addVehicleDoc(vehicle.id, body);
      toast.success("Saved."); onDone();
    } catch (err) { toast.error(errorMessage(err, "Could not save.")); } finally { setBusy(false); }
  };
  return (
    <form className="bl-form vh-docform" onSubmit={save}>
      <label>Paper<select className="vh-select" value={f.type} onChange={set("type")}>{Object.entries(docTypes).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label>Name (optional)<input value={f.label} onChange={set("label")} maxLength={60} placeholder={docTypes[f.type]} /></label>
      <label>Issued on<input type="date" value={f.issuedOn} onChange={set("issuedOn")} /></label>
      <label>Expires on{f.type === "service" ? " (next service)" : ""}<input type="date" value={f.expiresOn} onChange={set("expiresOn")} /></label>
      <label>{f.type === "insurance" ? "Policy no." : f.type === "licence" ? "Licence no." : "Certificate / no."}<input value={f.number} onChange={set("number")} maxLength={60} /></label>
      <label>{f.type === "insurance" ? "Insurer" : f.type === "service" ? "Service centre" : "Issued by"}<input value={f.provider} onChange={set("provider")} maxLength={60} /></label>
      <label className="bl-wide">Notes<input value={f.notes} onChange={set("notes")} maxLength={300} placeholder={f.type === "service" ? "At 45,000 km, oil + filters" : ""} /></label>
      <div className="bl-row bl-wide"><button type="submit" className="rd-btn rd-btn--primary" disabled={busy}>{busy ? "Saving…" : "Save paper"}</button><button type="button" className="rd-btn" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

function DocRow({ vehicle, doc, onEdit, onChanged }) {
  const { ask, dialog } = useConfirm();
  const tone = TONE[doc.state] || "";
  const remove = async () => {
    if (!(await ask({ title: "Delete paper", message: `Delete ${doc.name} of ${vehicle.name}?`, confirmLabel: "Delete", danger: true }))) return;
    try { await deleteVehicleDoc(vehicle.id, doc.id); toast.success("Deleted."); onChanged(); } catch (e) { toast.error(errorMessage(e, "Could not delete.")); }
  };
  return (
    <li className={"bl-item vh-doc" + (tone ? " is-" + tone : "")}>
      <div className="bl-main">
        <b>{doc.name}</b>
        <span className={"bl-when" + (tone ? " is-" + tone : "")}>{expiryWord(doc)}</span>
        <small>{doc.expiresOn ? `Valid till ${nice(doc.expiresOn)}` : ""}{doc.issuedOn ? ` · issued ${nice(doc.issuedOn)}` : ""}{doc.provider ? ` · ${doc.provider}` : ""}{doc.number ? ` · No. ${doc.number}` : ""}</small>
        {doc.notes ? <small>{doc.notes}</small> : null}
      </div>
      <div className="bl-actions">
        <button className="rd-btn" onClick={() => onEdit(doc)}>{doc.state === "expired" || doc.state === "today" || doc.state === "soon" ? "Renew" : "Edit"}</button>
        <button className="rd-btn rd-btn--danger-quiet" onClick={remove}>Delete</button>
      </div>
      {dialog}
    </li>
  );
}

function VehicleCard({ vehicle, docTypes, onEdit, onChanged }) {
  const [docForm, setDocForm] = useState(null);     // null | {} new | a paper
  const { ask, dialog } = useConfirm();
  const missing = ["insurance", "puc", "rc"].filter((t) => !vehicle.docs.some((d) => d.type === t));
  const remove = async () => {
    if (!(await ask({ title: "Delete vehicle", message: `Delete ${vehicle.name} and all its papers? This cannot be undone.`, confirmLabel: "Delete", danger: true }))) return;
    try { await deleteVehicle(vehicle.id); toast.success("Deleted."); onChanged(); } catch (e) { toast.error(errorMessage(e, "Could not delete.")); }
  };
  const done = () => { setDocForm(null); onChanged(); };
  return (
    <section id={"vehicle-record-" + vehicle.id} className={"vh-card is-" + (TONE[vehicle.state] || "none")}>
      <header className="vh-card-head">
        <div className="vh-icon" aria-hidden>{ICON[vehicle.kind] || "🚘"}</div>
        <div className="vh-title">
          <h2>{vehicle.name}</h2>
          <p>{[vehicle.regNo && <span key="r" className="vh-plate">{vehicle.regNo}</span>, [vehicle.makeModel, vehicle.year, vehicle.fuel && vehicle.fuel[0].toUpperCase() + vehicle.fuel.slice(1)].filter(Boolean).join(" · ")]}</p>
        </div>
        {vehicle.attention > 0 && <span className={"vh-badge is-" + TONE[vehicle.state]}>{vehicle.attention} need{vehicle.attention === 1 ? "s" : ""} attention</span>}
        <div className="vh-card-actions">
          <button className="rd-btn" onClick={() => onEdit(vehicle)}>Edit</button>
          <button className="rd-btn rd-btn--danger-quiet" onClick={remove}>Delete</button>
        </div>
      </header>
      {vehicle.docs.length ? <ul className="bl-list">{vehicle.docs.map((d) => docForm?.id === d.id
        ? <li key={d.id}><DocForm vehicle={vehicle} initial={d} docTypes={docTypes} onDone={done} onCancel={() => setDocForm(null)} /></li>
        : <DocRow key={d.id} vehicle={vehicle} doc={d} onEdit={setDocForm} onChanged={onChanged} />)}</ul>
        : <p className="bl-dim">No papers yet. Add the insurance, PUC and RC so Stashr can remind you before they run out.</p>}
      {docForm && !docForm.id && <DocForm vehicle={vehicle} initial={docForm} docTypes={docTypes} onDone={done} onCancel={() => setDocForm(null)} />}
      {!docForm && (
        <div className="bl-row">
          <button className="rd-btn rd-btn--primary" onClick={() => setDocForm({})}>Add a paper</button>
          {missing.map((t) => <button key={t} className="rd-btn vh-quick" onClick={() => setDocForm({ type: t })}>+ {docTypes[t]}</button>)}
        </div>
      )}
      {dialog}
    </section>
  );
}

export default function Vehicles() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);       // null | {} new | a vehicle
  const load = useCallback(async () => {
    try { setData(await getVehicles()); setError(""); } catch (e) { setError(errorMessage(e, "Could not load your vehicles.")); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const attention = data?.attention || [];
  return (
    <main className="bl-page">
      <header className="bl-head">
        <div><h1>My vehicles</h1><p className="bl-dim">Every vehicle's papers in one place: insurance, PUC, RC, fitness, road tax, next service. Telegram (and your WhatsApp group) remind you before something runs out, from 9 am, and on the day.</p></div>
        {!editing && <button className="rd-btn rd-btn--primary" onClick={() => setEditing({})}>Add a vehicle</button>}
      </header>
      {error && <p className="bl-bad" role="alert">{error}</p>}
      <WhatsAppReminders />
      {editing && <VehicleForm initial={editing} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); load(); }} />}
      {!data ? <Skeleton lines={4} /> : (
        <>
          {attention.length > 0 && (
            <div className="vh-alert" role="status">
              <b>⚠️ {attention.length} paper{attention.length === 1 ? "" : "s"} need{attention.length === 1 ? "s" : ""} attention</b>
              <ul>{attention.map((a) => <li key={a.id} className={"is-" + TONE[a.state]}>{a.vehicle}: {a.name} — {expiryWord(a)}{a.expiresOn ? ` (${nice(a.expiresOn)})` : ""}</li>)}</ul>
            </div>
          )}
          {data.vehicles.length ? data.vehicles.map((v) => <VehicleCard key={v.id} vehicle={v} docTypes={data.docTypes} onEdit={setEditing} onChanged={load} />)
            : !editing && <Section title="No vehicles yet"><p className="bl-dim">Add your car or bike, then its papers. Pollution (PUC) usually lasts 6 months, insurance a year: fill the issue date and Stashr fills the expiry.</p></Section>}
        </>
      )}
    </main>
  );
}

import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { Section, useConfirm } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import { getModelMode, setModelMode, setModelPrep, getPlaceReminders, addPlaceReminder, deletePlaceReminder } from "../../api/client";
import { ago } from "../../lib/smartHome";
import "../Render/RenderDashboard.css";
import "./SmartHome.css";

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * The switch for what the learned models DECIDE. Off (the default): every rule you set runs as before and the models only write down what
 * they would have done; on: the same decisions are carried out. Data: GET/PUT /home/models/mode, PUT /home/models/prep, /home/place-reminders.
 */
export default function ModelSwitch() {
  const [m, setM] = useState(null);
  const [list, setList] = useState([]);
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState({ person: "", place: "", event: "arrive", text: "" });
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try { setM(await getModelMode()); } catch { /* the switch is a bonus on this page */ }
    try { setList((await getPlaceReminders()).reminders || []); } catch { /* same */ }
  }, []);
  useEffect(() => { load(); }, [load]);

  const flip = async (on) => {
    if (on && m && !m.ready && !(await confirm.ask({
      title: "Switch on before 25 days of data?",
      message: `Stashr has ${plural(m.dataDays, "day")} of data. The models work best after about ${m.targetDays}. You can switch it off again any time.`, confirmLabel: "Switch on"
    }))) return;
    setBusy("mode");
    try { setM(await setModelMode(on)); toast.success(on ? "The models now decide." : "Your rules run as you set them."); }
    catch (e) { toast.error(errorMessage(e, "Could not change it.")); }
    finally { setBusy(""); }
  };
  const savePrep = async (sceneId, minutes) => {
    setBusy("prep");
    try { setM(await setModelPrep(sceneId, minutes)); toast.success("Saved."); }
    catch (e) { toast.error(errorMessage(e, "Could not save it.")); }
    finally { setBusy(""); }
  };
  const add = async (e) => {
    e.preventDefault();
    if (!form.place.trim() || !form.text.trim()) return;
    setBusy("add");
    try { await addPlaceReminder(form); setForm({ person: "", place: "", event: "arrive", text: "" }); await load(); toast.success("Saved."); }
    catch (er) { toast.error(errorMessage(er, "Could not save it.")); }
    finally { setBusy(""); }
  };
  const remove = async (id) => {
    try { await deletePlaceReminder(id); await load(); } catch (er) { toast.error(errorMessage(er, "Could not remove it.")); }
  };

  if (!m) return null;
  const w = m.wouldHave, d = m.did;
  return (
    <Section
      title="Let the models decide"
      subtitle={m.on ? `On${m.since ? ` since ${ago(m.since)}` : ""}` : "Off: your own rules run as you set them"}
      actions={<label className="sh-switch"><input type="checkbox" checked={m.on} disabled={busy === "mode"} onChange={(e) => flip(e.target.checked)} />{m.on ? "On" : "Off"}</label>}
    >
      {confirm.dialog}
      {!m.on ? (
        <>
          <p className="sh-dim">The models keep learning, but they send nothing and change nothing. They only write down what they <em>would</em> have done, so you can judge them on real days first.</p>
          <p><progress max={m.targetDays} value={Math.min(m.dataDays, m.targetDays)} aria-label="Days of data" /> {m.dataDays} of {m.targetDays} days of data{m.ready ? " · ready to switch on" : ""}</p>
          <p className="sh-dim">Would have done in the last 30 days: {plural(w.circle, "place-rule change")}, {plural(w.reminder, "place reminder")}, {plural(w.prep, "scene")} before arrival, {plural(w.late, "“later than usual” note")}.</p>
        </>
      ) : (
        <p className="sh-dim">Your place rules follow the place model's steadier reading. Done in the last 30 days: {plural(d.reminder, "place reminder")}, {plural(d.prep, "scene")} before arrival, {plural(d.late, "“later than usual” note")}.</p>
      )}

      <h3 className="sh-sub">Scene before someone arrives</h3>
      <div className="sh-row">
        <label>Scene{" "}
          <select value={m.prep.sceneId} disabled={busy === "prep"} onChange={(e) => savePrep(e.target.value, m.prep.minutes)}>
            <option value="">None</option>
            {m.scenes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label>when they are about{" "}
          <input type="number" min="2" max="30" value={m.prep.minutes} disabled={busy === "prep" || !m.prep.sceneId} onChange={(e) => setM({ ...m, prep: { ...m.prep, minutes: e.target.value } })} onBlur={(e) => savePrep(m.prep.sceneId, Number(e.target.value))} style={{ width: "4rem" }} /> min away
        </label>
      </div>

      <h3 className="sh-sub">Reminders that wait for a place</h3>
      <p className="sh-dim">Also on Telegram: <code>/yaad Mukta Home dudh lana</code>.</p>
      <form className="sh-row" onSubmit={add}>
        <input placeholder="Who (empty = anyone)" value={form.person} onChange={(e) => setForm({ ...form, person: e.target.value })} aria-label="Person" maxLength={60} />
        <input placeholder="Place, e.g. Home" value={form.place} onChange={(e) => setForm({ ...form, place: e.target.value })} aria-label="Place" maxLength={80} required />
        <select value={form.event} onChange={(e) => setForm({ ...form, event: e.target.value })} aria-label="When"><option value="arrive">reaches</option><option value="leave">leaves</option></select>
        <input placeholder="What to remind" value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} aria-label="Reminder" maxLength={300} required />
        <button type="submit" className="rd-btn rd-btn--primary" disabled={busy === "add"}>Add</button>
      </form>
      {list.length ? (
        <ul className="sh-list">
          {list.map((r) => (
            <li key={r.id}>{r.person || "Anyone"} · {r.event === "leave" ? "leaves" : "reaches"} <strong>{r.place}</strong>: {r.text}{" "}
              <button type="button" className="sh-link" onClick={() => remove(r.id)}>Remove</button></li>
          ))}
        </ul>
      ) : <p className="sh-dim">None waiting.</p>}
    </Section>
  );
}

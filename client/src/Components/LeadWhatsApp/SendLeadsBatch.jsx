import React, { useEffect, useState } from "react";
import { getShareContacts, shareLeadsBatch, getLeadBatches, cancelLeadBatch } from "../../api/client";

const pad = (n) => String(n).padStart(2, "0");
const localInput = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** Sends several leads together from the home tablet's WhatsApp: now, at a set time, or after a timer, one lead every few minutes. */
export default function SendLeadsBatch({ leads, onClose, onDone }) {
  const [contacts, setContacts] = useState([]);
  const [pick, setPick] = useState("new");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [when, setWhen] = useState("now");        // now | timer | at
  const [delay, setDelay] = useState(30);
  const [at, setAt] = useState(localInput(Date.now() + 3600000));
  const [gap, setGap] = useState(2);
  const [batches, setBatches] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadBatches = () => getLeadBatches().then((r) => setBatches(r.batches || [])).catch(() => {});
  useEffect(() => {
    getShareContacts().then((r) => { setContacts(r.contacts || []); if (r.contacts && r.contacts[0]) setPick(r.contacts[0].id); }).catch(() => {});
    loadBatches();
  }, []);
  const chosen = contacts.find((c) => c.id === pick);

  const send = async () => {
    setBusy(true); setError("");
    try {
      const to = chosen ? { phone: chosen.phone, name: chosen.name } : { phone, name };
      const body = { ids: leads.map((l) => l.id), ...to, note, gapMin: gap };
      if (when === "timer") body.delayMin = Number(delay) || 0;
      if (when === "at") body.at = new Date(at).toISOString();
      const r = await shareLeadsBatch(body);
      onDone && onDone(r.batch, when); onClose();
    } catch (e) { setError(e?.response?.data?.error || e.message || "Could not schedule."); }
    finally { setBusy(false); }
  };
  const cancel = async (id) => { await cancelLeadBatch(id).catch(() => {}); loadBatches(); };

  const box = { position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", display: "grid", placeItems: "center", zIndex: 1000, padding: 16 };
  const card = { background: "var(--surface, #fff)", color: "var(--text, #111)", borderRadius: 14, padding: 18, width: "min(480px, 100%)", maxHeight: "92vh", overflow: "auto", boxShadow: "0 10px 40px rgba(0,0,0,.25)", display: "grid", gap: 10 };
  const field = { width: "100%", padding: "9px 10px", borderRadius: 9, border: "1px solid rgba(127,127,127,.4)", background: "transparent", color: "inherit", font: "inherit", boxSizing: "border-box" };
  const canSend = !busy && (chosen || phone.replace(/\D/g, "").length >= 10);
  return (
    <div style={box} onClick={onClose} role="dialog" aria-modal="true" aria-label="Send leads on WhatsApp">
      <div style={card} onClick={(e) => e.stopPropagation()}>
        <strong>Send {leads.length} leads on WhatsApp</strong>
        <small style={{ opacity: 0.75 }}>{leads.map((l) => l.name || l.phone).slice(0, 6).join(", ")}{leads.length > 6 ? ` +${leads.length - 6} more` : ""}</small>
        <label style={{ display: "grid", gap: 4 }}>Send to
          <select style={field} value={pick} onChange={(e) => setPick(e.target.value)}>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.name ? `${c.name} · ` : ""}{c.phone}</option>)}
            <option value="new">+ New number…</option>
          </select>
        </label>
        {!chosen ? (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <input style={field} placeholder="Name (e.g. Papa)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            <input style={field} placeholder="10-digit mobile" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        ) : null}
        <input style={field} placeholder="Note on top (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        <label style={{ display: "grid", gap: 4 }}>When
          <select style={field} value={when} onChange={(e) => setWhen(e.target.value)}>
            <option value="now">Now</option>
            <option value="timer">After a timer</option>
            <option value="at">At a set date and time</option>
          </select>
        </label>
        {when === "timer" ? <label style={{ display: "flex", gap: 8, alignItems: "center" }}>Start in <input style={{ ...field, width: 90 }} type="number" min="1" max="1440" value={delay} onChange={(e) => setDelay(e.target.value)} /> minutes</label> : null}
        {when === "at" ? <input style={field} type="datetime-local" value={at} min={localInput(Date.now())} onChange={(e) => setAt(e.target.value)} /> : null}
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>One lead every <input style={{ ...field, width: 70 }} type="number" min="1" max="240" value={gap} onChange={(e) => setGap(Number(e.target.value) || 1)} /> min</label>
        {error ? <span style={{ color: "#d33" }}>{error}</span> : null}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>Close</button>
          <button type="button" className="btn btn--primary" onClick={send} disabled={!canSend}>{busy ? "Saving…" : when === "now" ? "Send now" : "Schedule"}</button>
        </div>
        {batches.length ? (
          <div style={{ display: "grid", gap: 6, borderTop: "1px solid rgba(127,127,127,.3)", paddingTop: 8 }}>
            <strong style={{ fontSize: 13 }}>Waiting to go out</strong>
            {batches.map((b) => (
              <div key={b.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
                <span>{b.name || b.phone} · {b.sent}/{b.total} sent · {new Date(b.runAt).toLocaleString()}{b.lastError ? ` · ${b.lastError}` : ""}</span>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => cancel(b.id)}>Cancel</button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

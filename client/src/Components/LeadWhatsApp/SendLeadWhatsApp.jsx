import React, { useEffect, useState } from "react";
import { getShareContacts, shareLeadOnWhatsApp, deleteShareContact } from "../../api/client";

const leadText = (l, note) => [note.trim(), "*Lead*", ...[
  ["Name", l.name], ["Phone", l.phone], ["List", l.origin], ["Status", l.status || "New"], ["Category", l.category],
  ["Requirement", l.requirement], ["Budget", l.budget], ["Address", l.address], ["Plot", l.plotInFarukhNagar], ["Notes", l.notes]
].filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${String(v).trim()}`)].filter(Boolean).join("\n");

/** Sends a lead's details from the home tablet's WhatsApp to a saved person (e.g. Papa, who then calls the lead). */
export default function SendLeadWhatsApp({ lead, onClose, onSent }) {
  const [contacts, setContacts] = useState([]);
  const [pick, setPick] = useState("new");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    getShareContacts().then((r) => { setContacts(r.contacts || []); if (r.contacts && r.contacts[0]) setPick(r.contacts[0].id); }).catch(() => {});
  }, []);
  const chosen = contacts.find((c) => c.id === pick);

  const send = async () => {
    setBusy(true); setError("");
    try {
      const to = chosen ? { phone: chosen.phone, name: chosen.name } : { phone, name };
      const r = await shareLeadOnWhatsApp(lead.id, { ...to, note });
      onSent && onSent(r); onClose();
    } catch (e) { setError(e?.response?.data?.error || e.message || "Could not send."); }
    finally { setBusy(false); }
  };
  const forget = async () => {
    if (!chosen || !window.confirm(`Remove ${chosen.name || chosen.phone} from the saved numbers?`)) return;
    await deleteShareContact(chosen.id).catch(() => {});
    const rest = contacts.filter((c) => c.id !== chosen.id);
    setContacts(rest); setPick(rest[0] ? rest[0].id : "new");
  };

  const box = { position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", display: "grid", placeItems: "center", zIndex: 1000, padding: 16 };
  const card = { background: "var(--surface, #fff)", color: "var(--text, #111)", borderRadius: 14, padding: 18, width: "min(460px, 100%)", boxShadow: "0 10px 40px rgba(0,0,0,.25)", display: "grid", gap: 10 };
  const field = { width: "100%", padding: "9px 10px", borderRadius: 9, border: "1px solid rgba(127,127,127,.4)", background: "transparent", color: "inherit", font: "inherit" };
  return (
    <div style={box} onClick={onClose} role="dialog" aria-modal="true" aria-label="Send lead on WhatsApp">
      <div style={card} onClick={(e) => e.stopPropagation()}>
        <strong>Send “{lead.name || lead.phone}” on WhatsApp</strong>
        <small style={{ opacity: 0.75 }}>The home tablet sends this lead's details from your WhatsApp to the person you choose.</small>
        <label style={{ display: "grid", gap: 4 }}>Send to
          <div style={{ display: "flex", gap: 6 }}>
            <select style={field} value={pick} onChange={(e) => setPick(e.target.value)}>
              {contacts.map((c) => <option key={c.id} value={c.id}>{c.name ? `${c.name} · ` : ""}{c.phone}</option>)}
              <option value="new">+ New number…</option>
            </select>
            {chosen ? <button type="button" className="btn btn--ghost btn--sm" onClick={forget} title="Remove this saved number">✕</button> : null}
          </div>
        </label>
        {!chosen ? (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <input style={field} placeholder="Name (e.g. Papa)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
            <input style={field} placeholder="10-digit mobile" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        ) : null}
        <input style={field} placeholder="Note on top (optional), e.g. Please call today" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        <pre style={{ ...field, whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto", fontSize: 13, opacity: 0.85 }}>{leadText(lead, note)}</pre>
        {error ? <span style={{ color: "#d33" }}>{error}</span> : null}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn--primary" onClick={send} disabled={busy || (!chosen && phone.replace(/\D/g, "").length < 10)}>{busy ? "Sending…" : "Send from tablet"}</button>
        </div>
      </div>
    </div>
  );
}

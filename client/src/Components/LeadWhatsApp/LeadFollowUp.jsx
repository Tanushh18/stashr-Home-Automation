import React, { useState } from "react";
import { setLeadFollowUp } from "../../api/client";

const pad = (n) => String(n).padStart(2, "0");
const localInput = (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`; };
const whenOf = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || ""); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : ""; };
const inDays = (n, h = 11) => { const x = new Date(); x.setDate(x.getDate() + n); x.setHours(h, 0, 0, 0); return localInput(x); };

/** Follow-up for one lead or many: at that time a reminder goes to ShineOne Estate's WhatsApp, and the month's list on the 1st. */
export default function LeadFollowUp({ leads, onClose, onDone }) {
  const one = leads.length === 1 ? leads[0] : null;
  const [at, setAt] = useState(one && one.followUpAt ? localInput(one.followUpAt) : inDays(1));
  const [notesByLead, setNotesByLead] = useState(() => Object.fromEntries(leads.map((lead) => [lead.id, lead.followUpNote || ""])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const save = async (clear = false) => {
    setBusy(true); setError("");
    try {
      const r = await setLeadFollowUp({ leadIds: leads.map((l) => l.id), at: clear ? "" : whenOf(at), notesByLead: clear ? {} : notesByLead });
      onDone && onDone(r, clear); onClose();
    } catch (e) { setError(e?.response?.data?.error || e.message || "Could not save."); }
    finally { setBusy(false); }
  };

  const box = { position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", display: "grid", placeItems: "center", zIndex: 1000, padding: 16 };
  const card = { background: "var(--surface, #fff)", color: "var(--text, #111)", borderRadius: 14, padding: 18, width: "min(440px, 100%)", maxHeight: "92vh", overflow: "auto", boxShadow: "0 10px 40px rgba(0,0,0,.25)", display: "grid", gap: 10 };
  const field = { width: "100%", padding: "9px 10px", borderRadius: 9, border: "1px solid rgba(127,127,127,.4)", background: "transparent", color: "inherit", font: "inherit", boxSizing: "border-box" };
  const chip = { padding: "5px 10px", borderRadius: 999, border: "1px solid rgba(127,127,127,.4)", background: "transparent", color: "inherit", cursor: "pointer", font: "inherit", fontSize: 13 };
  return (
    <div style={box} onClick={onClose} role="dialog" aria-modal="true" aria-label="Follow-up">
      <div style={card} onClick={(e) => e.stopPropagation()}>
        <strong>Follow up {one ? (one.name || one.phone) : `${leads.length} leads`}</strong>
        {!one && <small style={{ opacity: 0.75 }}>{leads.map((l) => l.name || l.phone).slice(0, 6).join(", ")}{leads.length > 6 ? ` +${leads.length - 6} more` : ""}</small>}
        <small style={{ opacity: 0.75 }}>At this time a reminder with the lead's details goes to <b>ShineOne Estate's WhatsApp</b>. The month's full list goes there on the 1st.</small>
        <label style={{ display: "grid", gap: 4 }}>Date and time
          <input style={field} type="datetime-local" value={at} min={localInput(Date.now())} onChange={(e) => setAt(e.target.value)} />
        </label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {[["Tomorrow 11 am", 1], ["In 3 days", 3], ["Next week", 7], ["In 15 days", 15], ["In a month", 30]].map(([t, d]) => <button key={t} type="button" style={chip} onClick={() => setAt(inDays(d))}>{t}</button>)}
        </div>
        <div style={{ display: "grid", gap: 9 }}>
          <strong>Person-specific descriptions</strong>
          <small style={{ opacity: 0.75 }}>Add a separate note for each person. It will be included in that person's WhatsApp follow-up reminder.</small>
          {leads.map((lead) => (
            <label key={lead.id} style={{ display: "grid", gap: 4 }}>
              <span style={{ fontWeight: 600 }}>{lead.name || lead.phone}{lead.sourceType ? ` · ${lead.sourceType}` : ""}</span>
              <textarea
                style={{ ...field, minHeight: 72, resize: "vertical" }}
                value={notesByLead[lead.id] || ""}
                maxLength={300}
                onChange={(e) => setNotesByLead((current) => ({ ...current, [lead.id]: e.target.value }))}
                placeholder={`What should we discuss with ${lead.name || "this person"}? (optional)`}
              />
            </label>
          ))}
        </div>
        {error && <small style={{ color: "#d33" }}>{error}</small>}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          {leads.some((l) => l.followUpAt) && <button className="btn btn--ghost btn--sm" type="button" disabled={busy} onClick={() => save(true)}>Remove follow-up</button>}
          <button className="btn btn--ghost btn--sm" type="button" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary btn--sm" type="button" disabled={busy || !at} onClick={() => save(false)}>{busy ? "Saving…" : "Save follow-up"}</button>
        </div>
      </div>
    </div>
  );
}

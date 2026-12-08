import React, { useEffect, useMemo, useState } from "react";
import * as api from "../../api/client";

const MAX_FILES = 10;
const MAX_PEOPLE = 10;
const MAX_DELIVERIES = 50;
const MAX_BYTES = 20 * 1024 * 1024;

function sizeLabel(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return "Size checked by tablet";
  return bytes < 1024 * 1024 ? Math.round(bytes / 1024) + " KB" : (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

/** Select saved Stashr people and send the selected Drive files from the paired tablet. */
export default function SendIdsDocuments({ files = [], onClose, onQueued }) {
  const [contacts, setContacts] = useState([]);
  const [selected, setSelected] = useState(() => new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    api.getShareContacts()
      .then((result) => { if (active) setContacts(Array.isArray(result.contacts) ? result.contacts : []); })
      .catch((e) => { if (active) setError(api.errorMessage(e, "Could not load your saved Stashr people.")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const filesReady = files.filter((file) => file && file.id && !file.isFolder);
  const oversized = filesReady.filter((file) => Number(file.size) > MAX_BYTES);
  const tooManyFiles = filesReady.length > MAX_FILES;
  const selectableContacts = contacts.slice(0, MAX_PEOPLE);
  const allSelected = selectableContacts.length > 0 && selectableContacts.every((contact) => selected.has(contact.id));
  const deliveries = filesReady.length * selected.size;
  const sizeWarning = oversized.length > 0;
  const canSend = !busy && !loading && selected.size > 0 && selected.size <= MAX_PEOPLE &&
    filesReady.length > 0 && !tooManyFiles && deliveries <= MAX_DELIVERIES && !sizeWarning;

  const toggleContact = (contactId) => setSelected((previous) => {
    const next = new Set(previous);
    if (next.has(contactId)) next.delete(contactId);
    else next.add(contactId);
    return next;
  });

  const selectAll = () => setSelected((previous) => allSelected
    ? new Set()
    : new Set(selectableContacts.map((contact) => contact.id)));

  const send = async () => {
    if (!canSend) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.sendShineCrmIds({
        ids: filesReady.map((file) => file.id),
        contactIds: [...selected]
      });
      onQueued?.(result.delivery);
      onClose?.();
    } catch (e) {
      setError(api.errorMessage(e, "Could not queue the selected documents."));
    } finally {
      setBusy(false);
    }
  };

  const chosenNames = useMemo(() => filesReady.map((file) => file.name || "Untitled file"), [filesReady]);

  return (
    <div className="shine-id-send__backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose?.(); }}>
      <section className="shine-id-send card" role="dialog" aria-modal="true" aria-labelledby="shine-id-send-title">
        <header className="shine-id-send__head">
          <div>
            <p className="shine-id-send__eyebrow">STASHR HUB / DOCUMENT DELIVERY</p>
            <h2 id="shine-id-send-title">Send selected documents</h2>
            <p>The paired tablet sends each file through normal WhatsApp to the saved people you choose.</p>
          </div>
          <button className="btn btn--ghost btn--sm" type="button" onClick={onClose} disabled={busy} aria-label="Close recipient picker">✕</button>
        </header>

        <div className="shine-id-send__files">
          <div className="shine-id-send__section-title"><strong>Selected files</strong><span>{filesReady.length}</span></div>
          <ul>
            {chosenNames.slice(0, 8).map((name, index) => <li key={filesReady[index]?.id || index}>{name} <small>{sizeLabel(filesReady[index]?.size)}</small></li>)}
            {filesReady.length > 8 ? <li>+{filesReady.length - 8} more files</li> : null}
          </ul>
        </div>

        <div className="shine-id-send__people">
          <div className="shine-id-send__section-title">
            <strong>Send to saved people</strong>
            <button type="button" className="shine-id-send__select-all" onClick={selectAll} disabled={loading || !contacts.length}>
              {allSelected ? "Clear" : "Select people"}
            </button>
          </div>
          {loading ? <p className="shine-id-send__muted">Loading saved Stashr people…</p> : null}
          {!loading && !contacts.length ? (
            <p className="shine-id-send__muted">No saved people found. Add a recipient from the Leads WhatsApp sharing flow first.</p>
          ) : null}
          <div className="shine-id-send__contact-list">
            {contacts.map((contact) => (
              <label className="shine-id-send__contact" key={contact.id}>
                <input type="checkbox" checked={selected.has(contact.id)} onChange={() => toggleContact(contact.id)} disabled={busy || (!selected.has(contact.id) && selected.size >= MAX_PEOPLE)} />
                <span><strong>{contact.name || "Saved contact"}</strong><small>{contact.phone}</small></span>
              </label>
            ))}
          </div>
          <p className="shine-id-send__muted">{selected.size} of {contacts.length} selected · Maximum {MAX_PEOPLE} people</p>
        </div>

        {tooManyFiles ? <p className="shine-id-send__error">Select no more than {MAX_FILES} files per send.</p> : null}
        {sizeWarning ? <p className="shine-id-send__error">A selected file is over 20 MB. Remove it from the selection before sending.</p> : null}
        {deliveries > MAX_DELIVERIES ? <p className="shine-id-send__error">This selection creates more than {MAX_DELIVERIES} deliveries. Choose fewer files or people.</p> : null}
        {error ? <p className="shine-id-send__error" role="alert">{error}</p> : null}

        <footer className="shine-id-send__footer">
          <span>{deliveries ? deliveries + " individual document sends" : "Choose at least one saved person"}</span>
          <div>
            <button className="btn btn--ghost" type="button" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn btn--primary" type="button" onClick={() => void send()} disabled={!canSend}>
              {busy ? "Queuing…" : "Send from tablet"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

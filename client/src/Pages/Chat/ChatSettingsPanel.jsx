import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { chatApi } from "../../api/client";

/*
 * Stashr Chat settings: the Stashr AI key (sk-stashr_…), the model and custom instructions. Shown in the chat (gear) and in
 * Stashr Settings. The key is write-only: after saving, only "•••• WXYZ" comes back from the server.
 */
const errText = (e) => e?.response?.data?.error || e?.message || "Something went wrong.";

export default function ChatSettingsPanel({ onSaved, compact = false }) {
  const [s, setS] = useState(null);
  const [form, setForm] = useState({});
  const [key, setKey] = useState("");
  const [models, setModels] = useState([]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState(null);

  const load = (data) => { setS(data); setForm({ defaultModel: data.defaultModel, systemPrompt: data.systemPrompt }); };
  const loadModels = () => chatApi.models().then((m) => setModels(m.models || [])).catch(() => {});
  useEffect(() => {
    chatApi.settings().then((d) => { load(d); if (d.hasKey) loadModels(); })
      .catch((e) => setMsg({ bad: true, text: e?.response?.status === 401 ? "Sign in to Stashr first." : errText(e) }));
  }, []);

  if (!s) return <div className="sc-set">{msg ? <p className="sc-set__msg sc-set__msg--bad">{msg.text}</p> : <p className="sc-set__muted">Loading…</p>}</div>;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const keyLooksWrong = key.trim() && !/^sk-stashr_/.test(key.trim());

  const save = async (ev) => {
    ev?.preventDefault();
    setBusy("save"); setMsg(null);
    try {
      const body = { ...form };
      if (key.trim()) body.apiKey = key.trim();
      const d = await chatApi.save(body);
      load(d); setKey("");
      setMsg({ text: "Saved." });
      if (d.hasKey) loadModels();
      onSaved?.(d);
    } catch (e) { setMsg({ bad: true, text: errText(e) }); }
    setBusy("");
  };
  const test = async () => {
    setBusy("test"); setMsg(null);
    try { const r = await chatApi.test(); setMsg({ text: `The key works: ${r.models} model${r.models === 1 ? "" : "s"} available.` }); loadModels(); }
    catch (e) { setMsg({ bad: true, text: errText(e) }); }
    setBusy("");
  };
  const removeKey = async () => {
    if (!window.confirm("Remove the saved Stashr AI key?")) return;
    setBusy("remove");
    try { const d = await chatApi.removeKey(); load(d); setModels([]); setMsg({ text: "Key removed." }); onSaved?.(d); }
    catch (e) { setMsg({ bad: true, text: errText(e) }); }
    setBusy("");
  };

  return (
    <form className={"sc-set" + (compact ? " sc-set--compact" : "")} onSubmit={save}>
      <label className="sc-set__field">
        <span>Stashr AI key {s.hasKey && <em className="sc-set__hint">saved •••• {s.keyHint}</em>}</span>
        <input type="password" autoComplete="off" spellCheck={false} placeholder={s.hasKey ? "Paste a new sk-stashr_… key to replace it" : "sk-stashr_…"} value={key} onChange={(e) => setKey(e.target.value)} aria-invalid={keyLooksWrong || undefined} />
        <small className={"sc-set__muted" + (keyLooksWrong ? " sc-set__msg--bad" : "")}>
          {keyLooksWrong ? "A Stashr AI key starts with sk-stashr_." : <>Make one on the <Link to="/ai">AI API</Link> page. It is stored encrypted on the Stashr server and never shown again.</>}
        </small>
      </label>
      <label className="sc-set__field">
        <span>Model</span>
        <input list="sc-models" value={form.defaultModel || ""} onChange={set("defaultModel")} placeholder="auto" />
        <datalist id="sc-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        <small className="sc-set__muted">“auto” lets the gateway pick the best model for each question.</small>
      </label>
      {!compact && (
        <label className="sc-set__field">
          <span>Custom instructions</span>
          <textarea rows={3} maxLength={4000} value={form.systemPrompt || ""} onChange={set("systemPrompt")} placeholder="E.g. Reply in Hinglish. Keep answers short." />
        </label>
      )}
      {msg && <p className={"sc-set__msg" + (msg.bad ? " sc-set__msg--bad" : "")} role="status">{msg.text}</p>}
      <div className="sc-set__actions">
        <button type="submit" className="sc-btn sc-btn--primary" disabled={!!busy || keyLooksWrong}>{busy === "save" ? "Saving…" : "Save"}</button>
        {s.hasKey && <button type="button" className="sc-btn" onClick={test} disabled={!!busy}>{busy === "test" ? "Testing…" : "Test key"}</button>}
        {s.hasKey && <button type="button" className="sc-btn sc-btn--danger" onClick={removeKey} disabled={!!busy}>Remove key</button>}
      </div>
    </form>
  );
}

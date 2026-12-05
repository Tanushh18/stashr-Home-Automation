import React, { useEffect, useState } from "react";
import { chatApi } from "../../api/client";

/*
 * Stashr Chat settings: provider, API key, models, voice, instructions. Shown in the chat (gear) and in Stashr Settings.
 * The key is write-only: after saving, only "•••• WXYZ" comes back from the server.
 */
const errText = (e) => e?.response?.data?.error || e?.message || "Something went wrong.";

export default function ChatSettingsPanel({ onSaved, compact = false }) {
  const [s, setS] = useState(null);
  const [form, setForm] = useState({});
  const [key, setKey] = useState("");
  const [models, setModels] = useState([]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState(null);

  const load = (data) => {
    setS(data);
    setForm({ provider: data.provider, baseUrl: data.baseUrl, defaultModel: data.defaultModel, visionModel: data.visionModel, voice: data.voice, systemPrompt: data.systemPrompt });
  };
  useEffect(() => {
    chatApi.settings().then((d) => { load(d); if (d.hasKey) chatApi.models().then((m) => setModels(m.models || [])).catch(() => {}); })
      .catch((e) => setMsg({ bad: true, text: e?.response?.status === 401 ? "Sign in to Stashr first." : errText(e) }));
  }, []);

  if (!s) return <div className="sc-set">{msg ? <p className="sc-set__msg sc-set__msg--bad">{msg.text}</p> : <p className="sc-set__muted">Loading…</p>}</div>;
  const prov = s.providers.find((p) => p.id === form.provider) || s.providers[0];
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const changeProvider = (e) => {
    const p = s.providers.find((x) => x.id === e.target.value);
    setForm((f) => ({ ...f, provider: p.id, defaultModel: p.model, visionModel: p.vision }));
    setModels([]);
  };

  const save = async (ev) => {
    ev?.preventDefault();
    setBusy("save"); setMsg(null);
    try {
      const body = { ...form };
      if (!prov.needsBaseUrl) delete body.baseUrl;
      if (key.trim()) body.apiKey = key.trim();
      const d = await chatApi.save(body);
      load(d); setKey("");
      setMsg({ text: "Saved." });
      if (d.hasKey) chatApi.models().then((m) => setModels(m.models || [])).catch(() => {});
      onSaved?.(d);
    } catch (e) { setMsg({ bad: true, text: errText(e) }); }
    setBusy("");
  };
  const test = async () => {
    setBusy("test"); setMsg(null);
    try { const r = await chatApi.test(); setMsg({ text: `The key works: ${r.models} chat models available.` }); chatApi.models().then((m) => setModels(m.models || [])).catch(() => {}); }
    catch (e) { setMsg({ bad: true, text: errText(e) }); }
    setBusy("");
  };
  const removeKey = async () => {
    if (!window.confirm("Remove the saved API key?")) return;
    setBusy("remove");
    try { const d = await chatApi.removeKey(); load(d); setModels([]); setMsg({ text: "Key removed." }); onSaved?.(d); }
    catch (e) { setMsg({ bad: true, text: errText(e) }); }
    setBusy("");
  };

  return (
    <form className={"sc-set" + (compact ? " sc-set--compact" : "")} onSubmit={save}>
      <label className="sc-set__field">
        <span>Provider</span>
        <select value={form.provider} onChange={changeProvider}>
          {s.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      {prov.needsBaseUrl && (
        <label className="sc-set__field">
          <span>API address</span>
          <input type="url" placeholder="https://api.example.com/v1" value={form.baseUrl || ""} onChange={set("baseUrl")} required />
        </label>
      )}
      <label className="sc-set__field">
        <span>API key {s.hasKey && <em className="sc-set__hint">saved •••• {s.keyHint}</em>}</span>
        <input type="password" autoComplete="off" spellCheck={false} placeholder={s.hasKey ? "Paste a new key to replace it" : "Paste your API key"} value={key} onChange={(e) => setKey(e.target.value)} />
        <small className="sc-set__muted">Stored encrypted on the Stashr server; it is never shown again or sent to your browser.</small>
      </label>
      <div className="sc-set__row">
        <label className="sc-set__field">
          <span>Default model</span>
          <input list="sc-models" value={form.defaultModel || ""} onChange={set("defaultModel")} placeholder={prov.model || "model id"} />
        </label>
        <label className="sc-set__field">
          <span>Model for photos</span>
          <input list="sc-models" value={form.visionModel || ""} onChange={set("visionModel")} placeholder={prov.vision || "same as default"} />
        </label>
      </div>
      <datalist id="sc-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
      <label className="sc-set__field">
        <span>Voice</span>
        <select value={form.voice} onChange={set("voice")}>
          <option value="browser">This device's voice (free)</option>
          <option value="provider" disabled={!prov.tts}>{prov.label} voice{prov.tts ? "" : " (not available)"}</option>
        </select>
        <small className="sc-set__muted">{prov.stt ? `Speech to text: ${prov.label} Whisper.` : "Speech to text: the browser's own (best in Chrome or Edge)."}</small>
      </label>
      {!compact && (
        <label className="sc-set__field">
          <span>Custom instructions</span>
          <textarea rows={3} maxLength={4000} value={form.systemPrompt || ""} onChange={set("systemPrompt")} placeholder="E.g. Reply in Hinglish. Keep answers short." />
        </label>
      )}
      {msg && <p className={"sc-set__msg" + (msg.bad ? " sc-set__msg--bad" : "")} role="status">{msg.text}</p>}
      <div className="sc-set__actions">
        <button type="submit" className="sc-btn sc-btn--primary" disabled={!!busy}>{busy === "save" ? "Saving…" : "Save"}</button>
        {s.hasKey && <button type="button" className="sc-btn" onClick={test} disabled={!!busy}>{busy === "test" ? "Testing…" : "Test key"}</button>}
        {s.hasKey && <button type="button" className="sc-btn sc-btn--danger" onClick={removeKey} disabled={!!busy}>Remove key</button>}
      </div>
    </form>
  );
}

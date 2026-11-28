import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import { askJarvis, getJarvis, saveJarvisPhones } from "../../api/client";
import { Section } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import { ago } from "../../lib/smartHome";
import { sayReply } from "../Jarvis/jarvisSpeech";
import { Link } from "react-router-dom";

/** Speech to text in the browser (Chrome, Edge, Android): Hindi or English. */
const Recognition = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;
const read = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const keep = (key, value) => { try { localStorage.setItem(key, value); } catch { /* remembered only for now */ } };

/**
 * Jarvis on the website: the same assistant as the tablet's "Ask Stashr" (server/utils/jarvis.js). Simple commands are done by the
 * fast rules; anything else goes to the model on the Stashr server. Phones Jarvis may read and control are ticked here.
 */
export default function JarvisCard({ onDone }) {
  const [text, setText] = useState("");
  const [chat, setChat] = useState([]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [lang, setLang] = useState(() => read("sh-voice-lang", "hi-IN"));
  const [voice, setVoice] = useState(() => read("jarvis-voice", "on") === "on");
  const [info, setInfo] = useState(null);
  const [showPhones, setShowPhones] = useState(false);
  const logRef = useRef(null);

  const loadInfo = useCallback(() => getJarvis().then(setInfo).catch(() => setInfo(null)), []);
  useEffect(() => { loadInfo(); }, [loadInfo]);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [chat]);

  const say = (line) => { if (voice && line) sayReply(line, { lang }); };

  const ask = async (sentence) => {
    const t = (sentence ?? text).trim();
    if (!t || busy) return;
    setBusy(true);
    setText("");
    setChat((c) => [...c.slice(-30), { who: "me", text: t }]);
    try {
      const r = await askJarvis(t);
      setChat((c) => [...c, { who: "jarvis", text: r.reply || "Done.", by: r.by, confirm: r.confirm, sent: (r.sent || []).length }]);
      say(r.reply);
      onDone?.();
    } catch (e) {
      setChat((c) => [...c, { who: "jarvis", text: errorMessage(e, "Jarvis could not do that."), bad: true }]);
    } finally { setBusy(false); }
  };

  const listen = () => {
    if (!Recognition || listening) return;
    const rec = new Recognition();
    rec.lang = lang;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let finalText = "";
    rec.onresult = (e) => {
      const said = Array.from(e.results).map((r) => r[0].transcript).join(" ");
      setText(said);
      if (e.results[e.results.length - 1].isFinal) finalText = said;
    };
    rec.onerror = (e) => { setListening(false); if (e.error === "not-allowed") toast.error("Allow the microphone for this site to talk to Jarvis."); };
    rec.onend = () => { setListening(false); if (finalText.trim()) ask(finalText); };
    setListening(true);
    rec.start();
  };

  const toggle = async (id) => {
    const ids = info.phones.filter((p) => (p.id === id ? !p.picked : p.picked)).map((p) => p.id);
    try { await saveJarvisPhones(ids); await loadInfo(); }
    catch (e) { toast.error(errorMessage(e, "Could not save.")); }
  };

  const picked = (info?.phones || []).filter((p) => p.picked);
  const last = chat[chat.length - 1];
  const model = info?.model;

  return (
    <Section
      title="Jarvis"
      subtitle="Bolo ya type karo: “papa kahan hai”, “mukta ka phone bajao”, “TV ki awaaz kam karo”, “arijit ke gaane chalao”, “kaun ghar par hai”, “papa ko bolo khana ready hai”"
      actions={<>
        {canSpeak ? <button type="button" className="rd-btn rd-btn--quiet" aria-pressed={voice} onClick={() => { keep("jarvis-voice", voice ? "off" : "on"); setVoice(!voice); }}>{voice ? "🔊 Voice on" : "🔇 Voice off"}</button> : null}
        <Link className="rd-btn rd-btn--quiet" to="/jarvis">Open Jarvis →</Link>
        <button type="button" className="rd-btn rd-btn--quiet" aria-expanded={showPhones} onClick={() => setShowPhones(!showPhones)}>📱 Phones ({picked.length})</button>
      </>}
    >
      {model && !model.ready ? <p className="sh-bad" role="status">Jarvis's model is not ready ({model.why}). Simple commands still work.</p> : null}
      {showPhones && info ? (
        <div className="sh-jarvis-phones">
          <p className="sh-dim">Jarvis reads the location, battery and Wi-Fi of the phones you tick, and can refresh their location, ring them, show a message or lock them. Messages and locks always ask you first.</p>
          {info.phones.length ? info.phones.map((p) => (
            <label key={p.id} className="sh-row">
              <input type="checkbox" checked={p.picked} onChange={() => toggle(p.id)} />
              <span><b>{p.person || p.name}</b> <span className="sh-dim">· {p.name} · {p.app}{p.syncPaused ? " · syncing off" : p.lastSeen ? ` · seen ${ago(p.lastSeen)}` : ""}{p.push ? "" : " · no push yet"}</span></span>
            </label>
          )) : <p className="sh-dim">No family phones are linked yet. Install Stashr Location on a phone and link it from the Phones tab.</p>}
        </div>
      ) : null}
      {chat.length ? (
        <ol className="sh-jarvis-log" ref={logRef} aria-live="polite">
          {chat.map((m, i) => (
            <li key={i} className={"is-" + m.who + (m.bad ? " is-bad" : "")}>
              <span>{m.text}</span>
              {m.who === "jarvis" && m.by === "jarvis" ? <small className="sh-dim"> · model</small> : null}
            </li>
          ))}
          {busy ? <li className="is-jarvis sh-dim">Jarvis is thinking… (the model on the Stashr server takes 5–25 s)</li> : null}
        </ol>
      ) : null}
      {last && last.confirm && !busy ? (
        <div className="sh-row">
          <button type="button" className="rd-btn rd-btn--primary" onClick={() => ask("yes")}>Yes, do it</button>
          <button type="button" className="rd-btn" onClick={() => ask("no")}>No</button>
        </div>
      ) : null}
      <form className="sh-row sh-ask" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={listening ? "Listening…" : "Ask Jarvis…"} maxLength={300} aria-label="Ask Jarvis" />
        {Recognition ? <>
          <button type="button" className={"rd-btn sh-mic" + (listening ? " is-live" : "")} onClick={listen} aria-label={listening ? "Listening" : "Speak to Jarvis"} aria-pressed={listening}>{listening ? "● Listening" : "🎤 Speak"}</button>
          <select value={lang} onChange={(e) => { setLang(e.target.value); keep("sh-voice-lang", e.target.value); }} aria-label="Voice language"><option value="hi-IN">हिंदी / Hinglish</option><option value="en-IN">English</option></select>
        </> : null}
        <button className="rd-btn rd-btn--primary" type="submit" disabled={busy}>Send</button>
      </form>
      {!Recognition ? <p className="sh-dim">This browser cannot listen. Chrome or Edge can, on a phone or a computer.</p> : null}
    </Section>
  );
}

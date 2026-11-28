import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import {
  askJarvis, getJarvis, saveJarvisPhones, getJarvisVoice, saveJarvisClip, getJarvisClip, deleteJarvisClip, downloadJarvisDataset,
  uploadJarvisVoice, uploadJarvisVoiceConfig, deleteJarvisVoiceModel, deleteJarvisVoiceAll
} from "../../api/client";
import { Section, Skeleton, useConfirm } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import { ago } from "../../lib/smartHome";
import { toVoiceWav } from "../../lib/voiceWav";
import { Recognition, canSpeak, sayReply, hush, listenOnce } from "./jarvisSpeech";
import "../Render/RenderDashboard.css";
import "../SmartHome/SmartHome.css";
import "./Jarvis.css";

const TABS = [["talk", "Talk"], ["voice", "Your voice"], ["phones", "Phones"], ["abilities", "What Jarvis can do"]];
const read = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k, v) => { try { localStorage.setItem(k, v); } catch { /* only for now */ } };

const SUGGEST = [
  ["Family", ["Papa kahan hai?", "Sab log kahan hain?", "Mukta ka phone bajao", "Papa ki location refresh karo"]],
  ["Home", ["TV ki awaaz kam karo", "Arijit ke gaane chalao", "Kaun ghar par hai?", "Aaj mausam kaisa hai?"]],
  ["Money", ["Is mahine kitna kharch hua?", "Koi bill due hai?", "Mere reminders batao"]],
  ["Work", ["LinkedIn ka status?", "Aaj WhatsApp par kitne message gaye?", "Servers theek chal rahe hain?"]]
];

/* ───────── Talk ───────── */

function Talk({ info }) {
  const [text, setText] = useState("");
  const [chat, setChat] = useState(() => { try { return JSON.parse(sessionStorage.getItem("jarvis-chat") || "[]"); } catch { return []; } });
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [lang, setLang] = useState(() => read("sh-voice-lang", "hi-IN"));
  const [voiceOn, setVoiceOn] = useState(() => read("jarvis-voice", "on") === "on");
  const [handsFree, setHandsFree] = useState(false);
  const logRef = useRef(null);
  const handsRef = useRef(false);
  handsRef.current = handsFree;

  useEffect(() => { try { sessionStorage.setItem("jarvis-chat", JSON.stringify(chat.slice(-40))); } catch { /* fine */ } if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [chat]);
  useEffect(() => () => hush(), []);

  const listenRef = useRef(null);
  const listen = async () => {
    if (!Recognition || listening) return;
    hush();
    setListening(true);
    const said = await listenOnce(lang, setText, (err) => { if (err === "not-allowed") toast.error("Allow the microphone for this site to talk to Jarvis."); });
    setListening(false);
    if (said) askRef.current(said);
  };
  listenRef.current = listen;
  const askRef = useRef(null);

  const queueRef = useRef([]);
  const busyRef = useRef(false);
  const ask = async (sentence) => {
    const t = (sentence ?? text).trim();
    if (!t) return;
    setText("");
    // Typed while Jarvis is still answering: it waits its turn (never merged with or lost behind the previous one).
    if (busyRef.current) { queueRef.current.push(t); setChat((c) => [...c.slice(-40), { who: "me", text: t, at: Date.now(), queued: true }]); return; }
    busyRef.current = true;
    setBusy(true);
    // A queued question is already in the chat (marked "waiting…"): it is un-marked instead of added twice.
    setChat((c) => (c.some((m) => m.queued && m.text === t) ? c.map((m) => (m.queued && m.text === t ? { ...m, queued: false } : m)) : [...c.slice(-40), { who: "me", text: t, at: Date.now() }]));
    let reply = "";
    try {
      const r = await askJarvis(t);
      reply = r.reply || "Done.";
      setChat((c) => [...c, { who: "jarvis", text: reply, by: r.by, routed: r.routed, confirm: r.confirm, sent: (r.sent || []).length, at: Date.now() }]);
    } catch (e) {
      const st = e && e.response ? e.response.status : 0;
      // No answer or a gateway error: the Stashr server is restarting (a deploy takes about a minute).
      reply = !st || (st >= 502 && st <= 504) ? "Stashr's server is restarting. Ask me again in a minute." : errorMessage(e, "Jarvis could not do that.");
      setChat((c) => [...c, { who: "jarvis", text: reply, bad: true, at: Date.now() }]);
    } finally {
      busyRef.current = false;
      setBusy(false);
      const next = queueRef.current.shift();
      if (next) setTimeout(() => askRef.current(next), 0);
    }
    if (voiceOn) {
      const how = await sayReply(reply, { lang });
      if (handsRef.current && Recognition) {
        // Hands-free: listen again once Jarvis has finished speaking (a rough wait for the browser voice).
        setTimeout(() => { if (handsRef.current) listenRef.current(); }, how === "own" ? 600 + reply.length * 55 : 400 + reply.length * 60);
      }
    } else if (handsRef.current) setTimeout(() => listenRef.current(), 300);
  };
  askRef.current = ask;

  const last = chat[chat.length - 1];
  return (
    <div className="jv-talk">
      <Section title="Talk to Jarvis" subtitle="Hindi, English or Hinglish. Jarvis knows your home, family phones, money, bills, reminders, LinkedIn, WhatsApp and servers."
        actions={<>
          {canSpeak ? <button type="button" className="rd-btn rd-btn--quiet" aria-pressed={voiceOn} onClick={() => { keep("jarvis-voice", voiceOn ? "off" : "on"); setVoiceOn(!voiceOn); hush(); }}>{voiceOn ? "🔊 Speaks" : "🔇 Silent"}</button> : null}
          {Recognition ? <button type="button" className={"rd-btn rd-btn--quiet" + (handsFree ? " is-on" : "")} aria-pressed={handsFree} onClick={() => { setHandsFree(!handsFree); if (!handsFree) listen(); }}>{handsFree ? "🎙 Hands-free on" : "🎙 Hands-free"}</button> : null}
          {chat.length ? <button type="button" className="rd-btn rd-btn--quiet" onClick={() => { setChat([]); hush(); }}>Clear</button> : null}
        </>}>
        {info?.model && !info.model.ready ? <p className="sh-bad" role="status">Jarvis's model is not ready ({info.model.why}). Simple commands still work.</p> : null}
        <ol className="jv-log" ref={logRef} aria-live="polite">
          {!chat.length ? <li className="jv-empty">
            <div className="jv-orb" aria-hidden="true" />
            <p>Namaste! Tap the mic or pick a question below.</p>
          </li> : null}
          {chat.map((m, i) => (
            <li key={i} className={"jv-msg is-" + m.who + (m.bad ? " is-bad" : "")}>
              <span>{m.text}</span>
              {m.who === "jarvis" ? <small>{m.by === "jarvis" ? (m.routed ? "Jarvis" : "Jarvis model") : "quick command"}{m.sent ? ` · ${m.sent} sent` : ""}</small> : null}
              {m.queued ? <small>waiting…</small> : null}
            </li>
          ))}
          {busy ? <li className="jv-msg is-jarvis is-thinking"><span className="jv-dots" aria-label="Jarvis is thinking"><i /><i /><i /></span></li> : null}
        </ol>
        {last && last.confirm && !busy ? (
          <div className="sh-row jv-confirm">
            <button type="button" className="rd-btn rd-btn--primary" onClick={() => ask("yes")}>Yes, do it</button>
            <button type="button" className="rd-btn" onClick={() => ask("no")}>No</button>
          </div>
        ) : null}
        <form className="jv-input" onSubmit={(e) => { e.preventDefault(); ask(); }}>
          {Recognition ? <button type="button" className={"jv-mic" + (listening ? " is-live" : "")} onClick={listen} aria-label={listening ? "Listening" : "Speak to Jarvis"} aria-pressed={listening}>{listening ? "●" : "🎤"}</button> : null}
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder={listening ? "Listening…" : "Ask Jarvis anything…"} maxLength={300} aria-label="Ask Jarvis" />
          {Recognition ? <select value={lang} onChange={(e) => { setLang(e.target.value); keep("sh-voice-lang", e.target.value); }} aria-label="Voice language"><option value="hi-IN">हिंदी</option><option value="en-IN">English</option></select> : null}
          <button className="rd-btn rd-btn--primary" type="submit" disabled={!text.trim()}>Send</button>
        </form>
        {!Recognition ? <p className="sh-dim">This browser cannot listen. Chrome or Edge can.</p> : null}
      </Section>
      <Section title="Try" subtitle="Tap one to ask it">
        <div className="jv-suggest">
          {SUGGEST.map(([group, list]) => (
            <div key={group}><b>{group}</b><div>{list.map((s) => <button key={s} type="button" className="sh-tab" onClick={() => ask(s)}>{s}</button>)}</div></div>
          ))}
        </div>
      </Section>
    </div>
  );
}

/* ───────── Your voice ───────── */

function VoiceStudio() {
  const [data, setData] = useState(null);
  const [cur, setCur] = useState(0);
  const [rec, setRec] = useState(null);           // the MediaRecorder while recording
  const [saving, setSaving] = useState(false);
  const [upload, setUpload] = useState(null);     // percent while uploading the model
  const [onnx, setOnnx] = useState(null), [cfg, setCfg] = useState(null);
  const confirm = useConfirm();
  const streamRef = useRef(null);

  const load = useCallback(() => getJarvisVoice().then((d) => { setData(d); return d; }).catch((e) => { toast.error(errorMessage(e, "Could not load your voice.")); return null; }), []);
  useEffect(() => { load().then((d) => { if (d && d.next !== null) setCur(d.next); }); return () => streamRef.current?.getTracks().forEach((t) => t.stop()); }, [load]);

  if (!data) return <Skeleton lines={6} />;
  const done = new Set(data.recorded);
  const pct = Math.min(100, Math.round((data.minutes / data.goalMinutes) * 100));
  const line = data.lines[cur];

  const start = async () => {
    try {
      hush();
      const stream = streamRef.current || await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      streamRef.current = stream;
      const mr = new MediaRecorder(stream);
      const chunks = [];
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      mr.onstop = async () => {
        setRec(null); setSaving(true);
        try {
          const { wav, seconds, peak } = await toVoiceWav(new Blob(chunks, { type: mr.mimeType }));
          if (seconds < 0.8) { toast.error("Nothing was heard. Read the line a little louder."); return; }
          if (peak > 0.99) toast.warn("That was a bit too loud (clipped). Move back a little if it sounds harsh.");
          if (peak < 0.08) toast.warn("That was quiet. Come closer to the mic for the next lines.");
          await saveJarvisClip(line.id, wav);
          const d = await load();
          if (d) { const next = d.lines.findIndex((l, i) => i > cur && !d.recorded.includes(i)); setCur(next >= 0 ? next : d.next ?? cur); }
        } catch (e) { toast.error(errorMessage(e, "Could not save that line.")); }
        finally { setSaving(false); }
      };
      mr.start();
      setRec(mr);
    } catch { toast.error("Allow the microphone for this site to record your voice."); }
  };

  const play = async (id) => {
    try { const b = await getJarvisClip(id); const u = URL.createObjectURL(b); const a = new Audio(u); a.onended = () => URL.revokeObjectURL(u); a.play(); }
    catch (e) { toast.error(errorMessage(e, "Could not play it.")); }
  };

  const dataset = async () => {
    try {
      const blob = await downloadJarvisDataset();
      const u = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = u; a.download = "jarvis-voice.tar"; a.click(); setTimeout(() => URL.revokeObjectURL(u), 5000);
    } catch (e) { toast.error(errorMessage(e, "Could not download the recordings.")); }
  };

  const sendModel = async () => {
    if (!onnx || !cfg) return toast.error("Pick both files: voice.onnx and voice.onnx.json.");
    try {
      await uploadJarvisVoiceConfig(cfg);
      setUpload(0);
      await uploadJarvisVoice(onnx, (e) => setUpload(e.total ? Math.round((e.loaded / e.total) * 100) : null));
      toast.success("Your voice is ready. Jarvis now answers in it.");
      setOnnx(null); setCfg(null); load();
      sayReply("Hello! This is Jarvis, speaking in your voice now.");
    } catch (e) { toast.error(errorMessage(e, "Could not upload the voice.")); }
    finally { setUpload(null); }
  };

  return (
    <>
      <Section title="Your voice" subtitle="Jarvis can answer in your own voice. Read the lines below (about 20 minutes in all), train once on Google Colab, upload the result. Everything stays on your Stashr server.">
        <ol className="jv-steps">
          <li className={data.minutes >= 10 ? "is-done" : "is-now"}><b>1. Record</b><span>{data.recorded.length} of {data.lines.length} lines · {data.minutes} of {data.goalMinutes} min</span></li>
          <li className={data.voice.ready ? "is-done" : data.minutes >= 10 ? "is-now" : ""}><b>2. Train on Colab</b><span>~2 h on a free GPU</span></li>
          <li className={data.voice.ready ? "is-done" : ""}><b>3. Upload</b><span>{data.voice.ready ? `ready · ${ago(data.voice.at)}` : "not yet"}</span></li>
        </ol>
        <div className="jv-meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Recorded"><span style={{ width: pct + "%" }} /></div>
        {!data.piper ? <p className="sh-bad">Piper (the speech program) is not installed on the server yet, so the trained voice cannot speak. Recording still works.</p> : null}
      </Section>

      <Section title={`Line ${cur + 1} of ${data.lines.length}`} subtitle="Read it naturally, like you are talking to someone. A quiet room is best; keep the same distance from the mic every time."
        actions={<>
          <button type="button" className="rd-btn rd-btn--quiet" disabled={cur === 0 || Boolean(rec)} onClick={() => setCur(cur - 1)}>← Back</button>
          <button type="button" className="rd-btn rd-btn--quiet" disabled={cur >= data.lines.length - 1 || Boolean(rec)} onClick={() => setCur(cur + 1)}>Skip →</button>
        </>}>
        <p className="jv-line">{line.text}</p>
        <div className="sh-row jv-rec">
          {rec ? <button type="button" className="rd-btn rd-btn--danger jv-recbtn is-live" onClick={() => rec.stop()}>■ Stop</button>
            : <button type="button" className="rd-btn rd-btn--primary jv-recbtn" disabled={saving} onClick={start}>{saving ? "Saving…" : done.has(cur) ? "● Record again" : "● Record"}</button>}
          {done.has(cur) && !rec ? <button type="button" className="rd-btn" onClick={() => play(cur)}>▶ Play</button> : null}
          {done.has(cur) && !rec ? <button type="button" className="rd-btn rd-btn--quiet" onClick={async () => { await deleteJarvisClip(cur).catch(() => {}); load(); }}>Delete</button> : null}
          {done.has(cur) ? <span className="sh-dim">✓ recorded</span> : null}
        </div>
        <details className="jv-all">
          <summary>All lines</summary>
          <div className="jv-grid">{data.lines.map((l) => <button key={l.id} type="button" title={l.text} className={"jv-cell" + (done.has(l.id) ? " is-done" : "") + (l.id === cur ? " is-cur" : "")} onClick={() => !rec && setCur(l.id)}>{l.id + 1}</button>)}</div>
        </details>
      </Section>

      <Section title="Train and upload" subtitle="Once, after recording.">
        <ol className="jv-howto">
          <li><button type="button" className="rd-btn" disabled={!data.recorded.length} onClick={dataset}>⬇ Download your recordings</button> <span className="sh-dim">(jarvis-voice.tar)</span></li>
          <li>Open <a href="/jarvis-voice/train_piper_voice.ipynb" download>the training notebook</a> in <a href="https://colab.research.google.com/" target="_blank" rel="noreferrer">Google Colab</a> (File → Upload notebook), choose a T4 GPU, and run its cells. It asks for the .tar and gives back voice.onnx and voice.onnx.json.</li>
          <li>
            Upload both files here:
            <div className="sh-row jv-files">
              <label className="rd-btn">voice.onnx<input type="file" accept=".onnx" hidden onChange={(e) => setOnnx(e.target.files[0] || null)} /></label>
              <span className="sh-dim">{onnx ? `${onnx.name} (${Math.round(onnx.size / 1048576)} MB)` : "not picked"}</span>
              <label className="rd-btn">voice.onnx.json<input type="file" accept=".json" hidden onChange={(e) => setCfg(e.target.files[0] || null)} /></label>
              <span className="sh-dim">{cfg ? cfg.name : "not picked"}</span>
              <button type="button" className="rd-btn rd-btn--primary" disabled={!onnx || !cfg || upload !== null} onClick={sendModel}>{upload !== null ? `Uploading ${upload ?? ""}%` : "Upload"}</button>
            </div>
          </li>
        </ol>
        <div className="sh-row">
          {data.voice.ready ? <button type="button" className="rd-btn" onClick={() => sayReply("Namaste! Main Jarvis hoon. Papa abhi ghar se chaar kilometre door hain.")}>▶ Hear your Jarvis voice</button> : null}
          {data.voice.ready ? <button type="button" className="rd-btn rd-btn--quiet" onClick={async () => { if (await confirm.ask({ message: "Remove the trained voice? Jarvis goes back to the normal voice. Your recordings are kept.", confirmLabel: "Remove", danger: true })) { await deleteJarvisVoiceModel(); load(); } }}>Remove trained voice</button> : null}
          <button type="button" className="rd-btn rd-btn--quiet" disabled={!data.recorded.length && !data.voice.ready} onClick={async () => { if (await confirm.ask({ message: "Delete all your voice recordings and the trained voice from the Stashr server? This cannot be undone.", confirmLabel: "Delete everything", danger: true })) { await deleteJarvisVoiceAll(); setCur(0); load(); } }}>Delete all recordings</button>
        </div>
        {confirm.dialog}
      </Section>
    </>
  );
}

/* ───────── Phones ───────── */

function Phones({ info, reload }) {
  if (!info) return <Skeleton lines={4} />;
  const toggle = async (id) => {
    const ids = info.phones.filter((p) => (p.id === id ? !p.picked : p.picked)).map((p) => p.id);
    try { await saveJarvisPhones(ids); await reload(); } catch (e) { toast.error(errorMessage(e, "Could not save.")); }
  };
  return (
    <Section title="Phones Jarvis may use" subtitle="Jarvis reads the location, battery and Wi-Fi of the phones you tick, and can refresh their location, ring them, show a message or lock them. Messages and locks always ask you first. Unticked phones are never touched.">
      {info.phones.length ? <ul className="jv-phones">{info.phones.map((p) => (
        <li key={p.id}>
          <label>
            <input type="checkbox" checked={p.picked} onChange={() => toggle(p.id)} />
            <span><b>{p.person || p.name}</b><small>{p.name} · {p.app}{p.syncPaused ? " · syncing off" : p.lastSeen ? ` · seen ${ago(p.lastSeen)}` : ""}</small></span>
          </label>
          <span className={"jv-pill" + (p.push ? " is-ok" : "")}>{p.push ? "push ready" : "no push yet"}</span>
        </li>
      ))}</ul> : <p className="sh-dim">No family phones are linked yet. Install Stashr Location on a phone and link it from Smart home → Phones.</p>}
      <p className="sh-dim">Ringing needs Stashr Location 1.19 or newer on that phone.</p>
    </Section>
  );
}

/* ───────── Abilities ───────── */

const NICE = {
  where_is: "Where someone is, battery, Wi-Fi, last seen", refresh_location: "Fresh location from a phone", ring_phone: "Ring a phone loudly to find it",
  message_phone: "Show a message on someone's phone", lock_phone: "Lock a phone", home: "TV and tablet: volume, apps, songs, scenes, wake a PC",
  home_status: "Who is home, TV and tablet state", history: "What happened earlier (who left or came, when)", weather: "Today's weather",
  stashr: "Money, bills, reminders, LinkedIn, WhatsApp, servers", add_reminder: "Schedule a WhatsApp reminder"
};

function Abilities({ info }) {
  return (
    <>
      <Section title="What Jarvis can do" subtitle="Quick commands (“volume up”) are done at once by Stashr's rules; everything else goes to Jarvis's model on your Oracle server (nothing goes to an outside AI).">
        <ul className="jv-abilities">{(info?.tools || []).map((t) => (
          <li key={t.name}><b>{NICE[t.name] || t.name}</b>{t.confirm ? <span className="jv-pill">asks you first</span> : null}{t.phone ? <span className="jv-pill">ticked phones only</span> : null}</li>
        ))}</ul>
      </Section>
      <Section title="The brain" subtitle="Where Jarvis runs">
        <dl className="jv-facts">
          <dt>Model</dt><dd>{info?.model?.model || "stashr-jarvis"} (Qwen2.5 3B) · {info?.model?.ready ? "ready" : `not ready${info?.model?.why ? ": " + info.model.why : ""}`}</dd>
          <dt>Where</dt><dd>Your Oracle server, through Ollama</dd>
          <dt>Speed</dt><dd>Under a second for Stashr data, 1–3 s for everything else, about 12 s when the model has to wake up</dd>
          <dt>Listening</dt><dd>Your browser's (and the tablet's) speech recognition</dd>
          <dt>Speaking</dt><dd>Your own voice once trained (Piper on the server), else the device's voice</dd>
          <dt>Understands</dt><dd>Clear requests (money, bills, servers, ring, lock, reminders…) by their words; anything else through the model</dd>
          <dt>Never</dt><dd>Passwords, the vault, sending money</dd>
        </dl>
      </Section>
    </>
  );
}

export default function JarvisPage() {
  const [tab, setTab] = useState(() => read("jarvisTab", "talk"));
  const [info, setInfo] = useState(null);
  const reload = useCallback(() => getJarvis().then(setInfo).catch(() => setInfo({ phones: [], tools: [], model: { ready: false, why: "the server did not answer" } })), []);
  useEffect(() => { reload(); }, [reload]);
  const go = (t) => { setTab(t); keep("jarvisTab", t); };
  return (
    <main className="sh-page jv-page">
      <header className="sh-head jv-head">
        <div className="jv-title"><div className="jv-orb jv-orb--sm" aria-hidden="true" /><div><h1>Jarvis</h1><p className="sh-dim">Your Stashr assistant, on this laptop and on the home tablet (“Hey Jarvis”).</p></div></div>
        <span className={"jv-pill" + (info?.model?.ready ? " is-ok" : "")}>{info ? (info.model?.ready ? "● online" : "● model offline") : "…"}</span>
      </header>
      <nav className="sh-tabs" aria-label="Jarvis sections">
        {TABS.map(([k, label]) => <button key={k} type="button" className={"sh-tab" + (tab === k ? " is-on" : "")} aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>{label}</button>)}
      </nav>
      {tab === "talk" ? <Talk info={info} /> : null}
      {tab === "voice" ? <VoiceStudio /> : null}
      {tab === "phones" ? <Phones info={info} reload={reload} /> : null}
      {tab === "abilities" ? <Abilities info={info} /> : null}
    </main>
  );
}

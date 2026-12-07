import React, { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import {
  getJarvis, getJarvisInstall, getJarvisDisk, cleanJarvisDisk, saveJarvisPhones, saveJarvisBrain, saveJarvisProactive, getJarvisMac, pairJarvisMac, saveJarvisEnabled, getJarvisTraining, downloadJarvisTrainingFile, uploadJarvisTraining, newJarvisTalk, getJarvisVoice, saveJarvisClip, getJarvisClip, deleteJarvisClip, downloadJarvisDataset,
  uploadJarvisVoice, uploadJarvisVoiceConfig, deleteJarvisVoiceModel, deleteJarvisVoiceAll, getJarvisVoices, saveJarvisVoiceChoice, speakJarvis,
  unpairJarvisMac, getJarvisDevices, getJarvisPermissions, saveJarvisPermissions, getJarvisActivity, getJarvisMacScreen, sendHomeCommand
} from "../../api/client";
import { Section, Skeleton, useConfirm } from "../Render/RenderUi";
import { errorMessage } from "../Render/renderUtils";
import { ago } from "../../lib/smartHome";
import { toVoiceWav } from "../../lib/voiceWav";
import { Recognition, canSpeak, sayReply, hush } from "./jarvisSpeech";
import { createTalk } from "./talkEngine";
import TalkOrb from "./TalkOrb";
import "../Render/RenderDashboard.css";
import "../SmartHome/SmartHome.css";
import "./Jarvis.css";

const TABS = [["talk", "Talk"], ["model", "Model status"], ["devices", "Devices & permissions"], ["voice", "Your voice"], ["phones", "Phones"], ["abilities", "What Jarvis can do"]];
const read = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k, v) => { try { localStorage.setItem(k, v); } catch { /* only for now */ } };

const SUGGEST = [
  ["Family", ["Papa kahan hai?", "Sab log kahan hain?", "Ghar ka poora haal batao", "Kiska battery kam hai?"]],
  ["Anything", ["Aaj ki badi khabar kya hai?", "Delhi ka mausam kaisa hai?", "Ek joke sunao", "Mere naye mails?"]],
  ["Home", ["TV ki awaaz kam karo", "Arijit ke gaane chalao", "TV par Sandeep Maheshwari ka video chalao", "Kaun ghar par hai?"]],
  ["Money", ["Is mahine kitna kharch hua?", "Koi bill due hai?", "Mere reminders batao"]],
  ["Work", ["LinkedIn ka status?", "Aaj WhatsApp par kitne message gaye?", "Servers theek chal rahe hain?"]],
  ["Devices", ["What notifications do I have?", "Which devices are online?", "Open Chrome and search for Azure tutorials", "Show my laptop screen", "Pause music on my tablet", "Send this to my phone"]]
];

/* ───────── Talk (the core: a voice conversation, like a voice chat) ───────── */

const STATE_TEXT = { idle: "Tap the orb and talk", listening: "Listening…", thinking: "Thinking…", speaking: "Speaking… (talk or tap to interrupt)" };

function Talk({ info }) {
  const [state, setState] = useState("idle");
  const [chat, setChat] = useState(() => { try { return JSON.parse(sessionStorage.getItem("jarvis-chat") || "[]"); } catch { return []; } });
  const [heard, setHeard] = useState("");
  const [text, setText] = useState("");
  const [lang, setLang] = useState(() => read("sh-voice-lang", "hi-IN"));
  const [voiceOn, setVoiceOn] = useState(() => read("jarvis-voice", "on") === "on");
  const [last, setLast] = useState(null);
  const [screen, setScreen] = useState("");
  const levelRef = useRef(0);
  const logRef = useRef(null);
  const engine = useRef(null);

  if (!engine.current) {
    engine.current = createTalk({
      onState: setState,
      onLevel: (l) => { levelRef.current = l; },
      onHeard: (t, final) => { if (final) setHeard(""); else setHeard(t); },
      // The question and Jarvis's (still empty) answer appear when that question is really being answered.
      onAsk: (t) => setChat((c) => [...c.slice(-60), { who: "me", text: t }, { who: "jarvis", text: "", live: true }]),
      onPiece: (p) => setChat((c) => { const n = c.slice(); const i = n.length - 1; if (n[i] && n[i].live) n[i] = { ...n[i], text: n[i].text + p }; else n.push({ who: "jarvis", text: p, live: true }); return n; }),
      onDone: (d) => {
        // "Show my laptop screen": the Mac's picture, shown here.
        if (d && d.show && d.show.kind === "mac_screen") getJarvisMacScreen().then((b) => setScreen((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(b); })).catch(() => toast.error("The Mac's screen picture is not here yet."));
        setLast(d); setChat((c) => { const n = c.slice(); const i = n.length - 1; if (n[i] && n[i].live) n[i] = { who: "jarvis", text: n[i].text || d.reply || "Done.", by: d.by, routed: d.routed, tools: d.tools, bad: d.error }; return n; }); },
      onError: (m) => toast.error(m)
    });
  }
  const eng = engine.current;

  useEffect(() => { eng.setLang(lang); }, [eng, lang]);
  useEffect(() => { eng.setMuted(!voiceOn); }, [eng, voiceOn]);
  useEffect(() => () => eng.stop(), [eng]);
  useEffect(() => { try { sessionStorage.setItem("jarvis-chat", JSON.stringify(chat.filter((m) => !m.live).slice(-40))); } catch { /* fine */ } if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [chat]);

  const tapOrb = () => {
    if (state === "idle") eng.start();
    else if (state === "speaking" || state === "thinking") eng.interrupt();
    else eng.stop();
  };
  const typed = (t) => {
    const q = (t ?? text).trim();
    if (!q) return;
    setText("");
    eng.send(q);
  };
  const fresh = async () => { eng.stop(); setChat([]); setLast(null); try { await newJarvisTalk(); } catch { /* the next turn starts fresh anyway after 30 min */ } };

  return (
    <div className="jv-talk">
      <Section title="Talk to Jarvis" subtitle="Tap the orb once and just talk: Jarvis listens, answers out loud and listens again. Talk over it to interrupt. Hindi, English or Hinglish."
        actions={<>
          {canSpeak ? <button type="button" className="rd-btn rd-btn--quiet" aria-pressed={voiceOn} onClick={() => { keep("jarvis-voice", voiceOn ? "off" : "on"); setVoiceOn(!voiceOn); }}>{voiceOn ? "🔊 Speaks" : "🔇 Silent"}</button> : null}
          <select value={lang} onChange={(e) => { setLang(e.target.value); keep("sh-voice-lang", e.target.value); }} aria-label="Language you speak"><option value="hi-IN">हिंदी / Hinglish</option><option value="en-IN">English</option></select>
          <button type="button" className="rd-btn rd-btn--quiet" onClick={fresh}>New conversation</button>
        </>}>
        {info?.model && !info.model.ready ? <p className="sh-bad" role="status">Jarvis's brain is not ready ({info.model.why}). Simple commands still work.</p> : null}
        <div className="jv-stage">
          <TalkOrb state={state} levelRef={levelRef} size={240} onClick={tapOrb} label={state === "idle" ? "Start talking to Jarvis" : state === "listening" ? "Stop talking" : "Interrupt Jarvis"} />
          <p className={"jv-state is-" + state} aria-live="polite">{heard ? `“${heard}”` : STATE_TEXT[state]}</p>
          {state !== "idle" ? <button type="button" className="rd-btn" onClick={() => eng.stop()}>End conversation</button> : null}
          {!Recognition ? <p className="sh-dim">This browser cannot listen; type below. Chrome or Edge can.</p> : null}
        </div>
        <ol className="jv-log" ref={logRef} aria-live="polite">
          {chat.map((m, i) => (
            <li key={i} className={"jv-msg is-" + m.who + (m.bad ? " is-bad" : "") + (m.live ? " is-live" : "")}>
              <span>{m.text || (m.live ? <span className="jv-dots" aria-label="Jarvis is thinking"><i /><i /><i /></span> : "")}</span>
              {m.who === "jarvis" && !m.live && m.by ? <small>{m.by === "jarvis" ? (m.routed ? "Jarvis" : `Jarvis${m.tools && m.tools.length ? " · used " + [...new Set(m.tools)].join(", ") : ""}`) : "quick command"}</small> : null}
            </li>
          ))}
        </ol>
        {screen ? (
          <figure className="jv-screen">
            <img src={screen} alt="Your Mac's screen" />
            <figcaption><button type="button" className="rd-btn rd-btn--quiet" onClick={() => { URL.revokeObjectURL(screen); setScreen(""); }}>Close</button></figcaption>
          </figure>
        ) : null}
        {last && last.confirm ? (
          <div className="sh-row jv-confirm">
            <button type="button" className="rd-btn rd-btn--primary" onClick={() => { setLast(null); typed("yes"); }}>Yes, do it</button>
            <button type="button" className="rd-btn" onClick={() => { setLast(null); typed("no"); }}>No</button>
          </div>
        ) : null}
        <form className="jv-input" onSubmit={(e) => { e.preventDefault(); typed(); }}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Or type to Jarvis…" maxLength={500} aria-label="Type to Jarvis" />
          <button className="rd-btn rd-btn--primary" type="submit" disabled={!text.trim()}>Send</button>
        </form>
      </Section>
      <Section title="Try" subtitle="Tap one to ask it">
        <div className="jv-suggest">
          {SUGGEST.map(([group, list]) => (
            <div key={group}><b>{group}</b><div>{list.map((s) => <button key={s} type="button" className="sh-tab" onClick={() => typed(s)}>{s}</button>)}</div></div>
          ))}
        </div>
      </Section>
    </div>
  );
}

/* ───────── Jarvis's voice: pick one, hear it first ───────── */

const SAMPLE = "Namaste Tanush! Papa ghar par hain, aur aaj Gurgaon mein mausam saaf rahega.";

function VoicePicker() {
  const [data, setData] = useState(null);
  const [playing, setPlaying] = useState("");
  const load = useCallback(() => getJarvisVoices().then(setData).catch(() => setData({ voices: [], chosen: "" })), []);
  useEffect(() => { load(); }, [load]);
  const preview = async (id) => {
    setPlaying(id);
    try {
      hush();
      const wav = id === "device" ? null : await speakJarvis(SAMPLE, { voice: id });
      if (wav) { const u = URL.createObjectURL(wav); const a = new Audio(u); a.onended = () => { URL.revokeObjectURL(u); setPlaying(""); }; await a.play(); }
      else { const u = new SpeechSynthesisUtterance(SAMPLE); u.lang = "hi-IN"; u.onend = () => setPlaying(""); window.speechSynthesis.speak(u); }
    } catch (e) { toast.error(errorMessage(e, "Could not play that voice.")); setPlaying(""); }
  };
  const choose = async (id) => { try { await saveJarvisVoiceChoice(id); await load(); toast.success("Jarvis will speak in this voice everywhere."); } catch (e) { toast.error(errorMessage(e, "Could not save.")); } };
  if (!data) return <Skeleton lines={4} />;
  return (
    <Section title="Jarvis's voice" subtitle="A natural voice made on your Stashr server, used on the website and the tablet. Press ▶ to hear it first. Private answers (mail) always use a voice that runs on your own server.">
      <ul className="jv-voices">{data.voices.map((v) => (
        <li key={v.id} className={data.chosen === v.id ? "is-on" : ""}>
          <label>
            <input type="radio" name="jarvis-voice" checked={data.chosen === v.id} disabled={!v.available} onChange={() => choose(v.id)} />
            <span><b>{v.label}</b>{!v.available ? <small> · {v.engine === "own" ? "record and train it on this page first" : "not installed on the server yet"}</small> : v.engine === "edge" ? <small> · Microsoft neural voice (the sentence is sent to Microsoft)</small> : v.engine === "kokoro" ? <small> · runs on your server</small> : null}</span>
          </label>
          {v.available ? <button type="button" className="rd-btn rd-btn--quiet" onClick={() => preview(v.id)} disabled={playing === v.id}>{playing === v.id ? "…" : "▶ Hear"}</button> : null}
        </li>
      ))}</ul>
    </Section>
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

const BRAINS = [
  { id: "auto", name: "Auto (recommended)", text: "Groq answers in about a second; your in-house model learns from it every night and answers first once it agrees with Groq on 90% of the test questions." },
  { id: "local", name: "In-house only", text: "Only your own model on the Oracle server. Nothing leaves your server; answers take longer (several seconds)." },
  { id: "cloud", name: "Groq only", text: "Always the fast cloud model; your in-house model only when Groq is down." }
];

function Brain({ info, reload }) {
  const b = info?.brain;
  const [saving, setSaving] = useState("");
  const pick = async (mode) => {
    setSaving(mode);
    try { await saveJarvisBrain(mode); await reload(); toast.success("Saved."); }
    catch (e) { toast.error(errorMessage(e, "Could not save.")); }
    finally { setSaving(""); }
  };
  const ih = b?.inHouse;
  const pct = ih ? Math.round((ih.agree || 0) * 100) : 0;
  const mode = b?.mode || "auto";
  return (
    <Section title="Which brain answers" subtitle="Quick commands are always instant; this decides who answers everything else.">
      <div className="jv-brains" role="radiogroup" aria-label="Jarvis brain">
        {BRAINS.map((x) => (
          <label key={x.id} className={"jv-brain" + (mode === x.id ? " is-on" : "")}>
            <input type="radio" name="jarvis-brain" checked={mode === x.id} disabled={Boolean(saving)} onChange={() => pick(x.id)} />
            <span><b>{x.name}</b><small>{x.text}</small></span>
          </label>
        ))}
      </div>
      <p className="sh-dim jv-learn">
        Your in-house model: {ih ? <>picks the same as Groq on <b>{pct}%</b> of {ih.of} test questions (goal {Math.round((b?.goal || 0.9) * 100)}%), {ih.steps} lessons learned, last trained {ih.at}.</> : "it starts learning at 3 AM from the answers Groq gives you (it needs about 20 conversations first)."}
        {b?.graduated ? " It now answers first." : ""}
      </p>
      {ih ? <div className="jv-meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="In-house model progress"><span style={{ width: Math.min(100, pct) + "%" }} /></div> : null}
    </Section>
  );
}

/** How fast Jarvis answers (server side: from the question arriving to the first words and to the whole answer). */
function Speed({ info }) {
  const sp = info?.speed;
  if (!sp || !sp.turns) return null;
  const s = (ms) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
  return (
    <Section title="Speed" subtitle={`The last ${sp.turns} questions, measured on the server.`}>
      <p>First words in <b>{s(sp.firstMedianMs)}</b> · whole answer in <b>{s(sp.totalMedianMs)}</b> (medians) · <b>{sp.routedShare}%</b> answered instantly by rules.</p>
      <ul className="jv-speed">{sp.last.map((t) => <li key={t.at}>{new Date(t.at).toLocaleTimeString()} · {t.tool || "chat"} · first {s(t.first)} · total {s(t.total)} · {t.provider || "model"}</li>)}</ul>
    </Section>
  );
}

/* ───────── Model status: is the new model installed, and every install step ───────── */

const STEP_ICON = { done: "✓", running: "●", failed: "✕", skipped: "–", pending: "○" };
const INSTALL_STATE = { installing: "Installing", installed: "Installed", failed: "Failed", live: "Live", missing: "Not installed", unknown: "Unknown" };
const dur = (s) => (s == null ? "" : s < 90 ? `${s}s` : `${Math.round(s / 60)} min`);

const gbText = (b) => (b >= 1e8 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

/** Free up disk from the website: only a fixed, safe list; each item has its own button. */
function FreeDisk({ onFreed }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState("");
  const confirm = useConfirm();
  const load = useCallback(() => getJarvisDisk().then(setD).catch(() => setD({ error: true })), []);
  useEffect(() => { load(); }, [load]);
  const remove = async (it) => {
    if (!(await confirm.ask({ message: `Remove “${it.label}” (${gbText(it.bytes)})? ${it.note}`, confirmLabel: "Remove", danger: true }))) return;
    setBusy(it.id);
    try {
      const r = await cleanJarvisDisk(it.id);
      if (r && r.ok) toast.success(`${r.text} ${r.freedBytes ? `About ${gbText(r.freedBytes)} freed.` : ""}`);
      else toast.error((r && (r.text || r.error)) || "Could not remove it.");
    } catch (e) { toast.error(errorMessage(e, "Could not remove it.")); }
    finally { setBusy(""); await load(); onFreed?.(); }
  };
  if (!d) return <Section title="Free up disk"><Skeleton lines={3} /></Section>;
  if (d.error) return <Section title="Free up disk"><p className="sh-dim">The disk could not be scanned.</p></Section>;
  const total = d.items.reduce((n, i) => n + i.bytes, 0);
  return (
    <Section title="Free up disk" subtitle={`${d.disk ? `${d.disk.freeGB} GB free of ${d.disk.totalGB} GB. ` : ""}Only things on this fixed list can be removed, one button each; the live model, the LinkedIn model, the base model, your Colab add-ons and the Hugging Face weights are never removed from here.`}>
      {d.running ? <p className="sh-bad" role="status">An install is running, so nothing can be removed right now.</p> : null}
      {!d.items.length ? <p className="sh-dim">Nothing safe to remove here. The space is in the items below.</p> : (
        <ul className="jv-activity">
          {d.items.map((it) => (
            <li key={it.id}>
              <b>{it.label}</b><span>{gbText(it.bytes)}</span>
              <small>{it.note}</small>
              <button type="button" className="rd-btn rd-btn--quiet" disabled={Boolean(busy) || it.locked || d.running} onClick={() => remove(it)}>{busy === it.id ? "Removing…" : "Remove"}</button>
            </li>
          ))}
        </ul>
      )}
      {d.items.length ? <p className="sh-dim">Together about {gbText(total)} (a model that shares data with another may free less).</p> : null}
      <h4>Where the rest of the space is</h4>
      <ul className="jv-activity">{d.where.map((w) => <li key={w.path}><b>{w.label}</b><span>{gbText(w.bytes)}</span>{w.note ? <small>{w.note}</small> : null}</li>)}</ul>
      <p className="sh-dim">For a lasting fix, add the free Oracle block volume (Always Free allows 200 GB in total) and move these folders onto it.</p>
      {confirm.dialog}
    </Section>
  );
}

function ModelStatus() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(false);
  const load = useCallback(() => getJarvisInstall().then((r) => { setD(r); setErr(false); }).catch(() => setErr(true)), []);
  const fast = Boolean(d && d.running);
  // Every 3 seconds while an install runs, every 20 otherwise.
  useEffect(() => { load(); const t = setInterval(load, fast ? 3000 : 20000); return () => clearInterval(t); }, [load, fast]);
  if (err && !d) return <Section title="Model status"><p className="sh-bad">The status could not be loaded from the server.</p></Section>;
  if (!d) return <Section title="Model status"><Skeleton lines={6} /></Section>;
  const v = d.verdict, m = d.model || {}, disk = d.disk;
  const pct = v.total ? Math.round((v.done / v.total) * 100) : 0;
  const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
  return (
    <>
      <Section title="Model status" subtitle="The in-house Jarvis model on your Oracle server: what is live, and where an install is. This page refreshes by itself.">
        <p className={"jv-verdict is-" + v.state} role="status"><b>{INSTALL_STATE[v.state] || v.state}</b> {v.text}</p>
        {d.running || (d.install && !d.install.finishedAt) ? <div className="jv-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: pct + "%" }} /></div> : null}
        {d.warning ? <p className="sh-bad" role="alert">{d.warning}</p> : null}
        <dl className="jv-facts">
          <dt>Live model</dt><dd>{m.reachable ? (m.live ? `${m.name} · ${m.live.size} GB${m.live.quant ? " · " + m.live.quant : ""}${m.live.params ? " · " + m.live.params : ""} · changed ${when(m.live.modifiedAt)}` : `${m.name} is not in Ollama`) : `Ollama is not answering${m.why ? ` (${m.why})` : ""}`}</dd>
          <dt>In memory now</dt><dd>{m.reachable ? (m.loaded ? "yes, ready to answer" : "no (it loads on the first question, or after a restart of Ollama)") : "—"}</dd>
          <dt>Previous model (undo)</dt><dd>{m.prev ? `${m.name}-prev · ${m.prev.size} GB · ${when(m.prev.modifiedAt)}` : "none kept"}</dd>
          <dt>Who answers</dt><dd>{d.brain ? `${d.brain.mode === "local" ? "this model only" : d.brain.mode === "cloud" ? "the cloud (Groq) first, this model as the fallback" : d.brain.graduated ? "this model first (it has learned enough), Groq as the fallback" : "Groq first, this model as the fallback"}${d.brain.inHouse ? ` · agrees with Groq on ${Math.round(d.brain.inHouse.agree * 100)}% of ${d.brain.inHouse.of} test questions` : ""}` : "—"}</dd>
          <dt>Disk</dt><dd>{disk ? `${disk.freeGB} GB free of ${disk.totalGB} GB (${disk.usedPct}% used) · an install needs about ${disk.needGB} GB at its peak` : "—"}</dd>
          {m.others && m.others.length ? <><dt>Other models</dt><dd>{m.others.join(", ")}</dd></> : null}
        </dl>
      </Section>
      <Section title="Install steps" subtitle={d.install ? `Upload “${d.install.name || "—"}”, started ${when(d.install.startedAt)}${d.install.finishedAt ? `, ${d.install.ok ? "finished" : "stopped"} ${when(d.install.finishedAt)}` : ""}.` : "No upload has been installed through this page yet. These are the steps every upload goes through."}>
        <ol className="jv-steps">
          {d.steps.map((s) => (
            <li key={s.id} className={"is-" + s.status}>
              <span className="jv-step-icon" aria-hidden="true">{STEP_ICON[s.status] || "○"}</span>
              <span className="jv-step-body">
                <b>{s.n}. {s.label}</b>
                <small>{[{ done: "done", running: "running now", failed: "failed", skipped: "skipped", pending: "waiting" }[s.status], dur(s.seconds), s.detail].filter(Boolean).join(" · ")}</small>
              </span>
            </li>
          ))}
        </ol>
      </Section>
      <FreeDisk onFreed={load} />
      {d.rounds && d.rounds.length ? (
        <Section title="Recent rounds" subtitle="Colab rounds that were installed (every add-on is kept under rounds/ on the server; none is ever deleted).">
          <ul className="jv-activity">{d.rounds.map((r, i) => <li key={i}><time>{when(r.at)}</time><b>{r.name}</b>{r.agree != null ? <span>agrees with Groq on {Math.round(r.agree * 100)}% of {r.of} test questions</span> : <span className="sh-dim">no score</span>}</li>)}</ul>
        </Section>
      ) : null}
      {d.log && d.log.length ? <Section title="Server log"><pre className="jv-log-pre">{d.log.join("\n")}</pre></Section> : null}
    </>
  );
}

/* ───────── Devices, permissions and the activity log ───────── */

const KIND = { hub: "Tablet", tv: "TV", phone: "Phone", mac: "Mac", laptop: "Laptop tab" };

function Devices() {
  const [list, setList] = useState(null);
  const [waking, setWaking] = useState("");
  const load = useCallback(() => getJarvisDevices().then((r) => setList(r.devices || [])).catch(() => setList([])), []);
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [load]);
  const wakeScreen = async (device) => {
    if (!device?.id || device.kind !== "hub" || !device.online || waking) return;
    setWaking(device.id);
    try {
      // Reuse the tablet's existing announcement activity: it has TURN_SCREEN_ON /
      // setTurnScreenOn and falls back to a high-priority notification if Android blocks
      // launching an activity from the background.
      await sendHomeCommand(device.id, "announce", {
        text: "Screen activated from Web Jarvis",
        speak: false,
        urgent: false
      });
      toast.success("Wake request sent to the tablet. Android may show the fallback notification instead.");
    } catch (e) {
      toast.error(errorMessage(e, "Could not send the tablet wake request."));
    } finally {
      setWaking("");
      load();
    }
  };
  return (
    <Section title="Your devices" subtitle="Everything Jarvis can reach, live. Say “play it on my laptop”, “pause the tablet”, “ring Papa's phone” from any of them.">
      {!list ? <Skeleton /> : !list.length ? <p className="sh-dim">No devices are connected yet.</p> : (
        <ul className="jv-devices">
          {list.map((d) => (
            <li key={d.id} className={d.online ? "is-on" : "is-off"}>
              <b>{d.kind === "phone" ? `${d.person || d.name}` : d.name}</b>
              <span className="jv-pill">{KIND[d.kind] || d.kind}</span>
              <span>{d.online ? "● online" : `○ offline${d.lastSeen ? ` · ${ago(d.lastSeen)}` : ""}`}</span>
              {d.battery != null ? <span>{d.battery}%{d.charging ? " ⚡" : ""}</span> : null}
              {d.kind === "phone" && !d.jarvis ? <span className="sh-dim">not ticked for Jarvis</span> : null}
              {d.front ? <span className="sh-dim">{d.front} in front</span> : null}
              {d.kind === "hub" ? (
                <button type="button" className="rd-btn rd-btn--quiet" disabled={!d.online || Boolean(waking)} onClick={() => wakeScreen(d)}>
                  {waking === d.id ? "Sending…" : "☀ Wake screen"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Permissions() {
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState("");
  const load = useCallback(() => getJarvisPermissions().then((r) => setList(r.permissions || [])).catch(() => setList([])), []);
  useEffect(() => { load(); }, [load]);
  const flip = async (key, on) => {
    setBusy(key);
    try { await saveJarvisPermissions({ [key]: on }); await load(); toast.success(on ? "Allowed." : "Switched off: Jarvis won't use it."); }
    catch (e) { toast.error(errorMessage(e, "Could not save.")); }
    finally { setBusy(""); }
  };
  return (
    <Section title="Permissions" subtitle="What Jarvis may use. Sending messages, locking, calling, sleeping the Mac and other risky actions always ask you “yes?” first as well.">
      {!list ? <Skeleton /> : list.map((p) => (
        <label key={p.key} className="jv-check"><input type="checkbox" checked={p.on} disabled={Boolean(busy)} onChange={(e) => flip(p.key, e.target.checked)} /> {p.label}</label>
      ))}
    </Section>
  );
}

function Activity() {
  const [rows, setRows] = useState(null);
  const load = useCallback(() => getJarvisActivity().then((r) => setRows(r.activity || [])).catch(() => setRows([])), []);
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);
  return (
    <Section title="Activity log" subtitle="Every action Jarvis took for you (questions are not logged). Kept 60 days.">
      {!rows ? <Skeleton /> : !rows.length ? <p className="sh-dim">Nothing yet.</p> : (
        <ul className="jv-activity">
          {rows.map((r, i) => (
            <li key={i} className={r.ok ? "" : "is-bad"}>
              <time>{new Date(r.at).toLocaleString()}</time>
              <b>{r.action.replace(/_/g, " ")}</b>
              {r.detail ? <span>{r.detail}</span> : null}
              <span className="sh-dim">{[r.source, r.confirmed ? "you said yes" : "", r.ok ? "" : "failed"].filter(Boolean).join(" · ")}</span>
              {r.result ? <small>{r.result}</small> : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** The Mac agent: "Hey Jarvis, mute my Mac" from the tablet reaches this Mac instantly. */
function MacLink() {
  const [m, setM] = useState(null);
  const [token, setToken] = useState("");
  const load = useCallback(() => getJarvisMac().then(setM).catch(() => setM(null)), []);
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);
  const pair = async () => {
    try { const r = await pairJarvisMac("Mac"); setToken(r.token); await load(); }
    catch (e) { toast.error(errorMessage(e, "Could not pair.")); }
  };
  const confirm = useConfirm();
  const unpair = async () => {
    if (!(await confirm.ask({ message: "Unpair the Mac? Its key stops working at once; Jarvis can't control it until you pair it again.", confirmLabel: "Unpair", danger: true }))) return;
    try { await unpairJarvisMac(); setToken(""); await load(); toast.success("The Mac is unpaired."); }
    catch (e) { toast.error(errorMessage(e, "Could not unpair.")); }
  };
  const cmd = token ? `bash mac-agent/install.sh ${token}` : "";
  return (
    <Section title="Your Mac" subtitle="Say “Hey Jarvis, open Spotify on my Mac”, “mute my laptop”, “lock my Mac”, “Mac battery” on the tablet: a small agent on the Mac runs it at once.">
      <p>{m ? (m.online ? <b>● Connected{m.status && m.status.battery != null ? ` · battery ${m.status.battery}%` : ""}{m.status && m.status.front ? ` · ${m.status.front} in front` : ""}</b> : m.paired ? "Paired, but the agent is not running on the Mac right now." : "Not paired yet.") : "…"}</p>
      <button type="button" className="sh-btn" onClick={pair}>{m && m.paired ? "Pair again (new key)" : "Pair this Mac"}</button>
      {m && m.paired ? <button type="button" className="sh-btn" onClick={unpair}>Unpair</button> : null}
      {cmd ? <><p className="sh-dim">Run this once in Terminal, inside the Stashr folder (the key is shown only now):</p><pre className="jv-cmd">{cmd}</pre></> : null}
      {confirm.dialog}
    </Section>
  );
}

/** Jarvis speaks first on the home tablet: alerts (servers down, bills due, low battery away) and the morning briefing. */
function Proactive({ info, reload }) {
  const p = info?.proactive || { on: true, briefing: true, briefingAt: "09:00", quietFrom: "22:30", quietTo: "07:30" };
  const [busy, setBusy] = useState(false);
  const save = async (patch) => {
    setBusy(true);
    try { await saveJarvisProactive(patch); await reload(); toast.success("Saved."); }
    catch (e) { toast.error(errorMessage(e, "Could not save.")); }
    finally { setBusy(false); }
  };
  const time = (key, label) => (
    <label className="jv-time">{label}<input type="time" value={p[key]} disabled={busy} onChange={(e) => e.target.value && save({ [key]: e.target.value })} /></label>
  );
  return (
    <Section title="Jarvis speaks first" subtitle="On the home tablet: a server or website goes down or comes back, the Oracle server runs hot, a bill is due, a phone is low on battery away from home, and a morning briefing.">
      <label className="jv-check"><input type="checkbox" checked={p.on} disabled={busy} onChange={(e) => save({ on: e.target.checked })} /> Spoken alerts on the tablet</label>
      <label className="jv-check"><input type="checkbox" checked={p.briefing} disabled={busy || !p.on} onChange={(e) => save({ briefing: e.target.checked })} /> Morning briefing</label>
      <div className="jv-times">{time("briefingAt", "Briefing at")}{time("quietFrom", "Quiet from")}{time("quietTo", "Quiet until")}</div>
    </Section>
  );
}

const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");

/** Monthly training on Google Colab: when it is due, the notebook and dataset, and the upload of the result. */
function MonthlyTraining() {
  const [t, setT] = useState(null);
  const [busy, setBusy] = useState("");
  const [pct, setPct] = useState(null);
  const fileRef = useRef(null);
  const load = useCallback(() => getJarvisTraining().then(setT).catch(() => setT({ error: true })), []);
  useEffect(() => { load(); const id = setInterval(load, 30000); return () => clearInterval(id); }, [load]);
  const save = async (what, name) => {
    setBusy(what);
    try {
      const blob = await downloadJarvisTrainingFile(what);
      const u = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 5000);
    } catch (e) { toast.error(errorMessage(e, "Could not download it.")); } finally { setBusy(""); }
  };
  const upload = async (file) => {
    if (!file) return;
    setBusy("upload"); setPct(0);
    try {
      const r = await uploadJarvisTraining(file, (e) => e.total && setPct(Math.round((e.loaded / e.total) * 100)));
      toast.success(`Installing the new Jarvis model${r.score && r.score.agree != null ? ` (Colab score ${Math.round(r.score.agree * 100)}%)` : ""}. It takes about 10 minutes.`);
      load();
    } catch (e) { toast.error(errorMessage(e, "Could not upload it.")); } finally { setBusy(""); setPct(null); if (fileRef.current) fileRef.current.value = ""; }
  };
  if (!t) return <Section title="Monthly training"><Skeleton /></Section>;
  if (t.error) return <Section title="Monthly training"><p className="sh-dim">The training status is not available on this server.</p></Section>;
  const due = t.overdue ? <b className="sh-bad">due now{t.lastAt ? ` (since ${fmtDay(t.dueAt)})` : ""}</b> : <b>{fmtDay(t.dueAt)} ({t.daysLeft} day{t.daysLeft === 1 ? "" : "s"} left)</b>;
  return (
    <Section title="Monthly training" subtitle="Every night the server learns a little from your new conversations; once a month the big round runs on Google Colab's free GPU (about 2-3 hours).">
      <dl className="jv-facts">
        <dt>Next Colab round</dt><dd>{due}</dd>
        <dt>Last round</dt><dd>{t.lastAt ? fmtDay(t.lastAt) : "not yet"}{t.rounds && t.rounds[0] && t.rounds[0].agree != null ? ` · picked the same as Groq on ${Math.round(t.rounds[0].agree * 100)}% of ${t.rounds[0].of} test questions` : ""}</dd>
        <dt>New lessons since</dt><dd>{t.lessonsSince} conversations{t.dataset ? ` · dataset: ${t.dataset.train} lessons, ${t.dataset.test} test questions` : ""}</dd>
        <dt>Nightly</dt><dd>{t.nightly ? `${t.nightly.steps} lessons learned since the last round` : "starts after the first round"}</dd>
        {t.installing ? <><dt>Now</dt><dd><b>Installing {t.installing.name}…</b></dd></> : null}
      </dl>
      <ol className="jv-howto">
        <li>Download the notebook, the current model and both data files (training always continues the current model, it never starts a new one): <span className="jv-dl">
          <button type="button" className="sh-btn" disabled={Boolean(busy)} onClick={() => save("notebook", "stashr_jarvis_monthly.ipynb")}>{busy === "notebook" ? "…" : "Notebook"}</button>
          <button type="button" className="sh-btn" disabled={Boolean(busy)} onClick={() => save("current", "jarvis-current.zip")}>{busy === "current" ? "…" : "Current model"}</button>
          <button type="button" className="sh-btn" disabled={Boolean(busy)} onClick={() => save("train", "jarvis-train.jsonl.gz")}>{busy === "train" ? "Preparing…" : "Training data"}</button>
          <button type="button" className="sh-btn" disabled={Boolean(busy)} onClick={() => save("test", "jarvis-test.jsonl.gz")}>{busy === "test" ? "…" : "Test questions"}</button>
        </span></li>
        <li>Open <a href="https://colab.research.google.com" target="_blank" rel="noreferrer">colab.research.google.com</a> → File → Upload notebook → Runtime → Change runtime type → <b>T4 GPU</b> → Runtime → <b>Run all</b>, and upload the model and the two data files when it asks.</li>
        <li>Keep the tab open (~2-3 h). It makes <b>jarvis-monthly.zip</b> (if it does not download by itself: folder icon → right-click → Download).</li>
        <li>Upload it here: <input ref={fileRef} type="file" accept=".zip" disabled={Boolean(busy) || Boolean(t.installing)} onChange={(e) => upload(e.target.files && e.target.files[0])} aria-label="Upload jarvis-monthly.zip" /> {pct != null ? `${pct}%` : null}</li>
      </ol>
      {t.log && t.log.length ? <details><summary>Training log</summary><pre className="jv-log-pre">{t.log.join("\n")}</pre></details> : null}
    </Section>
  );
}

function Abilities({ info, reload }) {
  return (
    <>
      <Brain info={info} reload={reload} />
      <Speed info={info} />
      <Proactive info={info} reload={reload} />
      <MacLink />
      <MonthlyTraining />
      <Section title="What Jarvis can do" subtitle="Quick commands (“volume up”) are done at once by Stashr's rules; everything else goes to the brain picked above.">
        <ul className="jv-abilities">{(info?.tools || []).map((t) => (
          <li key={t.name}><b>{NICE[t.name] || t.name}</b>{t.confirm ? <span className="jv-pill">asks you first</span> : null}{t.phone ? <span className="jv-pill">ticked phones only</span> : null}</li>
        ))}</ul>
      </Section>
      <Section title="The brain" subtitle="Where Jarvis runs">
        <dl className="jv-facts">
          <dt>Model</dt><dd>{info?.model?.model || "stashr-jarvis"} (Qwen2.5 3B) · {info?.model?.ready ? "ready" : `not ready${info?.model?.why ? ": " + info.model.why : ""}`}</dd>
          <dt>Where</dt><dd>Groq (cloud) and/or your Oracle server through Ollama, as picked above</dd>
          <dt>Speed</dt><dd>Under a second for Stashr data; about 1 s with Groq; several seconds with the in-house model</dd>
          <dt>Listening</dt><dd>Your browser's (and the tablet's) speech recognition</dd>
          <dt>Speaking</dt><dd>Your own voice once trained (Piper on the server), else the device's voice</dd>
          <dt>Understands</dt><dd>Clear requests (money, bills, servers, ring, lock, reminders…) by their words; anything else through the model</dd>
          <dt>Never</dt><dd>Passwords, the vault, sending money</dd>
        </dl>
      </Section>
    </>
  );
}

/** One switch for Jarvis on every device (the tablet, the website, the laptop and the phones read it at once). */
function MasterSwitch({ info, reload }) {
  const [busy, setBusy] = useState(false);
  const on = !info || info.enabled !== false;
  const flip = async () => {
    setBusy(true);
    try { await saveJarvisEnabled(!on); await reload(); toast.success(on ? "Jarvis is off on every device." : "Jarvis is on."); }
    catch (e) { toast.error(errorMessage(e, "Could not change it.")); }
    finally { setBusy(false); }
  };
  return (
    <label className="jv-master">
      <input type="checkbox" role="switch" checked={on} disabled={!info || busy} onChange={flip} aria-label="Jarvis on all devices" />
      <span>{on ? "Jarvis on" : "Jarvis off"}</span>
    </label>
  );
}

const QUICK_BRAINS = [
  ["auto", "Auto", "Groq answers first; your in-house model takes over once it agrees with Groq on 90% of the test questions", "Auto: Groq first."],
  ["cloud", "Groq", "Always the fast cloud model (about 1 s); your in-house model only when Groq is down", "Groq only."],
  ["local", "In-house", "Only your own model on the Oracle server: nothing leaves it, answers take several seconds", "In-house model only: nothing leaves your server, answers take a few seconds."]
];

/** The quick brain switch in the header. The same setting as What Jarvis can do → Which brain answers (it saves through the same call). */
function BrainSwitch({ info, reload }) {
  const [saving, setSaving] = useState("");
  const mode = info?.brain?.mode;
  if (!mode) return null;
  const pick = async (id, done) => {
    if (id === mode || saving) return;
    setSaving(id);
    try { await saveJarvisBrain(id); await reload(); toast.success(done); }
    catch (e) { toast.error(errorMessage(e, "Could not change the brain.")); }
    finally { setSaving(""); }
  };
  return (
    <div className="jv-brainswitch">
      <span className="jv-brainswitch__label" id="jv-brainswitch-label">Brain</span>
      <div className="jv-seg" role="group" aria-labelledby="jv-brainswitch-label">
        {QUICK_BRAINS.map(([id, label, hint, done]) => (
          <button key={id} type="button" className={mode === id ? "is-on" : ""} aria-pressed={mode === id} title={hint} disabled={Boolean(saving)} onClick={() => pick(id, done)}>
            {saving === id ? "…" : label}
          </button>
        ))}
      </div>
    </div>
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
        <div className="jv-headside">
          <span className={"jv-pill" + (info?.model?.ready ? " is-ok" : "")}>{info ? (info.model?.ready ? "● online" : "● model offline") : "…"}</span>
          <BrainSwitch info={info} reload={reload} />
          <MasterSwitch info={info} reload={reload} />
        </div>
      </header>
      {info && info.enabled === false ? <p className="sh-bad jv-off" role="status">Jarvis is off on every device: the tablet, this website, the laptop and the phones. Turn it on to use it again.</p> : null}
      <nav className="sh-tabs" aria-label="Jarvis sections">
        {TABS.map(([k, label]) => <button key={k} type="button" className={"sh-tab" + (tab === k ? " is-on" : "")} aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>{label}</button>)}
      </nav>
      {tab === "talk" ? <Talk info={info} /> : null}
      {tab === "model" ? <ModelStatus /> : null}
      {tab === "devices" ? <><Devices /><Permissions /><MacLink /><Activity /></> : null}
      {tab === "voice" ? <><VoicePicker /><VoiceStudio /></> : null}
      {tab === "phones" ? <Phones info={info} reload={reload} /> : null}
      {tab === "abilities" ? <Abilities info={info} reload={reload} /> : null}
    </main>
  );
}

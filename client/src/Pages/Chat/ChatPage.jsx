import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { chatApi } from "../../api/client";
import ThemeToggle from "../../Components/ThemeToggle/ThemeToggle";
import Markdown from "./Markdown";
import ChatSettingsPanel from "./ChatSettingsPanel";
import { deleteChat, groupChats, loadChats, newId, saveChat, titleFrom } from "./chatStore";
import { Speaker, canRecord, listenBrowser, openMic, recordUtterance, transcribe, Recognition } from "./voice";
import "./Chat.css";

/*
 * Stashr Chat: a ChatGPT-style chat on the account's own API key. Inside Stashr at /chat, and as its own installable
 * app (PWA) at /chat-app. Text streams in; photos (upload, paste, drop or the camera) go to a vision model; voice works
 * as dictation (mic), read-aloud per answer, and hands-free Talk mode (listen → answer → speak → listen again).
 * It runs on the account's Stashr AI gateway key; photos are described by the server first (the gateway reads text only).
 */

/* ---------- install prompt (the browser fires it once, maybe before this page mounts) ---------- */
let installEvent = null;
const installWatchers = new Set();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; installWatchers.forEach((f) => f(e)); });
  window.addEventListener("appinstalled", () => { installEvent = null; installWatchers.forEach((f) => f(null)); });
}
const isInstalled = () => typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true);

/* ---------- icons ---------- */
const I = {
  plus: "M12 5v14M5 12h14", send: "M12 19V5M5 12l7-7 7 7", stop: "", mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  camera: "M3 8h3l2-3h8l2 3h3v12H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", clip: "M21 11l-9 9a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8l8.3-8.3",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1", speaker: "M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12", redo: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4", trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  menu: "M4 6h16M4 12h16M4 18h16", x: "M6 6l12 12M18 6L6 18", wave: "M3 12h2M7 8v8M11 5v14M15 8v8M19 10v4M21 12h0", check: "M5 12l5 5L20 7",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14", flip: "M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4", file: "M6 3h8l4 4v14H6zM14 3v4h4",
};
const Icon = ({ d, size = 18 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d ? <path d={d} /> : <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />}
  </svg>
);

const errText = (e) => e?.response?.data?.error || e?.message || "Something went wrong.";
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|js|jsx|ts|tsx|mjs|cjs|py|java|kt|c|h|cpp|cs|go|rs|rb|php|swift|html|css|scss|xml|ya?ml|toml|ini|env|log|sql|sh|bat)$/i;
const SUGGESTIONS = ["Explain this in simple Hinglish: how does HTTPS work?", "Write a polite WhatsApp message to reschedule a meeting", "Give me a 20-minute home workout", "Debug this: my React state is not updating"];

/* A photo, shrunk so it travels fast and fits the provider's limits. */
const shrinkImage = (src, max = 1280) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    resolve(c.toDataURL("image/jpeg", 0.8));
  };
  img.onerror = () => reject(new Error("That image could not be opened."));
  img.src = src;
});
const readAs = (file, how) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r[how](file); });

/* The conversation as the provider reads it: the last 40 turns, photos as image parts, attached files inlined. */
function toApi(messages) {
  return messages.filter((m) => !m.error && (m.text || m.images?.length || m.files?.length)).slice(-40).map((m) => {
    if (m.role !== "user") return { role: m.role, content: m.text };
    const files = (m.files || []).map((f) => `\n\n[File: ${f.name}]\n\`\`\`\n${f.text}\n\`\`\``).join("");
    const text = (m.text || "") + files;
    if (!m.images?.length) return { role: "user", content: text };
    return { role: "user", content: [{ type: "text", text: text || "What is in this picture?" }, ...m.images.map((url) => ({ type: "image_url", image_url: { url } }))] };
  });
}

/* Reads the server-sent-event stream; onText gets the whole answer so far. onMeta gets Stashr's notes: { status, replace, by, label, note, model }. */
async function readStream(res, onText, onMeta) {
  if (!res.ok) {
    let msg = "The answer failed (" + res.status + ").";
    try { const j = await res.json(); msg = j.error?.message || j.error || msg; } catch (e) { /* not JSON */ }
    if (res.status === 401) msg = "Your Stashr sign-in expired. Sign in again.";
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "", text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return text;
      let j;
      try { j = JSON.parse(data); } catch (e) { continue; }
      if (j.error) throw new Error(j.error.message || String(j.error));
      // the local model did not know: its answer is cleared and Groq's follows
      if (j.stashr) { if (j.stashr.replace) { text = ""; onText(text); } onMeta?.(j.stashr); }
      const piece = j.choices?.[0]?.delta?.content;
      if (piece) { text += piece; onText(text); }
    }
  }
  return text;
}

/* ---------- camera ---------- */
function CameraModal({ onShot, onClose }) {
  const video = useRef(null);
  const [facing, setFacing] = useState("environment");
  const [err, setErr] = useState("");
  useEffect(() => {
    let stream, live = true;
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((s) => { if (!live) { s.getTracks().forEach((t) => t.stop()); return; } stream = s; if (video.current) { video.current.srcObject = s; video.current.play().catch(() => {}); } })
      .catch((e) => setErr(e.name === "NotAllowedError" ? "Camera permission was refused. Allow the camera for this site and try again." : "No camera found. " + (e.message || "")));
    return () => { live = false; stream?.getTracks().forEach((t) => t.stop()); };
  }, [facing]);
  const shoot = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext("2d").drawImage(v, 0, 0);
    onShot(c.toDataURL("image/jpeg", 0.9));
  };
  return (
    <div className="sc-modal" role="dialog" aria-modal="true" aria-label="Take a photo" onClick={onClose}>
      <div className="sc-camera" onClick={(e) => e.stopPropagation()}>
        {err ? <p className="sc-camera__err">{err}</p> : <video ref={video} playsInline muted className={facing === "user" ? "is-mirror" : ""} />}
        <div className="sc-camera__bar">
          <button type="button" className="sc-iconbtn" onClick={onClose} aria-label="Close camera"><Icon d={I.x} /></button>
          <button type="button" className="sc-shutter" onClick={shoot} disabled={!!err} aria-label="Take photo" />
          <button type="button" className="sc-iconbtn" onClick={() => setFacing((f) => (f === "user" ? "environment" : "user"))} aria-label="Switch camera"><Icon d={I.flip} /></button>
        </div>
      </div>
    </div>
  );
}

/* ---------- one message ---------- */
function Message({ m, last, busy, onRegenerate, onEdit, onSpeak, speaking }) {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.text);
  const copy = () => navigator.clipboard?.writeText(m.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  if (m.role === "user") {
    return (
      <div className="sc-msg sc-msg--user">
        <div className="sc-msg__userwrap">
          {!!m.images?.length && <div className="sc-msg__imgs">{m.images.map((u, i) => <a key={i} href={u} target="_blank" rel="noreferrer"><img src={u} alt={"Photo " + (i + 1)} /></a>)}</div>}
          {!!m.files?.length && <div className="sc-msg__files">{m.files.map((f, i) => <span key={i} className="sc-chip"><Icon d={I.file} size={14} />{f.name}</span>)}</div>}
          {editing ? (
            <div className="sc-edit">
              <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(10, draft.split("\n").length + 1)} autoFocus />
              <div className="sc-edit__bar">
                <button type="button" className="sc-btn" onClick={() => { setEditing(false); setDraft(m.text); }}>Cancel</button>
                <button type="button" className="sc-btn sc-btn--primary" disabled={!draft.trim()} onClick={() => { setEditing(false); onEdit(m.id, draft.trim()); }}>Send</button>
              </div>
            </div>
          ) : m.text ? <div className="sc-bubble">{m.text}</div> : null}
          {!editing && !busy && (
            <div className="sc-actions sc-actions--user">
              <button type="button" className="sc-act" onClick={copy} title="Copy"><Icon d={copied ? I.check : I.copy} size={15} /></button>
              <button type="button" className="sc-act" onClick={() => setEditing(true)} title="Edit"><Icon d={I.edit} size={15} /></button>
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="sc-msg sc-msg--bot">
      <div className="sc-avatar" aria-hidden="true">S</div>
      <div className="sc-msg__body">
        {m.error ? <div className="sc-error">{m.error}</div>
          : m.text ? <Markdown text={m.text} />
            : <div className="sc-typing" aria-label={m.status || "Thinking"}><span /><span /><span />{m.status && <em className="sc-typing__status">{m.status}</em>}</div>}
        {m.pending && m.text && <span className="sc-cursor" aria-hidden="true" />}
        {!m.pending && (
          <div className="sc-actions">
            {m.text && <button type="button" className="sc-act" onClick={copy} title="Copy"><Icon d={copied ? I.check : I.copy} size={15} /></button>}
            {m.text && <button type="button" className={"sc-act" + (speaking ? " is-on" : "")} onClick={() => onSpeak(m)} title={speaking ? "Stop reading" : "Read aloud"}><Icon d={speaking ? I.stop : I.speaker} size={15} /></button>}
            {last && !busy && <button type="button" className="sc-act" onClick={onRegenerate} title="Regenerate"><Icon d={I.redo} size={15} /></button>}
            {m.model && <span className="sc-model-tag" title={m.note || ""}>{m.model}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- hands-free Talk mode ---------- */
function TalkOverlay({ talk, level, onTap, onEnd, onStart }) {
  const label = { idle: "Tap to start talking", starting: "Starting the mic…", listening: "Listening…", transcribing: "Got it…", thinking: "Thinking…", speaking: "Speaking — tap to interrupt" }[talk.state] || "";
  const scale = talk.state === "listening" ? 1 + level * 0.5 : talk.state === "speaking" ? 1.08 : 1;
  return (
    <div className="sc-talk" role="dialog" aria-modal="true" aria-label="Talk mode">
      <div className="sc-talk__top"><span>Talk mode</span><span className="sc-talk__sub">Hands-free: speak, it answers aloud, then listens again.</span></div>
      <button type="button" className={"sc-orb sc-orb--" + talk.state} style={{ transform: `scale(${scale})` }} onClick={talk.state === "idle" ? onStart : onTap} aria-label={label} />
      <p className="sc-talk__label" aria-live="polite">{label}</p>
      {talk.heard && <p className="sc-talk__heard">“{talk.heard}”</p>}
      {talk.error && <p className="sc-talk__err">{talk.error}</p>}
      <button type="button" className="sc-btn sc-talk__end" onClick={onEnd}><Icon d={I.x} size={16} /> End</button>
    </div>
  );
}

export default function ChatPage({ standalone = false }) {
  const [settings, setSettings] = useState(null);
  const [authError, setAuthError] = useState("");
  const [models, setModels] = useState([]);
  const [model, setModel] = useState(() => { try { return localStorage.getItem("sc_model") || ""; } catch (e) { return ""; } });
  const [chats, setChats] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [draft, setDraft] = useState("");
  const [attach, setAttach] = useState([]);
  const [busy, setBusy] = useState(false);
  const [side, setSide] = useState(() => typeof window !== "undefined" && window.innerWidth > 900);
  const [showSettings, setShowSettings] = useState(false);
  const [camera, setCamera] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [talk, setTalk] = useState(null);
  const [level, setLevel] = useState(0);
  const [speakingId, setSpeakingId] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [notice, setNotice] = useState("");
  const [install, setInstall] = useState(() => installEvent);

  const chatsRef = useRef(chats); chatsRef.current = chats;
  const activeRef = useRef(activeId); activeRef.current = activeId;
  const abortRef = useRef(null);
  const speakerRef = useRef(null);
  const talkRef = useRef(null);
  const dictateRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const fileRef = useRef(null);
  const captureRef = useRef(null);
  const stick = useRef(true);

  const active = chats.find((c) => c.id === activeId) || null;
  const messages = useMemo(() => active?.messages || [], [active]);
  const currentModel = model || settings?.defaultModel || "";

  /* ---------- load ---------- */
  const refreshSettings = useCallback(() => chatApi.settings().then((s) => {
    setSettings(s); setAuthError("");
    if (s.hasKey) chatApi.models().then((m) => setModels(m.models || [])).catch(() => setModels([s.defaultModel]));
    return s;
  }).catch((e) => setAuthError(e?.response?.status === 401 ? "signin" : errText(e))), []);
  useEffect(() => { refreshSettings(); }, [refreshSettings]);
  useEffect(() => {
    loadChats().then((list) => {
      setChats(list);
      const q = new URLSearchParams(window.location.search);
      if (!q.get("new") && list[0]) setActiveId(list[0].id);
      if (q.get("talk")) setTalk({ state: "idle" });
    });
  }, []);
  useEffect(() => { const f = (e) => setInstall(e); installWatchers.add(f); return () => installWatchers.delete(f); }, []);
  useEffect(() => { try { if (model) localStorage.setItem("sc_model", model); } catch (e) { /* private mode */ } }, [model]);
  useEffect(() => { if (models.length && model && !models.includes(model)) setModel(""); }, [models, model]);

  /* The installed app (/chat-app) has its own manifest, title and colour, like the Leads app. */
  useEffect(() => {
    if (!standalone) return undefined;
    const link = document.head.querySelector('link[rel="manifest"]');
    const prev = link?.getAttribute("href"), prevTitle = document.title;
    link?.setAttribute("href", "/chat-app.webmanifest");
    document.title = "Stashr Chat";
    document.body.classList.add("sc-standalone-body");
    return () => { if (link && prev) link.setAttribute("href", prev); document.title = prevTitle; document.body.classList.remove("sc-standalone-body"); };
  }, [standalone]);

  /* Stick to the bottom while an answer streams, unless the reader scrolled up. */
  useEffect(() => { const el = listRef.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [messages]);
  const onScroll = () => { const el = listRef.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; };

  /* ---------- chats ---------- */
  const updateChat = useCallback((id, fn, persist = false) => {
    setChats((list) => {
      const next = list.map((c) => (c.id === id ? fn(c) : c));
      if (persist) { const c = next.find((x) => x.id === id); if (c) saveChat(c).catch(() => {}); }
      return next;
    });
  }, []);
  const newChat = () => { stopAll(); setActiveId(null); setDraft(""); setAttach([]); if (window.innerWidth <= 900) setSide(false); setTimeout(() => inputRef.current?.focus(), 0); };
  const openChat = (id) => { stopAll(); setActiveId(id); if (window.innerWidth <= 900) setSide(false); };
  const removeChat = async (id) => {
    if (!window.confirm("Delete this chat?")) return;
    await deleteChat(id).catch(() => {});
    setChats((l) => l.filter((c) => c.id !== id));
    if (activeRef.current === id) setActiveId(null);
  };
  const renameChat = (id, title) => { setRenaming(null); if (title.trim()) updateChat(id, (c) => ({ ...c, title: title.trim().slice(0, 80) }), true); };

  /* ---------- answering ---------- */
  const stopSpeaking = () => { speakerRef.current?.stop(); speakerRef.current = null; setSpeakingId(null); };
  function stopAll() { abortRef.current?.abort(); stopSpeaking(); }

  /* Streams an answer into message `botId`. With speak, reads it aloud and resolves once it has been read (or interrupted). */
  const answer = useCallback(async (chatId, history, botId, { speak = false, onSpeaking } = {}) => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    stick.current = true;
    let speaker = null, spoken = null;
    if (speak) {
      spoken = new Promise((resolve) => {
        speaker = new Speaker({ mode: settings?.voice === "provider" && settings?.canSpeak ? "provider" : "browser", onIdle: resolve, onStart: onSpeaking });
        speakerRef.current = { stop: () => { speaker.stop(); resolve(); } };
      });
      setSpeakingId(botId);
    }
    let text = "", raf = 0;
    const flush = () => { raf = 0; updateChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === botId ? { ...m, text } : m)) })); };
    try {
      const res = await chatApi.stream({ model: currentModel || undefined, messages: toApi(history) }, ctrl.signal);
      const used = res.headers.get("X-Chat-Model") || currentModel;
      updateChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === botId ? { ...m, model: used } : m)) }));
      text = await readStream(res, (t) => { text = t; if (t) speaker?.feed(t); if (!raf) raf = requestAnimationFrame(flush); }, (meta) => {
        if (meta.replace && speaker) speaker.restart();
        updateChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === botId ? { ...m,
          ...(meta.note ? { note: meta.note } : {}),
          ...(meta.label ? { model: meta.label } : meta.by || meta.model ? { model: "Groq" } : {}),
          ...("status" in meta ? { status: meta.status } : {}) } : m)) }));
      });
      cancelAnimationFrame(raf);
      updateChat(chatId, (c) => ({ ...c, updatedAt: Date.now(), messages: c.messages.map((m) => (m.id === botId ? { ...m, text, pending: false, status: "" } : m)) }), true);
      speaker?.end(text);
    } catch (e) {
      cancelAnimationFrame(raf);
      const stopped = e.name === "AbortError";
      updateChat(chatId, (c) => ({ ...c, updatedAt: Date.now(), messages: c.messages.map((m) => (m.id === botId ? { ...m, text, pending: false, status: "", error: stopped ? (text ? "" : "Stopped.") : errText(e) } : m)) }), true);
      speaker?.stop(); speakerRef.current?.stop?.();
      if (!stopped && /sign-in expired/.test(e.message || "")) setAuthError("signin");
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setBusy(false);
    }
    if (spoken) { await spoken; setSpeakingId((id) => (id === botId ? null : id)); speakerRef.current = null; }
    return text;
  }, [currentModel, settings, updateChat]);

  /* Sends a user message (from the composer or from Talk mode) and waits for the answer. */
  const send = useCallback(async (text, opts = {}) => {
    const body = String(text ?? "").trim();
    const files = opts.attachments || [];
    if (!body && !files.length) return "";
    if (!settings?.hasKey) { if (!settings?.guest) setShowSettings(true); return ""; }
    stopSpeaking();
    let chatId = activeRef.current;
    const now = Date.now();
    if (!chatId || !chatsRef.current.find((c) => c.id === chatId)) {
      chatId = newId();
      const c = { id: chatId, title: titleFrom(body || files[0]?.name), createdAt: now, updatedAt: now, messages: [] };
      setChats((l) => [c, ...l]);
      chatsRef.current = [c, ...chatsRef.current];
      setActiveId(chatId); activeRef.current = chatId;
    }
    const user = { id: newId(), role: "user", text: body, images: files.filter((a) => a.kind === "image").map((a) => a.url), files: files.filter((a) => a.kind === "file").map((a) => ({ name: a.name, text: a.text })) };
    const bot = { id: newId(), role: "assistant", text: "", pending: true };
    const prior = chatsRef.current.find((c) => c.id === chatId)?.messages || [];
    const history = [...prior, user];
    updateChat(chatId, (c) => ({ ...c, updatedAt: now, title: c.messages.length ? c.title : titleFrom(body || files[0]?.name), messages: [...c.messages, user, bot] }), true);
    // keep the list in recency order
    setChats((l) => { const c = l.find((x) => x.id === chatId); return c ? [c, ...l.filter((x) => x.id !== chatId)] : l; });
    return answer(chatId, history, bot.id, opts);
  }, [answer, settings, updateChat]);

  const submit = (e) => {
    e?.preventDefault();
    if (busy) return;
    const t = draft, a = attach;
    if (!t.trim() && !a.length) return;
    setDraft(""); setAttach([]);
    send(t, { attachments: a });
  };
  const regenerate = () => {
    const c = active; if (!c || busy) return;
    const lastUser = c.messages.map((m) => m.role).lastIndexOf("user");
    if (lastUser < 0) return;
    const history = c.messages.slice(0, lastUser + 1);
    const bot = { id: newId(), role: "assistant", text: "", pending: true };
    updateChat(c.id, (x) => ({ ...x, messages: [...history, bot] }), true);
    answer(c.id, history, bot.id);
  };
  const editAndResend = (msgId, text) => {
    const c = active; if (!c || busy) return;
    const i = c.messages.findIndex((m) => m.id === msgId);
    if (i < 0) return;
    const user = { ...c.messages[i], text };
    const history = [...c.messages.slice(0, i), user];
    const bot = { id: newId(), role: "assistant", text: "", pending: true };
    updateChat(c.id, (x) => ({ ...x, messages: [...history, bot] }), true);
    answer(c.id, history, bot.id);
  };
  const readAloud = (m) => {
    if (speakingId === m.id) return stopSpeaking();
    stopSpeaking();
    const sp = new Speaker({ mode: settings?.voice === "provider" && settings?.canSpeak ? "provider" : "browser", onIdle: () => setSpeakingId((id) => (id === m.id ? null : id)) });
    speakerRef.current = sp;
    setSpeakingId(m.id);
    sp.end(m.text);
  };

  /* ---------- attachments ---------- */
  const addFiles = async (fileList) => {
    const out = [];
    for (const f of Array.from(fileList || [])) {
      try {
        if (f.type.startsWith("image/")) out.push({ id: newId(), kind: "image", name: f.name, url: await shrinkImage(await readAs(f, "readAsDataURL")) });
        else if (f.type.startsWith("text/") || TEXT_EXT.test(f.name) || f.type === "application/json") {
          if (f.size > 300 * 1024) { setNotice(`${f.name} is too big (300 KB of text at most).`); continue; }
          out.push({ id: newId(), kind: "file", name: f.name, text: await readAs(f, "readAsText") });
        } else setNotice(`${f.name}: only photos and text/code files can be attached.`);
      } catch (e) { setNotice(errText(e)); }
    }
    setAttach((a) => [...a, ...out].slice(0, 10));
  };
  const onPaste = (e) => { const files = [...(e.clipboardData?.files || [])]; if (files.length) { e.preventDefault(); addFiles(files); } };
  const onDrop = (e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer?.files); };
  const openCamera = () => { if (navigator.mediaDevices?.getUserMedia) setCamera(true); else captureRef.current?.click(); };
  useEffect(() => { if (!notice) return undefined; const t = setTimeout(() => setNotice(""), 5000); return () => clearTimeout(t); }, [notice]);

  /* ---------- dictation (mic button) ---------- */
  const useWhisper = Boolean(settings?.canTranscribe && canRecord);
  const dictate = async () => {
    if (dictating) { dictateRef.current?.abort(); return; }   // second tap: done talking
    if (!settings?.hasKey) { if (!settings?.guest) setShowSettings(true); return; }
    const stop = new AbortController();
    dictateRef.current = stop;
    setDictating(true);
    const base = draft ? draft.replace(/\s*$/, " ") : "";
    let stream;
    try {
      if (useWhisper) {
        stream = await openMic();
        const rec = await recordUtterance(stream, { stop: stop.signal, onLevel: setLevel, silenceMs: 1800, startTimeoutMs: 15000 });
        if (rec) { setDraft(base + "…"); const t = await transcribe(rec); setDraft(base + t); }
      } else {
        const t = await listenBrowser({ signal: stop.signal, onInterim: (x) => setDraft(base + x) });
        setDraft(base + t);
      }
    } catch (e) { setNotice(e.name === "NotAllowedError" ? "Microphone permission was refused." : errText(e)); setDraft((d) => d.replace(/…$/, "")); }
    stream?.getTracks().forEach((t) => t.stop());
    setDictating(false); setLevel(0);
    inputRef.current?.focus();
  };

  /* ---------- Talk mode loop ---------- */
  const startTalk = async () => {
    if (!settings?.hasKey) { setTalk(null); if (!settings?.guest) setShowSettings(true); return; }
    if (!useWhisper && !Recognition) { setTalk({ state: "idle", error: "This browser cannot listen. Use Chrome or Edge, or set OpenAI or Groq (they have speech-to-text) in Settings." }); return; }
    const ctrl = new AbortController();
    talkRef.current = ctrl;
    setTalk({ state: "starting" });
    let stream = null;
    try {
      if (useWhisper) stream = await openMic();
      while (!ctrl.signal.aborted) {
        setTalk((t) => ({ ...t, state: "listening", error: "" }));
        let text = "";
        if (useWhisper) {
          const rec = await recordUtterance(stream, { signal: ctrl.signal, onLevel: setLevel });
          if (ctrl.signal.aborted) break;
          if (!rec) continue;
          setTalk((t) => ({ ...t, state: "transcribing" }));
          text = await transcribe(rec).catch((e) => { setTalk((t) => ({ ...t, error: errText(e) })); return ""; });
        } else {
          text = await listenBrowser({ signal: ctrl.signal, onInterim: (x) => setTalk((t) => ({ ...t, heard: x })) });
        }
        if (ctrl.signal.aborted) break;
        if (!text) { await new Promise((r) => setTimeout(r, 250)); continue; }
        setTalk((t) => ({ ...t, state: "thinking", heard: text }));
        await send(text, { speak: true, onSpeaking: () => setTalk((t) => (t ? { ...t, state: "speaking" } : t)) });
      }
    } catch (e) {
      setTalk({ state: "idle", error: e.name === "NotAllowedError" ? "Microphone permission was refused. Allow the mic for this site." : errText(e) });
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
      setLevel(0);
    }
  };
  const endTalk = () => { talkRef.current?.abort(); talkRef.current = null; stopAll(); setTalk(null); };
  const tapOrb = () => { if (talk?.state === "speaking" || talk?.state === "thinking") { abortRef.current?.abort(); speakerRef.current?.stop(); } };
  useEffect(() => () => { talkRef.current?.abort(); abortRef.current?.abort(); speakerRef.current?.stop(); }, []);

  /* ---------- keyboard ---------- */
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "o") { e.preventDefault(); newChat(); }
      if (e.key === "Escape" && busy) abortRef.current?.abort();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => { const el = inputRef.current; if (el) { el.style.height = "auto"; el.style.height = Math.min(220, el.scrollHeight) + "px"; } }, [draft]);

  const doInstall = async () => {
    if (install) { install.prompt(); const r = await install.userChoice.catch(() => null); if (r?.outcome === "accepted") setInstall(null); return; }
    if (!standalone) { window.location.href = "/chat-app?install=1"; return; }
    setNotice(/iPhone|iPad/.test(navigator.userAgent) ? "On iPhone: tap Share, then “Add to Home Screen”." : "Use the browser menu → “Install Stashr Chat” (or “Add to Home screen”).");
  };

  /* ---------- render ---------- */
  if (authError === "signin") {
    return (
      <div className={"sc" + (standalone ? " sc--standalone" : "")}>
        <div className="sc-center"><div className="sc-card">
          <h2>Sign in to Stashr</h2>
          <p className="sc-set__muted">Stashr Chat uses the API key saved in your Stashr account.</p>
          <a className="sc-btn sc-btn--primary" href={"/signin"}>Sign in</a>
        </div></div>
      </div>
    );
  }

  const lastBot = messages.length && messages[messages.length - 1].role === "assistant" ? messages[messages.length - 1].id : null;
  const hasPhoto = attach.some((a) => a.kind === "image");

  return (
    <div className={"sc" + (standalone ? " sc--standalone" : "") + (side ? " sc--side" : "")} onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }} onDrop={onDrop}>
      {/* sidebar */}
      <aside className="sc-side" aria-label="Chats">
        <div className="sc-side__top">
          {standalone && <span className="sc-brand"><img src="/icons/icon-64.png" alt="" width="22" height="22" /> Stashr Chat</span>}
          <button type="button" className="sc-iconbtn sc-side__close" onClick={() => setSide(false)} aria-label="Close sidebar"><Icon d={I.x} /></button>
        </div>
        <button type="button" className="sc-newchat" onClick={newChat}><Icon d={I.edit} size={16} /> New chat</button>
        <nav className="sc-side__list">
          {!chats.length && <p className="sc-side__empty">Your chats appear here. They are kept on this device.</p>}
          {groupChats(chats).map(([label, list]) => (
            <div key={label} className="sc-side__group">
              <div className="sc-side__label">{label}</div>
              {list.map((c) => (
                <div key={c.id} className={"sc-item" + (c.id === activeId ? " is-active" : "")}>
                  {renaming === c.id ? (
                    <input className="sc-item__rename" defaultValue={c.title} autoFocus onBlur={(e) => renameChat(c.id, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setRenaming(null); }} aria-label="Chat name" />
                  ) : (
                    <button type="button" className="sc-item__title" onClick={() => openChat(c.id)} onDoubleClick={() => setRenaming(c.id)} title={c.title}>{c.title}</button>
                  )}
                  <span className="sc-item__acts">
                    <button type="button" className="sc-act" onClick={() => setRenaming(c.id)} title="Rename" aria-label={"Rename " + c.title}><Icon d={I.edit} size={14} /></button>
                    <button type="button" className="sc-act" onClick={() => removeChat(c.id)} title="Delete" aria-label={"Delete " + c.title}><Icon d={I.trash} size={14} /></button>
                  </span>
                </div>
              ))}
            </div>
          ))}
        </nav>
        <div className="sc-side__bottom">
          {!isInstalled() && <button type="button" className="sc-sidebtn" onClick={doInstall}><Icon d={I.download} size={16} /> Install app</button>}
          {settings?.guest
            ? <a className="sc-sidebtn" href="/signin"><Icon d={I.gear} size={16} /> Sign in for your own key</a>
            : <button type="button" className="sc-sidebtn" onClick={() => setShowSettings(true)}><Icon d={I.gear} size={16} /> API key &amp; settings</button>}
          {standalone && <a className="sc-sidebtn" href="/dashboard" target="_blank" rel="noreferrer">Open Stashr</a>}
        </div>
      </aside>
      {side && <div className="sc-scrim" onClick={() => setSide(false)} aria-hidden="true" />}

      {/* main */}
      <section className="sc-main">
        <header className="sc-top">
          {!side && <button type="button" className="sc-iconbtn" onClick={() => setSide(true)} aria-label="Open sidebar"><Icon d={I.menu} /></button>}
          <label className="sc-modelpick">
            <span className="sr-only">Model</span>
            <select value={currentModel} onChange={(e) => setModel(e.target.value)} disabled={!settings?.hasKey}>
              {[...new Set([currentModel, ...models].filter(Boolean))].map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <span className="sc-top__spacer" />
          <button type="button" className="sc-iconbtn" onClick={newChat} aria-label="New chat" title="New chat (Ctrl+Shift+O)"><Icon d={I.plus} /></button>
          <button type="button" className="sc-talkbtn" onClick={() => setTalk({ state: "idle" })} title="Hands-free Talk mode"><Icon d={I.wave} size={16} /> Talk</button>
          {standalone && <ThemeToggle />}
        </header>

        <div className="sc-list" ref={listRef} onScroll={onScroll}>
          {settings?.guest && !settings.hasKey ? (
            <div className="sc-center"><div className="sc-card">
              <h2>The open chat is not set up yet</h2>
              <p className="sc-set__muted">Sign in to Stashr and chat on your own Stashr AI key.</p>
              <a className="sc-btn sc-btn--primary" href="/signin">Sign in</a>
            </div></div>
          ) : settings && !settings.hasKey ? (
            <div className="sc-center"><div className="sc-card">
              <h2>Add your Stashr AI key</h2>
              <p className="sc-set__muted">Chat runs on your own Stashr AI gateway key (sk-stashr_…).</p>
              <ChatSettingsPanel compact onSaved={() => refreshSettings()} />
            </div></div>
          ) : !messages.length ? (
            <div className="sc-hello">
              <h1>What can I help with?</h1>
              <div className="sc-suggest">
                {SUGGESTIONS.map((s) => <button key={s} type="button" onClick={() => send(s)}>{s}</button>)}
              </div>
            </div>
          ) : (
            <div className="sc-thread">
              {messages.map((m) => (
                <Message key={m.id} m={m} last={m.id === lastBot} busy={busy} onRegenerate={regenerate} onEdit={editAndResend} onSpeak={readAloud} speaking={speakingId === m.id} />
              ))}
            </div>
          )}
        </div>

        <form className={"sc-composer" + (dragOver ? " is-drop" : "")} onSubmit={submit}>
          {!!attach.length && (
            <div className="sc-attach">
              {attach.map((a) => (
                <span key={a.id} className={"sc-attach__item" + (a.kind === "image" ? " is-img" : "")}>
                  {a.kind === "image" ? <img src={a.url} alt={a.name || "photo"} /> : <span className="sc-chip"><Icon d={I.file} size={14} />{a.name}</span>}
                  <button type="button" onClick={() => setAttach((l) => l.filter((x) => x.id !== a.id))} aria-label="Remove attachment"><Icon d={I.x} size={12} /></button>
                </span>
              ))}
            </div>
          )}
          <div className="sc-composer__row">
            <button type="button" className="sc-iconbtn" onClick={() => fileRef.current?.click()} title="Attach photos or files" aria-label="Attach photos or files"><Icon d={I.clip} /></button>
            <button type="button" className="sc-iconbtn" onClick={openCamera} title="Take a photo" aria-label="Take a photo"><Icon d={I.camera} /></button>
            <textarea
              ref={inputRef} rows={1} value={draft} placeholder={dictating ? "Listening… tap the mic when done" : "Message Stashr Chat"} aria-label="Message"
              onChange={(e) => setDraft(e.target.value)} onPaste={onPaste}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
            />
            <button type="button" className={"sc-iconbtn" + (dictating ? " is-rec" : "")} onClick={dictate} title={dictating ? "Done" : "Dictate"} aria-label={dictating ? "Stop dictation" : "Dictate"} style={dictating ? { boxShadow: `0 0 0 ${2 + level * 8}px rgba(var(--danger-rgb, 220, 70, 70), .25)` } : undefined}><Icon d={I.mic} /></button>
            {busy
              ? <button type="button" className="sc-send is-stop" onClick={() => abortRef.current?.abort()} aria-label="Stop answering"><Icon d={I.stop} /></button>
              : <button type="submit" className="sc-send" disabled={!draft.trim() && !attach.length} aria-label="Send"><Icon d={I.send} /></button>}
          </div>
          <input ref={fileRef} type="file" hidden multiple accept="image/*,text/*,.md,.csv,.json,.js,.jsx,.ts,.tsx,.py,.java,.c,.cpp,.go,.rs,.html,.css,.xml,.yml,.yaml,.log,.sql,.sh" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
          <input ref={captureRef} type="file" hidden accept="image/*" capture="environment" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
        </form>
        <p className="sc-foot">{notice || (hasPhoto ? "Stashr reads the photo first, then answers." : (settings?.guest ? "Open chat, no sign-in. " : "") + "Answers can be wrong. Chats are saved on this device.")}</p>
      </section>

      {camera && <CameraModal onClose={() => setCamera(false)} onShot={async (url) => { setCamera(false); const small = await shrinkImage(url).catch(() => url); setAttach((a) => [...a, { id: newId(), kind: "image", name: "camera.jpg", url: small }]); }} />}
      {showSettings && (
        <div className="sc-modal" role="dialog" aria-modal="true" aria-label="Chat settings" onClick={() => setShowSettings(false)}>
          <div className="sc-card sc-card--modal" onClick={(e) => e.stopPropagation()}>
            <div className="sc-card__head"><h2>API key &amp; settings</h2><button type="button" className="sc-iconbtn" onClick={() => setShowSettings(false)} aria-label="Close"><Icon d={I.x} /></button></div>
            <ChatSettingsPanel onSaved={() => refreshSettings()} />
          </div>
        </div>
      )}
      {talk && <TalkOverlay talk={talk} level={level} onStart={startTalk} onTap={tapOrb} onEnd={endTalk} />}
    </div>
  );
}

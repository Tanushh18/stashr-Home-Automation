import { streamJarvisTalk, speakJarvis, getJarvisVoices } from "../../api/client";
import { makeSplitter } from "../../lib/talkSentences";
import { Recognition, canSpeak } from "./jarvisSpeech";

/**
 * Jarvis talk mode, like a voice chat: tap once, then it listens, answers out loud sentence by sentence while the answer is still
 * being written, and listens again. Talking while it speaks interrupts it (barge-in; the browser's echo cancellation keeps its own
 * voice from counting). Speech to text is the browser's (Chrome / Edge); the voice is the owner's own (Piper on the server) when it
 * is trained, else the browser's.
 *
 * createTalk(hooks) -> { start(), stop(), interrupt(), send(text), setLang(l) }
 * hooks: onState("idle"|"listening"|"thinking"|"speaking"), onLevel(0..1), onHeard(text, final), onPiece(text), onDone(doneLine),
 *        onError(message)
 */
export function createTalk(hooks = {}) {
  const h = { onState() {}, onLevel() {}, onHeard() {}, onAsk() {}, onPiece() {}, onDone() {}, onError() {}, ...hooks };
  let lang = "hi-IN";
  let active = false, state = "idle";
  let rec = null, stream = null, ctx = null, analyser = null, raf = 0;
  let abort = null, audio = null;
  let queue = [], speaking = false, replyDone = true;
  let ownVoice = true;                       // the server makes the voice (checked at start)
  let floor = 0.01, loudSince = 0;
  let empties = 0;
  let muted = false;
  let asking = false;
  const later = [];                         // questions typed while one is being answered: asked in order, one at a time

  const set = (s) => { state = s; h.onState(s); };

  /** The server speaks (a natural voice) unless the owner picked "the device's own voice". Checked once per start. */
  async function checkVoice() {
    try { ownVoice = (await getJarvisVoices()).chosen !== "device"; } catch { ownVoice = true; }
    return ownVoice;
  }

  /* ── microphone level: the orb, the noise floor, and barge-in ── */
  async function openMic() {
    if (stream) return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (!analyser) return;
      analyser.getFloatTimeDomainData(data);
      let sum = 0; for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / data.length);
      h.onLevel(Math.min(1, rms * 8));
      if (state === "listening") floor = floor * 0.98 + rms * 0.02;               // the room's quiet level
      if (state === "speaking") {
        // Barge-in: clearly louder than the room for 600 ms while Jarvis talks (a TV or a cough in the room no longer cuts it off).
        const loud = rms > Math.max(0.07, floor * 6);
        if (loud) { if (!loudSince) loudSince = performance.now(); else if (performance.now() - loudSince > 600) { loudSince = 0; interrupt(); } }
        else loudSince = 0;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function closeMic() {
    cancelAnimationFrame(raf);
    stream?.getTracks().forEach((t) => t.stop());
    ctx?.close?.();
    stream = ctx = analyser = null;
  }

  /* ── listening ── */
  function listen() {
    if (!active) return;
    if (!Recognition) { h.onError("This browser cannot listen. Use Chrome or Edge, or type."); set("idle"); return; }
    stopRec();
    set("listening");
    const r = new Recognition();
    rec = r;
    r.lang = lang;
    r.interimResults = true;
    r.continuous = false;                     // the recognizer ends the turn when you stop speaking
    r.maxAlternatives = 3;                    // the other guesses go to the server: a clear rule in one of them wins
    let finalText = "", alts = [];
    r.onresult = (e) => {
      const said = Array.from(e.results).map((x) => x[0].transcript).join(" ");
      if (e.results[e.results.length - 1].isFinal) {
        finalText = said;
        alts = e.results.length === 1 ? Array.from(e.results[0]).slice(1).map((a) => a.transcript.trim()).filter(Boolean) : [];
      }
      h.onHeard(said, false);
    };
    r.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { h.onError("Allow the microphone for this site to talk to Jarvis."); stop(); } };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      if (!active) return;
      const t = finalText.trim();
      if (t) { empties = 0; h.onHeard(t, true); ask(t, alts); }
      // Silence: one more listen, then the microphone closes by itself (it no longer stays open for half a minute).
      else if (++empties < 2) setTimeout(listen, 150);
      else { set("idle"); active = false; closeMic(); h.onError("Microphone off. Tap the orb to talk again."); }
    };
    try { r.start(); } catch { setTimeout(listen, 300); }
  }

  function stopRec() { if (rec) { const r = rec; rec = null; try { r.abort(); } catch { /* already stopped */ } } }

  /* ── answering ── */
  async function ask(text, alts = []) {
    if (asking) { later.push(text); return; }
    asking = true;
    h.onAsk(text);
    set("thinking");
    abort = new AbortController();
    replyDone = false;
    let streamed = false;
    const split = makeSplitter((s) => enqueue(s));
    try {
      const done = await streamJarvisTalk(text, (line) => {
        if (line.t === "text") { streamed = true; h.onPiece(line.text); split.push(line.text); }
      }, abort.signal, alts);
      if (done && !streamed) {
        h.onPiece(done.reply || "");
        // A private answer (mail) is spoken by a voice on Stashr's own server, never sent to Microsoft.
        if (done.private) { const pv = makeSplitter((s) => enqueue(s, true)); pv.push(done.reply || ""); pv.flush(); }
        else split.push(done.reply || "");
      }
      split.flush();
      h.onDone(done || {});
    } catch (e) {
      if (e.name === "AbortError") return;
      const msg = !e.status || (e.status >= 502 && e.status <= 504) ? "Stashr's server is restarting. Ask me again in a minute." : (e.message || "Jarvis could not do that.");
      h.onDone({ reply: msg, error: true });
      enqueue(msg);
    } finally {
      replyDone = true;
      asking = false;
      if (later.length) ask(later.shift());
      else if (!speaking && !queue.length) { if (active) listen(); else set("idle"); }
    }
  }

  /* ── speaking: one sentence after another, the next one's audio fetched while this one plays ── */
  function enqueue(sentence, priv = false) {
    if (muted) return;
    const item = { text: sentence, audio: null };
    if (ownVoice) item.audio = speakJarvis(sentence, { private: priv }).catch(() => null);
    queue.push(item);
    if (!speaking) playNext();
  }

  async function playNext() {
    const item = queue.shift();
    if (!item) { speaking = false; if (replyDone && !asking) { if (active) listen(); else set("idle"); } return; }
    speaking = true;
    set("speaking");
    const wav = item.audio ? await item.audio : null;
    if (!speaking) return;                                   // interrupted while the audio was coming
    if (wav) {
      const url = URL.createObjectURL(wav);
      audio = new Audio(url);
      audio.onended = audio.onerror = () => { URL.revokeObjectURL(url); audio = null; playNext(); };
      audio.play().catch(() => { audio = null; playNext(); });
    } else if (canSpeak) {
      const u = new SpeechSynthesisUtterance(item.text);
      u.lang = lang;
      u.rate = 1.05;
      u.onend = u.onerror = () => playNext();
      window.speechSynthesis.speak(u);
    } else playNext();
  }

  function hush() {
    queue = [];
    speaking = false;
    if (audio) { audio.pause(); audio = null; }
    if (canSpeak) window.speechSynthesis.cancel();
  }

  /** Stop talking (and stop waiting for the answer) and listen at once. */
  function interrupt() {
    abort?.abort();
    later.length = 0;
    asking = false;
    replyDone = true;
    hush();
    if (active) listen();
  }

  async function start() {
    if (active) return;
    active = true;
    empties = 0;
    await checkVoice();
    try { await openMic(); } catch { /* the level meter and barge-in are optional; listening may still work */ }
    listen();
  }

  function stop() {
    active = false;
    later.length = 0;
    asking = false;
    abort?.abort();
    stopRec();
    hush();
    closeMic();
    h.onLevel(0);
    set("idle");
  }

  /** A typed question in talk mode: answered out loud the same way. */
  function send(text) {
    if (!text.trim()) return;
    if (!active) { checkVoice().then(() => ask(text.trim())); return; }      // typed, not in voice mode: answer, then stay quiet
    stopRec(); if (!asking) hush(); ask(text.trim());
  }

  return { start, stop, interrupt, send, setLang: (l) => { lang = l; }, setMuted: (m) => { muted = m; if (m) hush(); }, get state() { return state; }, get active() { return active; } };
}

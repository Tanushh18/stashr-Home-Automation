/*
 * Voice for Stashr Chat.
 *  - recordUtterance: records from the mic and stops by itself after you stop talking (simple voice-activity detection).
 *  - listenBrowser:   the browser's own speech recognition, used when the provider has no speech-to-text.
 *  - Speaker:         reads an answer aloud sentence by sentence while it is still streaming (browser voice or the
 *                     provider's text-to-speech), and says when it is done.
 */
import { chatApi } from "../../api/client";
import { speakable } from "./markdownParse";

export const Recognition = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
export const canRecord = typeof window !== "undefined" && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && typeof window.MediaRecorder !== "undefined";
export const canSynth = typeof window !== "undefined" && "speechSynthesis" in window;

const pickMime = () => {
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) if (window.MediaRecorder.isTypeSupported?.(m)) return m;
  return "";
};

export const openMic = () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });

/*
 * Resolves { blob, mime } once speech was heard and then ~silenceMs of quiet followed, or null when nothing was said
 * within startTimeoutMs, or on abort. Aborting `stop` ends it early and keeps the recording. `onLevel(0..1)` drives the animated orb.
 */
export function recordUtterance(stream, { signal, stop, onLevel, silenceMs = 1300, startTimeoutMs = 10000, maxMs = 45000, onSpeech } = {}) {
  return new Promise((resolve) => {
    const mime = pickMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    const t0 = Date.now();
    let floor = 0.01, floorN = 0, spoke = false, lastLoud = 0, done = false;

    const finish = (keep) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      signal?.removeEventListener?.("abort", onAbort);
      rec.onstop = () => {
        ctx.close().catch(() => {});
        onLevel?.(0);
        resolve(keep && chunks.length ? { blob: new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" }), mime: (rec.mimeType || mime || "audio/webm") } : null);
      };
      try { rec.state !== "inactive" ? rec.stop() : rec.onstop(); } catch (e) { rec.onstop(); }
    };
    const onAbort = () => finish(false);
    signal?.addEventListener?.("abort", onAbort);
    stop?.addEventListener?.("abort", () => finish(true));   // "done talking" button: keep what was said

    const timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      const now = Date.now();
      if (now - t0 < 350) { floor = (floor * floorN + rms) / ++floorN; return; }   // learn the room's noise first
      const threshold = Math.max(0.012, floor * 2.8);
      onLevel?.(Math.min(1, rms / (threshold * 4)));
      if (rms > threshold) { if (!spoke) onSpeech?.(); spoke = true; lastLoud = now; }
      else if (!spoke) floor = floor * 0.98 + rms * 0.02;
      if (spoke && now - lastLoud > silenceMs) finish(true);
      else if (!spoke && now - t0 > startTimeoutMs) finish(false);
      else if (now - t0 > maxMs) finish(spoke);
    }, 50);

    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.start(250);
  });
}

export const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1] || "");
  r.onerror = reject;
  r.readAsDataURL(blob);
});

/* Speech to text through the provider (Whisper); null text means nothing useful was heard. */
export async function transcribe({ blob, mime }) {
  const audio = await blobToBase64(blob);
  if (audio.length < 2000) return "";   // a click or a cough
  const r = await chatApi.transcribe(audio, mime);
  const t = String(r.text || "").trim();
  // Whisper invents these on silence
  return /^(thank you\.?|thanks for watching!?|you|\.|bye\.?)$/i.test(t) ? "" : t;
}

/* One phrase with the browser's recognizer (Chrome, Edge, Safari). */
export function listenBrowser({ signal, lang = "en-IN", onInterim } = {}) {
  return new Promise((resolve, reject) => {
    if (!Recognition) return reject(new Error("This browser cannot recognise speech. Use Chrome or Edge, or a provider with speech-to-text (OpenAI or Groq)."));
    const r = new Recognition();
    r.lang = lang;
    r.interimResults = true;
    r.continuous = false;
    let finalText = "", settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      onInterim?.(finalText + interim);
    };
    r.onerror = (e) => { if (e.error === "no-speech" || e.error === "aborted") done(""); else { settled = true; reject(new Error("Voice error: " + e.error)); } };
    r.onend = () => done(finalText.trim());
    signal?.addEventListener?.("abort", () => { try { r.abort(); } catch (x) { /* gone */ } done(""); });
    r.start();
  });
}

const pickVoice = (text) => {
  const voices = window.speechSynthesis.getVoices();
  const hindi = /[ऀ-ॿ]/.test(text);
  const want = hindi ? ["hi-IN"] : ["en-IN", "en-GB", "en-US"];
  for (const lang of want) {
    const list = voices.filter((v) => v.lang.replace("_", "-") === lang);
    const best = list.find((v) => /Google|Natural|Neural|Premium|Enhanced/i.test(v.name)) || list[0];
    if (best) return best;
  }
  return null;
};

/* Reads an answer aloud as it streams. feed(fullTextSoFar) any number of times, then end(fullText); onIdle fires when all is read. */
export class Speaker {
  constructor({ mode = "browser", onIdle, onStart } = {}) {
    this.mode = mode;
    this.onIdle = onIdle;
    this.onStart = onStart;
    this.spoken = 0;
    this.pending = 0;
    this.ended = false;
    this.stopped = false;
    this.chain = Promise.resolve();
    this.audio = null;
  }
  feed(full, final = false) {
    if (this.stopped) return;
    const text = speakable(full);
    const rest = text.slice(this.spoken);
    let cut = -1;
    if (final) cut = rest.length;
    else {
      const re = /[.!?।]+["')\]]?(\s|$)|\n/g;
      let m;
      while ((m = re.exec(rest))) if (m.index + m[0].length < rest.length || /\n/.test(m[0])) cut = m.index + m[0].length;
    }
    if (cut <= 0) return;
    const piece = rest.slice(0, cut).replace(/\s+/g, " ").trim();
    this.spoken += cut;
    if (piece && /[\p{L}\p{N}]/u.test(piece)) this.say(piece);
  }
  /* The answer was replaced (the local model did not know): stop what was being read and read the new one from the start. */
  restart() {
    if (canSynth) window.speechSynthesis.cancel();
    if (this.audio) { try { this.audio.pause(); } catch (e) { /* gone */ } }
    this.spoken = 0;
    this.pending = 0;
  }
  end(full) { this.feed(full, true); this.ended = true; this.checkIdle(); }
  checkIdle() { if (this.ended && this.pending === 0 && !this.stopped) { this.stopped = true; this.onIdle?.(); } }
  say(text) {
    this.pending++;
    if (this.pending === 1) this.onStart?.();
    const doneOne = () => { this.pending = Math.max(0, this.pending - 1); this.checkIdle(); };
    if (this.mode === "provider") {
      const audioP = chatApi.speech(text).catch(() => null);   // fetch now, play in order
      this.chain = this.chain.then(async () => {
        const blob = await audioP;
        if (this.stopped) return doneOne();
        if (!blob) return this.browserSay(text, doneOne);
        await new Promise((res) => {
          const url = URL.createObjectURL(blob);
          const a = new Audio(url);
          this.audio = a;
          const fin = () => { URL.revokeObjectURL(url); res(); };
          a.onended = fin; a.onerror = fin;
          a.play().catch(fin);
        });
        doneOne();
      });
      return;
    }
    this.browserSay(text, doneOne);
  }
  browserSay(text, done) {
    if (!canSynth) return done();
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice(text);
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = "en-IN";
    u.rate = 1.05;
    u.onend = done; u.onerror = done;
    window.speechSynthesis.speak(u);
  }
  stop() {
    this.stopped = true;
    this.pending = 0;
    if (canSynth) window.speechSynthesis.cancel();
    if (this.audio) { try { this.audio.pause(); } catch (e) { /* gone */ } }
  }
}

/* Chrome loads its voice list late: ask once early. */
if (canSynth) { try { window.speechSynthesis.getVoices(); window.speechSynthesis.onvoiceschanged = () => window.speechSynthesis.getVoices(); } catch (e) { /* none */ } }

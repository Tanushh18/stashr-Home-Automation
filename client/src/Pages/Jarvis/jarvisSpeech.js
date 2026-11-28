import { speakJarvis } from "../../api/client";

/** Speech to text in the browser (Chrome, Edge, Android): Hindi or English. */
export const Recognition = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
export const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;

let playing = null;

/** Stops whatever Jarvis is saying. */
export function hush() {
  if (playing) { playing.pause(); playing = null; }
  if (canSpeak) window.speechSynthesis.cancel();
}

/**
 * Says a reply: in the owner's own voice when it is trained (Piper on the Stashr server), else in the browser's voice.
 * Returns "own" or "browser" (or "" when nothing was said).
 */
export async function sayReply(text, { lang = "hi-IN" } = {}) {
  if (!text) return "";
  hush();
  try {
    const wav = await speakJarvis(text);
    if (wav) {
      const url = URL.createObjectURL(wav);
      const a = new Audio(url);
      playing = a;
      a.onended = () => URL.revokeObjectURL(url);
      await a.play();
      return "own";
    }
  } catch { /* falls back to the browser's voice */ }
  if (!canSpeak) return "";
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  window.speechSynthesis.speak(u);
  return "browser";
}

/** One listen with the browser's recognizer. onText(partial) while speaking; resolves with the final sentence ("" if none). */
export function listenOnce(lang, onText, onError) {
  return new Promise((resolve) => {
    if (!Recognition) return resolve("");
    const rec = new Recognition();
    rec.lang = lang;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let finalText = "";
    rec.onresult = (e) => {
      const said = Array.from(e.results).map((r) => r[0].transcript).join(" ");
      onText?.(said);
      if (e.results[e.results.length - 1].isFinal) finalText = said;
    };
    rec.onerror = (e) => onError?.(e.error);
    rec.onend = () => resolve(finalText.trim());
    rec.start();
  });
}

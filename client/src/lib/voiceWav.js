/**
 * Browser recordings -> the WAV Jarvis's voice trainer wants: 22 050 Hz, mono, 16-bit PCM, with the silence before and after
 * the speech cut off. The pure parts (trim, encode) take plain Float32Arrays so they can be tested without a browser.
 */
export const VOICE_RATE = 22050;

/** Cuts the quiet start and end (below `level`), keeping `padSec` of air on each side. */
export function trimSilence(samples, rate = VOICE_RATE, level = 0.02, padSec = 0.15) {
  let a = 0, b = samples.length - 1;
  while (a < samples.length && Math.abs(samples[a]) < level) a++;
  while (b > a && Math.abs(samples[b]) < level) b--;
  if (a >= samples.length) return new Float32Array(0);
  const pad = Math.round(padSec * rate);
  return samples.slice(Math.max(0, a - pad), Math.min(samples.length, b + pad + 1));
}

/** The loudest sample (0..1): to warn about a recording that is too quiet or clipped. */
export const peakOf = (samples) => samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

/** Float samples (-1..1) -> a 16-bit mono WAV file as an ArrayBuffer. */
export function encodeWav(samples, rate = VOICE_RATE) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return buf;
}

/** A recorded Blob (webm/ogg from MediaRecorder) -> { wav: Blob, seconds, peak } at 22 050 Hz mono, trimmed. Browser only. */
export async function toVoiceWav(blob) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const frames = Math.ceil(decoded.duration * VOICE_RATE);
    const off = new OfflineAudioContext(1, frames, VOICE_RATE);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    const mono = (await off.startRendering()).getChannelData(0);
    const trimmed = trimSilence(mono);
    return { wav: new Blob([encodeWav(trimmed)], { type: "audio/wav" }), seconds: trimmed.length / VOICE_RATE, peak: peakOf(trimmed) };
  } finally { ctx.close?.(); }
}

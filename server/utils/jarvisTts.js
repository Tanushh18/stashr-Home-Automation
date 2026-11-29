/**
 * Jarvis's voice: natural, human-sounding speech made on the server, used everywhere Stashr speaks (the website, the tablet, spoken
 * reminders) instead of the device's robotic built-in voice. The owner picks the voice (HomeSettings.jarvis.voice).
 *
 *   edge:*    Microsoft Edge neural voices (Neerja / Prabhat in Indian English, Swara / Madhur in Hindi) through edge-tts: the most
 *             human-sounding, and good at Hinglish written in English letters. Free but unofficial; the sentence goes to Microsoft.
 *   kokoro:*  Kokoro-82M (Apache-2.0) on this server: private, nothing leaves the server. Used for
 *             private answers (mail) and when Microsoft cannot be reached.
 *   own       the owner's own trained Piper voice (utils/jarvisVoice.js), when uploaded.
 *   device    the browser's or Android's built-in voice (nothing made here).
 *
 * speak(owner, text, { voice, private }) -> { audio: Buffer, type: "audio/mpeg" | "audio/wav", voice } | null
 */
const os = require("os");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const VOICES = [
    { id: "edge:en-GB-RyanNeural", label: "Ryan (British English, male: the classic Jarvis butler voice)", engine: "edge", lang: "en-GB" },
    { id: "edge:en-GB-ThomasNeural", label: "Thomas (British English, male)", engine: "edge", lang: "en-GB" },
    { id: "kokoro:bm_george", label: "George (private, British English, male)", engine: "kokoro", lang: "en-gb" },
    { id: "kokoro:bm_lewis", label: "Lewis (private, British English, male)", engine: "kokoro", lang: "en-gb" },
    { id: "edge:en-IN-NeerjaNeural", label: "Neerja (Indian English, female)", engine: "edge", lang: "en-IN" },
    { id: "edge:en-IN-PrabhatNeural", label: "Prabhat (Indian English, male)", engine: "edge", lang: "en-IN" },
    { id: "edge:hi-IN-SwaraNeural", label: "Swara (Hindi, female)", engine: "edge", lang: "hi-IN" },
    { id: "edge:hi-IN-MadhurNeural", label: "Madhur (Hindi, male)", engine: "edge", lang: "hi-IN" },
    { id: "kokoro:af_heart", label: "Heart (private, English, female)", engine: "kokoro", lang: "en-us" },
    { id: "kokoro:am_michael", label: "Michael (private, English, male)", engine: "kokoro", lang: "en-us" },
    { id: "kokoro:hf_alpha", label: "Alpha (private, Hindi, female)", engine: "kokoro", lang: "hi" },
    { id: "kokoro:hm_omega", label: "Omega (private, Hindi, male)", engine: "kokoro", lang: "hi" },
    { id: "own", label: "Your own voice (once trained)", engine: "own" },
    { id: "device", label: "The device's own voice (robotic, offline)", engine: "device" }
];
const DEFAULT_VOICE = "edge:en-GB-RyanNeural";
const PRIVATE_FALLBACK = "kokoro:bm_george";
const voiceOf = (id) => VOICES.find((v) => v.id === id) || VOICES.find((v) => v.id === DEFAULT_VOICE);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/**
 * What can be said aloud, the way a person would say it. Pure.
 * No emoji, markdown, #, _, `, |, links or brackets; "2026-11-29" -> "29 November 2026"; "06:07:34Z" / "14:30:00" -> "14:30";
 * whatsapp_off -> "whatsapp off"; ₹ -> rupees; % -> percent; & -> and; -> -> to. At most 600 characters.
 */
function speakable(text) {
    return String(text || "")
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
        .replace(/https?:\/\/\S+/g, "a link").replace(/\bwww\.\S+/g, "a link")
        .replace(/\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?Z?)?/g, (m, y, mo, d, h, mi) =>
            `${Number(d)} ${MONTHS[Number(mo) - 1] || mo} ${y}${h ? ` at ${h}:${mi}` : ""}`)
        .replace(/\b(\d{1,2}):(\d{2}):\d{2}(?:\.\d+)?Z?\b/g, "$1:$2")
        // Times the way people say them: "12:00 PM" -> "12 PM", "09:05" -> "9:05".
        .replace(/\b0?(\d{1,2}):00\s?([AaPp])\.?[Mm]\.?/g, (m, h, ap) => `${h} ${ap.toUpperCase()}M`)
        .replace(/\b0(\d):(\d{2})\b/g, "$1:$2")
        // Money: "₹12,000" -> "12,000 rupees".
        .replace(/(?:₹|\bRs\.?|\bINR)\s?(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|\d+(?:\.\d+)?)/g, "$1 rupees").replace(/₹\s?/g, "rupees ")
        // Maths and short forms read out as words.
        .replace(/(\d)\s*[x×*]\s*(\d)/g, "$1 times $2").replace(/\s\+\s|(?<=\w)\+(?=\w)/g, " plus ").replace(/\s=\s/g, " equals ")
        .replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m, d, mo, y) => `${Number(d)} ${MONTHS[Number(mo) - 1] || mo} ${y}`)
        .replace(/(?<![\d/])(\d{1,4})\/(\d{1,4})(?![\d/])/g, "$1 of $2")
        .replace(/(\d)\s?ms\b/g, "$1 milliseconds").replace(/(\d)\s?km\b/g, "$1 kilometres").replace(/(\d)\s?°\s?C\b/g, "$1 degrees").replace(/°/g, " degrees")
        .replace(/\be\.g\./gi, "for example").replace(/\bi\.e\./gi, "that is").replace(/\betc\./gi, "and so on").replace(/\bvs\.?\b/gi, "versus")
        .replace(/\s*[—–]\s*/g, ", ").replace(/%/g, " percent").replace(/&/g, " and ").replace(/\s*(->|→|=>)\s*/g, " to ")
        .replace(/\b([a-z]+)_(?=[a-z])/gi, "$1 ").replace(/_/g, " ")
        .replace(/^\s*(#+|[-*•]|\d+[.)])\s+/gm, "")
        .replace(/[“”"*#`|~<>\[\]{}\\^]/g, " ")
        .replace(/\s+([,.!?])/g, "$1").replace(/\s+/g, " ").trim().slice(0, 600);
}

/* ───────── the voice helper on this server (ml/voice/voice_server.py: Edge voices through edge-tts, and Kokoro) ───────── */

const KOKORO_DIR = () => process.env.KOKORO_DIR || path.join(os.homedir(), "stashr-voice", "kokoro");
let helper = null, seq = 0;
const waiting = new Map();

const helperReady = () => fs.existsSync(path.join(KOKORO_DIR(), "venv", "bin", "python"));
function kokoroReady() { return helperReady() && fs.existsSync(path.join(KOKORO_DIR(), "kokoro-v1.0.int8.onnx")); }

function startHelper() {
    if (helper) return helper;
    const d = KOKORO_DIR();
    const p = spawn(path.join(d, "venv", "bin", "python"), [path.join(__dirname, "..", "ml", "voice", "voice_server.py")], { env: { ...process.env, KOKORO_DIR: d, OMP_NUM_THREADS: process.env.KOKORO_THREADS || "2" }, stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    p.stdout.on("data", (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            let j; try { j = JSON.parse(line); } catch { continue; }
            const w = j.id !== undefined && waiting.get(j.id);
            if (!w) continue;
            if (j.chunk !== undefined) { if (w.onChunk) w.onChunk(Buffer.from(j.chunk, "base64")); continue; }      // a streamed piece
            waiting.delete(j.id); clearTimeout(w.timer);
            if (j.ok) w.resolve(j.done ? null : Buffer.from(j.audio, "base64")); else w.reject(new Error(j.error || "The voice failed"));
        }
    });
    p.on("exit", () => { helper = null; for (const w of waiting.values()) w.reject(new Error("Kokoro stopped")); waiting.clear(); });
    helper = p;
    // Idle for 15 minutes: the helper exits and gives its memory back (it starts again in ~3 s on the next sentence).
    helper.idle = setTimeout(() => stopHelper(), HELPER_IDLE_MS);
    return p;
}

/** Starts the helper ahead of the first sentence (the Jarvis page or a talk opened): the first answer is then not ~10 s late. */
function warm() { try { if (helperReady()) { const p = startHelper(); clearTimeout(p.idle); p.idle = setTimeout(() => stopHelper(), HELPER_IDLE_MS); } } catch { /* speaking still works, only slower */ } }

function stopHelper() { if (helper) { try { helper.kill(); } catch { /* gone */ } helper = null; } }

function helperSay(engine, text, voice, lang, { timeoutMs = 30000 } = {}) {
    if (!helperReady()) return Promise.reject(new Error("The voice helper is not installed on this server"));
    if (engine === "kokoro" && !kokoroReady()) return Promise.reject(new Error("Kokoro is not installed on this server"));
    const p = startHelper();
    clearTimeout(p.idle); p.idle = setTimeout(() => stopHelper(), HELPER_IDLE_MS);
    const id = ++seq;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error("Kokoro timed out")); }, timeoutMs);
        waiting.set(id, { resolve, reject, timer });
        p.stdin.write(JSON.stringify({ id, engine, text, voice, lang }) + "\n");
    });
}
/**
 * Streams one sentence in the chosen Microsoft voice: `onChunk(buffer)` gets MP3 pieces as they are made (the first after ~0.4 s).
 * Resolves when done; rejects when the voice is not an Edge voice or the helper fails (the caller then uses speak()).
 */
async function streamSpeak(owner, text, { voice = DEFAULT_VOICE, onChunk }) {
    const v = voiceOf(voice);
    if (v.engine !== "edge" || !helperReady()) throw new Error("streaming needs an Edge voice");
    const say = speakable(text);
    if (!say) return;
    const p = startHelper();
    clearTimeout(p.idle); p.idle = setTimeout(() => stopHelper(), HELPER_IDLE_MS);
    const id = ++seq;
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error("The voice took too long")); }, 20000);
        waiting.set(id, { resolve, reject, timer, onChunk });
        p.stdin.write(JSON.stringify({ id, engine: "edge", text: say, voice: v.id.slice(5), lang: "", stream: true }) + "\n");
    });
}

const edgeSpeak = (text, voice) => helperSay("edge", text, voice, "", { timeoutMs: 20000 });
const kokoroSpeak = (text, voice, lang) => helperSay("kokoro", text, voice, lang);

/* ───────── one entry point, with a cache of recent sentences ───────── */

const cache = new Map();
const MAX_CACHE = 300;
// The voice helper stays loaded (restarting it costs ~5 s on the next answer); it is stopped only after a long quiet spell.
const HELPER_IDLE_MS = Number(process.env.JARVIS_VOICE_IDLE_MS) || 12 * 3600 * 1000;

/**
 * Says `text` in the chosen voice. A private answer never goes to Microsoft (Kokoro or the own voice instead); when Microsoft
 * cannot be reached, Kokoro answers. -> { audio, type, voice } | null (null: let the device speak).
 */
async function speak(owner, text, { voice = DEFAULT_VOICE, private: priv = false, deps = {} } = {}) {
    const say = speakable(text);
    if (!say) return null;
    let v = voiceOf(voice);
    if (v.engine === "device") return null;
    if (priv && v.engine === "edge") v = voiceOf(PRIVATE_FALLBACK);
    const key = `${v.id}|${say}`;
    if (cache.has(key)) { const hit = cache.get(key); cache.delete(key); cache.set(key, hit); return hit; }
    const edge = deps.edge || edgeSpeak, kok = deps.kokoro || kokoroSpeak, own = deps.own || ((o, t) => require("./jarvisVoice").speak(o, t));
    const tries = v.engine === "edge" ? [v, voiceOf(PRIVATE_FALLBACK)] : v.engine === "own" ? [v, voiceOf(priv ? PRIVATE_FALLBACK : DEFAULT_VOICE)] : [v];
    for (const t of tries) {
        try {
            let out = null;
            if (t.engine === "edge") out = { audio: await edge(say, t.id.slice(5)), type: "audio/mpeg", voice: t.id };
            else if (t.engine === "kokoro") out = { audio: await kok(say, t.id.slice(7), t.lang), type: "audio/wav", voice: t.id };
            else if (t.engine === "own") { const wav = await own(owner, say); out = wav ? { audio: wav, type: "audio/wav", voice: "own" } : null; }
            if (out && out.audio && out.audio.length) {
                cache.set(key, out);
                if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
                return out;
            }
        } catch { /* the next voice */ }
    }
    return null;
}

module.exports = { streamSpeak, warm, VOICES, DEFAULT_VOICE, PRIVATE_FALLBACK, voiceOf, speakable, speak, edgeSpeak, kokoroSpeak, kokoroReady, helperReady, stopHelper, cache };

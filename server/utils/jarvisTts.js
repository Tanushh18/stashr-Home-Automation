/**
 * Jarvis's voice: natural, human-sounding speech made on the server, used everywhere Stashr speaks (the website, the tablet, spoken
 * reminders) instead of the device's robotic built-in voice. The owner picks the voice (HomeSettings.jarvis.voice).
 *
 *   edge:*    Microsoft Edge neural voices (Neerja / Prabhat in Indian English, Swara / Madhur in Hindi): the most human-sounding,
 *             and good at Hinglish written in English letters. Free but unofficial; the sentence is sent to Microsoft.
 *   kokoro:*  Kokoro-82M (Apache-2.0) on this server (ml/voice/kokoro_server.py): private, nothing leaves the server. Used for
 *             private answers (mail) and when Microsoft cannot be reached.
 *   own       the owner's own trained Piper voice (utils/jarvisVoice.js), when uploaded.
 *   device    the browser's or Android's built-in voice (nothing made here).
 *
 * speak(owner, text, { voice, private }) -> { audio: Buffer, type: "audio/mpeg" | "audio/wav", voice } | null
 */
const crypto = require("crypto");
const os = require("os");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

const VOICES = [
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
const DEFAULT_VOICE = "edge:en-IN-NeerjaNeural";
const PRIVATE_FALLBACK = "kokoro:af_heart";
const voiceOf = (id) => VOICES.find((v) => v.id === id) || VOICES.find((v) => v.id === DEFAULT_VOICE);

/** What can be said aloud: no emoji, symbols as words, at most 600 characters. Pure. */
function speakable(text) {
    return String(text || "").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "").replace(/₹\s?/g, "rupees ").replace(/%/g, " percent")
        .replace(/[“”"*_#`]/g, "").replace(/\s+/g, " ").trim().slice(0, 600);
}

/* ───────── Microsoft Edge neural voices (the read-aloud service the Edge browser uses) ───────── */

const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_VERSION = "1-130.0.2849.68";

/** The Sec-MS-GEC value the service checks: SHA-256 of the 5-minute Windows-epoch tick and the client token. Pure. */
function edgeGec(nowMs = Date.now()) {
    let ticks = Math.floor(nowMs / 1000) + 11644473600;
    ticks -= ticks % 300;
    return crypto.createHash("sha256").update(`${ticks}0000000${EDGE_TOKEN}`, "ascii").digest("hex").toUpperCase();
}

const xmlEscape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&apos;").replace(/"/g, "&quot;");

/** The SSML message for one sentence. Pure. */
function edgeSsml(text, voice, requestId, date = new Date()) {
    return `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${date.toUTCString()}Z\r\nPath:ssml\r\n\r\n` +
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${voice}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${xmlEscape(text)}</prosody></voice></speak>`;
}

/** The audio in one binary frame from the service: 2-byte header length, a header with Path:audio, then MP3 bytes. Pure. */
function edgeAudioOf(frame) {
    const b = Buffer.from(frame);
    if (b.length < 2) return null;
    const n = b.readUInt16BE(0);
    const head = b.subarray(2, 2 + n).toString();
    return /Path:audio/.test(head) ? b.subarray(2 + n) : null;
}

function edgeSpeak(text, voiceName, { WebSocketImpl = globalThis.WebSocket, timeoutMs = 15000 } = {}) {
    return new Promise((resolve, reject) => {
        if (!WebSocketImpl) return reject(new Error("No WebSocket in this Node (needs Node 22)."));
        const id = crypto.randomUUID().replace(/-/g, "");
        const url = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TOKEN}&Sec-MS-GEC=${edgeGec()}&Sec-MS-GEC-Version=${EDGE_VERSION}&ConnectionId=${id}`;
        const ws = new WebSocketImpl(url, { headers: { Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0", Pragma: "no-cache", "Cache-Control": "no-cache" } });
        ws.binaryType = "arraybuffer";
        const parts = [];
        const timer = setTimeout(() => { try { ws.close(); } catch { /* closed */ } reject(new Error("Edge voice timed out")); }, timeoutMs);
        ws.onopen = () => {
            const now = new Date().toUTCString();
            ws.send(`X-Timestamp:${now}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`);
            ws.send(edgeSsml(text, voiceName, id));
        };
        ws.onmessage = (e) => {
            if (typeof e.data === "string") {
                if (/Path:turn\.end/.test(e.data)) { clearTimeout(timer); try { ws.close(); } catch { /* closed */ } const audio = Buffer.concat(parts); return audio.length ? resolve(audio) : reject(new Error("Edge voice sent no audio")); }
                return undefined;
            }
            const a = edgeAudioOf(e.data);
            if (a && a.length) parts.push(a);
            return undefined;
        };
        ws.onerror = () => { clearTimeout(timer); reject(new Error("Edge voice could not be reached")); };
    });
}

/* ───────── Kokoro on this server (one helper process, the model loaded once) ───────── */

const KOKORO_DIR = () => process.env.KOKORO_DIR || path.join(os.homedir(), "stashr-voice", "kokoro");
let helper = null, seq = 0;
const waiting = new Map();

function kokoroReady() { const d = KOKORO_DIR(); return fs.existsSync(path.join(d, "venv", "bin", "python")) && fs.existsSync(path.join(d, "kokoro-v1.0.int8.onnx")); }

function startHelper() {
    if (helper) return helper;
    const d = KOKORO_DIR();
    const p = spawn(path.join(d, "venv", "bin", "python"), [path.join(__dirname, "..", "ml", "voice", "kokoro_server.py")], { env: { ...process.env, KOKORO_DIR: d, OMP_NUM_THREADS: process.env.KOKORO_THREADS || "2" }, stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    p.stdout.on("data", (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            let j; try { j = JSON.parse(line); } catch { continue; }
            const w = j.id !== undefined && waiting.get(j.id);
            if (w) { waiting.delete(j.id); clearTimeout(w.timer); if (j.ok) w.resolve(Buffer.from(j.wav, "base64")); else w.reject(new Error(j.error || "Kokoro failed")); }
        }
    });
    p.on("exit", () => { helper = null; for (const w of waiting.values()) w.reject(new Error("Kokoro stopped")); waiting.clear(); });
    helper = p;
    // Idle for 15 minutes: the helper exits and gives its memory back (it starts again in ~3 s on the next sentence).
    helper.idle = setTimeout(() => stopHelper(), 15 * 60 * 1000);
    return p;
}

function stopHelper() { if (helper) { try { helper.kill(); } catch { /* gone */ } helper = null; } }

function kokoroSpeak(text, voice, lang, { timeoutMs = 30000 } = {}) {
    if (!kokoroReady()) return Promise.reject(new Error("Kokoro is not installed on this server"));
    const p = startHelper();
    clearTimeout(p.idle); p.idle = setTimeout(() => stopHelper(), 15 * 60 * 1000);
    const id = ++seq;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error("Kokoro timed out")); }, timeoutMs);
        waiting.set(id, { resolve, reject, timer });
        p.stdin.write(JSON.stringify({ id, text, voice, lang }) + "\n");
    });
}

/* ───────── one entry point, with a cache of recent sentences ───────── */

const cache = new Map();
const MAX_CACHE = 300;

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

module.exports = { VOICES, DEFAULT_VOICE, PRIVATE_FALLBACK, voiceOf, speakable, speak, edgeGec, edgeSsml, edgeAudioOf, edgeSpeak, kokoroSpeak, kokoroReady, stopHelper, cache };

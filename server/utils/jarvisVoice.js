/**
 * Jarvis in the owner's own voice (the owner agreed to record it and keep it on this server, 2026-11-28).
 *
 *  1. Recording: the website shows LINES one at a time; the browser records each, turns it into a 22 050 Hz mono 16-bit WAV
 *     and uploads it. Clips are kept on this server's disk only: <JARVIS_VOICE_DIR>/<owner>/wavs/<id>.wav, plus metadata.csv
 *     in the LJSpeech layout ("id|text") that Piper's trainer reads.
 *  2. Training (once, on a GPU): the owner downloads the dataset (a .tar) and runs docs/jarvis-voice/train_piper_voice.ipynb
 *     on Google Colab, which fine-tunes a Piper voice and gives voice.onnx + voice.onnx.json.
 *  3. Speaking: those two files are uploaded back here, and Piper (PIPER_BIN, a small program for this ARM server) turns each
 *     Jarvis answer into speech in about real time on the server's one core. Without them, the apps use their built-in voice.
 *
 * Deleting the voice removes the clips and the model from the disk.
 */
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = () => process.env.JARVIS_VOICE_DIR || path.join(os.homedir(), "stashr-voice", "owners");
const PIPER = () => process.env.PIPER_BIN || path.join(os.homedir(), "stashr-voice", "piper", "piper");
const RATE = 22050;
const MAX_CLIP_BYTES = 2 * 1024 * 1024;          // 45 s at 22 050 Hz 16-bit: far longer than any line
const MIN_CLIP_SEC = 0.8;
const MAX_MODEL_BYTES = 150 * 1024 * 1024;
const GOAL_MINUTES = 20;

/** The lines to read: Jarvis's own kind of sentences, in English and Hinglish (the way Jarvis answers), short and varied. */
const LINES = [
    "Hello, I am Jarvis. How can I help you today?",
    "Papa is out, four point two kilometres from home.",
    "Mukta is at home. Her battery is ninety percent and charging.",
    "Ringing Mukta's phone now.",
    "Lock sent to Papa's phone.",
    "Asked the phone for a fresh location. Ask me again in a minute.",
    "Turning the TV volume down.",
    "Playing Arijit Singh songs on the tablet.",
    "In November you spent twelve thousand rupees and received fifty thousand.",
    "Two bills to pay: Airtel four hundred ninety nine rupees, due today.",
    "No bills are due in the next ten days.",
    "Reminder set for Parveen tomorrow at nine in the morning.",
    "All servers are healthy. No problems.",
    "LinkedIn auto apply is on. Three applied today.",
    "WhatsApp report: twenty sent, two not sent.",
    "Okay, cancelled.",
    "Sorry, I did not get that. Try saying it another way.",
    "Which phone? I can use Papa and Mukta.",
    "Say yes to confirm.",
    "Good morning! It is twenty one degrees and clear in Delhi today.",
    "Good night. The TV is off and everyone is home.",
    "Papa abhi ghar se chaar kilometre door hain.",
    "Mummy ghar par hain, battery nabbe percent hai.",
    "Theek hai, TV ki awaaz kam kar raha hoon.",
    "Khana ready hai, sab log aa jao.",
    "Aaj ka mausam saaf hai, baarish nahi hogi.",
    "Kal subah nau baje yaad dila dunga.",
    "Is mahine aapne baarah hazaar rupaye kharch kiye.",
    "Koi bill due nahi hai.",
    "Main samajh nahi paaya, phir se boliye.",
    "Haan ji, ho gaya.",
    "Papa office se nikal chuke hain, pandrah minute mein pahunch jayenge.",
    "Mukta ka phone baj raha hai.",
    "Sab log ghar par hain.",
    "Television band kar diya.",
    "Arijit ke gaane chala raha hoon.",
    "Namaste! Main Jarvis hoon, bataiye kya karna hai?",
    "The quick brown fox jumps over the lazy dog.",
    "She sells sea shells by the sea shore.",
    "Peter Piper picked a peck of pickled peppers.",
    "How much wood would a woodchuck chuck if a woodchuck could chuck wood?",
    "Please call Stella and ask her to bring these things with her from the store.",
    "Six spoons of fresh snow peas, five thick slabs of blue cheese, and maybe a snack for her brother Bob.",
    "We also need a small plastic snake and a big toy frog for the kids.",
    "She can scoop these things into three red bags, and we will go meet her Wednesday at the train station.",
    "Is it raining? Then take an umbrella with you.",
    "What time is it? It is half past seven in the evening.",
    "One, two, three, four, five, six, seven, eight, nine, ten.",
    "Monday, Tuesday, Wednesday, Thursday, Friday, Saturday and Sunday.",
    "January, February, March, April, May and June.",
    "July, August, September, October, November and December.",
    "The meeting starts at ten thirty, please do not be late.",
    "Your package will arrive on Thursday afternoon.",
    "Can you hear me clearly? Good, let us begin.",
    "That is a great question. Let me think about it.",
    "Wow! That was really fast.",
    "Oh no, the internet is down again.",
    "Are you sure you want to delete this?",
    "I will remind you in two hours.",
    "The server restarted at three fifteen this morning.",
    "Your website stashr is up and running.",
    "The last deploy failed. Please check the logs.",
    "Battery low: twenty percent. Please charge the phone.",
    "Someone new joined the home Wi-Fi.",
    "The front camera saw movement at the door.",
    "Movie night: dimming the lights and opening Netflix.",
    "Opening YouTube on the TV.",
    "Pausing the movie.",
    "Next song.",
    "Mute.",
    "Speed test: ninety megabits download, forty upload.",
    "The tablet is busy sending WhatsApp messages. I will do it after.",
    "Your job application to Google was submitted.",
    "Three questions are waiting for your answer.",
    "Today you have two meetings and one reminder.",
    "Drive safely. Traffic is heavy on the highway.",
    "He will reach home in about twenty minutes.",
    "I could not reach that phone right now.",
    "Done. Anything else?",
    "Aaj ka plan kya hai?",
    "Chalo, shuru karte hain.",
    "Bahut badhiya, sab theek chal raha hai.",
    "Thoda ruko, main check kar raha hoon.",
    "Ghar ki batti band kar do.",
    "Darwaza khula hai, band kar dijiye.",
    "Paani ki motor chalu kar do.",
    "Doodh lana mat bhoolna.",
    "Dawai ka time ho gaya hai.",
    "Mummy ko bolo main thodi der mein aa raha hoon.",
    "Papa ki location refresh kar raha hoon.",
    "Kal ki meeting das baje hai.",
    "Is hafte teen baar late aaye.",
    "Raat ke gyarah baj gaye hain, so jao.",
    "Subah ke saat baje alarm laga diya.",
    "Bijli ka bill bhar diya gaya hai.",
    "Salary aa gayi hai, pachaas hazaar rupaye.",
    "Petrol par do hazaar rupaye kharch hue.",
    "Khaane par chaar hazaar rupaye gaye.",
    "Netflix ka subscription kal renew hoga.",
    "Server theek chal raha hai, koi dikkat nahi.",
    "LinkedIn par aaj paanch jobs apply huin.",
    "WhatsApp par bees message chale gaye.",
    "Do message nahi gaye, number WhatsApp par nahi hai.",
    "Kya aap pakka lock karna chahte hain?",
    "Theek hai, cancel kar diya.",
    "Shukriya! Aur kuch?",
    "I am still learning. Please be patient with me.",
    "Sorry, my model is not answering right now.",
    "The weather today: thirty two degrees, partly cloudy, with a chance of rain in the evening.",
    "Remember to water the plants before you leave.",
    "Your flight leaves at six forty five tomorrow morning.",
    "Happy birthday! Have a wonderful day.",
    "Congratulations on the new job!",
    "Let me know when you are ready.",
    "Please speak a little louder.",
    "I have turned on the porch light.",
    "The kitchen timer is done.",
    "Your coffee is ready.",
    "It is going to be a long weekend.",
    "The children are back from school.",
    "Dinner is at eight tonight.",
    "Please lock the main door before sleeping.",
    "The geyser is on. Switch it off after ten minutes.",
    "Your phone is fully charged.",
    "There are three new photos from the family group.",
    "Mukta reached office at nine forty.",
    "Papa left home at eight fifteen this morning.",
    "Everyone is home now. Welcome back!",
    "Nobody is home, and the TV is still on.",
    "Should I turn it off?",
    "Turning everything off. Good night!"
];

const okOwner = (o) => /^[a-f0-9]{24}$/.test(String(o));
const dirOf = (owner) => { if (!okOwner(owner)) throw new Error("bad owner"); return path.join(ROOT(), String(owner)); };
const okLine = (id) => Number.isInteger(Number(id)) && Number(id) >= 0 && Number(id) < LINES.length;
const clipName = (id) => `line${String(id).padStart(4, "0")}`;

/** A WAV this module accepts: RIFF/WAVE, PCM, mono, 16-bit, 22 050 Hz, at least MIN_CLIP_SEC. -> { ok, seconds } | { error }. Pure. */
function checkWav(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 44) return { error: "That is not a recording." };
    if (buf.length > MAX_CLIP_BYTES) return { error: "That recording is too long." };
    if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return { error: "Send a WAV recording." };
    let off = 12, fmt = null, data = null;
    while (off + 8 <= buf.length) {
        const id = buf.toString("ascii", off, off + 4), size = buf.readUInt32LE(off + 4);
        if (id === "fmt ") fmt = { format: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
        if (id === "data") { data = Math.min(size, buf.length - off - 8); break; }
        off += 8 + size + (size % 2);
    }
    if (!fmt || data === null) return { error: "That recording is damaged." };
    if (fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16 || fmt.rate !== RATE) return { error: `The recording must be ${RATE} Hz mono 16-bit.` };
    const seconds = data / (RATE * 2);
    if (seconds < MIN_CLIP_SEC) return { error: "That recording is too short. Read the whole line." };
    return { ok: true, seconds: Math.round(seconds * 10) / 10 };
}

async function readMeta(owner) {
    try { return JSON.parse(await fsp.readFile(path.join(dirOf(owner), "clips.json"), "utf8")); } catch { return {}; }
}

async function writeMeta(owner, meta) {
    const dir = dirOf(owner);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, "clips.json.tmp"), JSON.stringify(meta));
    await fsp.rename(path.join(dir, "clips.json.tmp"), path.join(dir, "clips.json"));
    // The LJSpeech list Piper's trainer reads.
    const csv = Object.keys(meta).map(Number).sort((a, b) => a - b).map((id) => `${clipName(id)}|${LINES[id]}`).join("\n") + "\n";
    await fsp.writeFile(path.join(dir, "metadata.csv"), csv);
}

/** -> { lines, recorded: [ids], seconds, minutes, goalMinutes, next, voice: { ready, bytes, at }, piper } */
async function status(owner) {
    const meta = await readMeta(owner);
    const recorded = Object.keys(meta).map(Number).sort((a, b) => a - b);
    const seconds = recorded.reduce((n, id) => n + (meta[id].seconds || 0), 0);
    const next = LINES.findIndex((_, i) => !meta[i]);
    const model = await fsp.stat(path.join(dirOf(owner), "voice.onnx")).catch(() => null);
    const config = await fsp.stat(path.join(dirOf(owner), "voice.onnx.json")).catch(() => null);
    return {
        lines: LINES.map((text, id) => ({ id, text })), recorded, seconds: Math.round(seconds), minutes: Math.round(seconds / 6) / 10, goalMinutes: GOAL_MINUTES,
        next: next >= 0 ? next : null,
        voice: { ready: Boolean(model && config), bytes: model ? model.size : 0, at: model ? model.mtime : null, config: Boolean(config) },
        piper: fs.existsSync(PIPER())
    };
}

async function saveClip(owner, id, buf) {
    if (!okLine(id)) return { error: "Unknown line.", status: 404 };
    const check = checkWav(buf);
    if (check.error) return { error: check.error, status: 400 };
    const dir = path.join(dirOf(owner), "wavs");
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, clipName(Number(id)) + ".wav"), buf);
    const meta = await readMeta(owner);
    meta[Number(id)] = { seconds: check.seconds, at: Date.now() };
    await writeMeta(owner, meta);
    return { ok: true, seconds: check.seconds };
}

async function clipFile(owner, id) {
    if (!okLine(id)) return null;
    const f = path.join(dirOf(owner), "wavs", clipName(Number(id)) + ".wav");
    return fs.existsSync(f) ? f : null;
}

async function deleteClip(owner, id) {
    if (!okLine(id)) return { error: "Unknown line.", status: 404 };
    await fsp.rm(path.join(dirOf(owner), "wavs", clipName(Number(id)) + ".wav"), { force: true });
    const meta = await readMeta(owner);
    delete meta[Number(id)];
    await writeMeta(owner, meta);
    return { ok: true };
}

/** Everything about this owner's voice: clips, list and model. */
async function deleteAll(owner) {
    await fsp.rm(dirOf(owner), { recursive: true, force: true });
    return { ok: true };
}

/* ───────── the dataset, as a plain .tar (no extra library) ───────── */

function tarHeader(name, size, mtime) {
    const h = Buffer.alloc(512);
    h.write(name, 0, 100, "utf8");
    h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
    h.write(size.toString(8).padStart(11, "0") + "\0", 124);
    h.write(Math.floor(mtime / 1000).toString(8).padStart(11, "0") + "\0", 136);
    h.write("        ", 148);                 // checksum placeholder
    h.write("0", 156);
    h.write("ustar\0", 257); h.write("00", 263);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    return h;
}

/** Writes "jarvis-voice/metadata.csv" and "jarvis-voice/wavs/*.wav" as a tar to `out` (a writable stream). Pure apart from reading files. */
async function writeDataset(owner, out) {
    const dir = dirOf(owner);
    const meta = await readMeta(owner);
    const ids = Object.keys(meta).map(Number).sort((a, b) => a - b);
    const put = async (name, buf) => {
        out.write(tarHeader(name, buf.length, Date.now()));
        out.write(buf);
        const pad = (512 - (buf.length % 512)) % 512;
        if (pad) out.write(Buffer.alloc(pad));
    };
    await put("jarvis-voice/metadata.csv", Buffer.from(ids.map((id) => `${clipName(id)}|${LINES[id]}`).join("\n") + "\n"));
    for (const id of ids) {
        const buf = await fsp.readFile(path.join(dir, "wavs", clipName(id) + ".wav")).catch(() => null);
        if (buf) await put(`jarvis-voice/wavs/${clipName(id)}.wav`, buf);
    }
    out.write(Buffer.alloc(1024));
    out.end();
    return ids.length;
}

/* ───────── the trained voice ───────── */

/** The .onnx (binary, ONNX starts with protobuf bytes, not text) or its .json config (with audio.sample_rate). */
async function saveModel(owner, kind, buf) {
    if (!Buffer.isBuffer(buf) || !buf.length) return { error: "Send the file.", status: 400 };
    const dir = dirOf(owner);
    await fsp.mkdir(dir, { recursive: true });
    if (kind === "config") {
        let j; try { j = JSON.parse(buf.toString("utf8")); } catch { return { error: "That is not the voice's .onnx.json file.", status: 400 }; }
        if (!j || !j.audio || !Number(j.audio.sample_rate) || !j.phoneme_id_map) return { error: "That is not a Piper voice .onnx.json file.", status: 400 };
        await fsp.writeFile(path.join(dir, "voice.onnx.json"), JSON.stringify(j));
        return { ok: true };
    }
    if (buf.length > MAX_MODEL_BYTES) return { error: "That file is too big for a voice.", status: 413 };
    if (buf.length < 1024 * 1024 || buf[0] !== 0x08) return { error: "That is not a Piper voice .onnx file.", status: 400 };
    await fsp.writeFile(path.join(dir, "voice.onnx.tmp"), buf);
    await fsp.rename(path.join(dir, "voice.onnx.tmp"), path.join(dir, "voice.onnx"));
    cache.clear();
    return { ok: true, bytes: buf.length };
}

async function deleteModel(owner) {
    await fsp.rm(path.join(dirOf(owner), "voice.onnx"), { force: true });
    await fsp.rm(path.join(dirOf(owner), "voice.onnx.json"), { force: true });
    cache.clear();
    return { ok: true };
}

/* ───────── speaking ───────── */

const cache = new Map();          // "owner|text" -> wav Buffer (the last few answers, e.g. "Okay, cancelled.")
let busy = Promise.resolve();     // one Piper at a time: the server has one core

/** What Piper should say: no emoji, symbols spoken as words, at most 400 characters. Pure. */
function speakable(text) {
    return String(text || "").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "").replace(/₹\s?/g, "rupees ").replace(/%/g, " percent")
        .replace(/[“”"]/g, "").replace(/\s+/g, " ").trim().slice(0, 400);
}

/** -> WAV Buffer in the owner's voice, or null when there is no voice (the apps then use their own). */
async function speak(owner, text, { timeoutMs = 30000 } = {}) {
    const say = speakable(text);
    if (!say) return null;
    const dir = dirOf(owner), model = path.join(dir, "voice.onnx");
    if (!fs.existsSync(model) || !fs.existsSync(model + ".json") || !fs.existsSync(PIPER())) return null;
    const key = owner + "|" + say;
    if (cache.has(key)) return cache.get(key);
    const run = busy.then(() => new Promise((resolve) => {
        const out = path.join(os.tmpdir(), `jarvis-${process.pid}-${Date.now()}.wav`);
        const p = spawn(PIPER(), ["-m", model, "-f", out, "-q"], { stdio: ["pipe", "ignore", "ignore"] });
        const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
        p.on("error", () => { clearTimeout(timer); resolve(null); });
        p.on("close", async (code) => {
            clearTimeout(timer);
            const buf = code === 0 ? await fsp.readFile(out).catch(() => null) : null;
            await fsp.rm(out, { force: true });
            resolve(buf);
        });
        p.stdin.end(say + "\n");
    }));
    busy = run.catch(() => null);
    const wav = await run;
    if (wav) { cache.set(key, wav); if (cache.size > 40) cache.delete(cache.keys().next().value); }
    return wav;
}

module.exports = { LINES, RATE, GOAL_MINUTES, checkWav, status, saveClip, clipFile, deleteClip, deleteAll, writeDataset, saveModel, deleteModel, speak, speakable, tarHeader };

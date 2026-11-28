const { describe, test, before, after } = require("node:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { PassThrough } = require("stream");
const expect = require("./expect");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-voice-"));
process.env.JARVIS_VOICE_DIR = path.join(tmp, "owners");
const voice = require("../utils/jarvisVoice");
const OWNER = "aaaaaaaaaaaaaaaaaaaaaaaa";

/** A WAV of `sec` seconds of silence. */
function wav(sec, { rate = 22050, channels = 1, bits = 16 } = {}) {
    const data = Math.round(sec * rate) * channels * (bits / 8);
    const b = Buffer.alloc(44 + data);
    b.write("RIFF", 0); b.writeUInt32LE(36 + data, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * channels * bits / 8, 28);
    b.writeUInt16LE(channels * bits / 8, 32); b.writeUInt16LE(bits, 34); b.write("data", 36); b.writeUInt32LE(data, 40);
    return b;
}

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("jarvis voice: recordings", () => {
    test("only a 22 050 Hz mono 16-bit WAV of a real line is kept", () => {
        expect(voice.checkWav(wav(2))).toEqual({ ok: true, seconds: 2 });
        expect(voice.checkWav(wav(2, { rate: 44100 })).error).toContain("22050 Hz mono");
        expect(voice.checkWav(wav(2, { channels: 2 })).error).toContain("mono");
        expect(voice.checkWav(wav(0.3)).error).toContain("too short");
        expect(voice.checkWav(Buffer.from("hello world, not a wav at all, padding padding padding")).error).toContain("WAV");
    });

    test("save, list, play back, delete; metadata.csv follows", async () => {
        expect((await voice.saveClip(OWNER, 3, wav(2.5))).ok).toBe(true);
        expect((await voice.saveClip(OWNER, 0, wav(1.5))).ok).toBe(true);
        expect((await voice.saveClip(OWNER, 99999, wav(2))).status).toBe(404);
        const s = await voice.status(OWNER);
        expect(s.recorded).toEqual([0, 3]);
        expect(s.seconds).toBe(4);
        expect(s.next).toBe(1);
        expect(s.voice.ready).toBe(false);
        const csv = fs.readFileSync(path.join(process.env.JARVIS_VOICE_DIR, OWNER, "metadata.csv"), "utf8");
        expect(csv).toBe(`line0000|${voice.LINES[0]}\nline0003|${voice.LINES[3]}\n`);
        expect(Boolean(await voice.clipFile(OWNER, 3))).toBe(true);
        await voice.deleteClip(OWNER, 3);
        expect((await voice.status(OWNER)).recorded).toEqual([0]);
        expect(await voice.clipFile(OWNER, 3)).toBeNull();
    });

    test("the dataset is a valid tar with metadata.csv and the wavs", async () => {
        const out = new PassThrough(), parts = [];
        out.on("data", (c) => parts.push(c));
        const n = await voice.writeDataset(OWNER, out);
        const tar = Buffer.concat(parts);
        expect(n).toBe(1);
        expect(tar.length % 512).toBe(0);
        expect(tar.toString("utf8", 0, 25)).toBe("jarvis-voice/metadata.csv");
        // the header checksum is right (what `tar` checks)
        const h = tar.subarray(0, 512), stored = parseInt(h.toString("ascii", 148, 154), 8);
        let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
        expect(stored).toBe(sum);
        expect(tar.includes(Buffer.from("jarvis-voice/wavs/line0000.wav"))).toBe(true);
    });

    test("bad owner ids never reach the disk", async () => {
        await require("node:assert/strict").rejects(voice.status("../../etc"));
    });
});

describe("jarvis voice: the trained voice and speech", () => {
    let piper;
    before(() => {
        // A stand-in for Piper: writes the text it was given into the -f file.
        piper = path.join(tmp, "fake-piper.js");
        fs.writeFileSync(piper, "#!/usr/bin/env node\nconst a=process.argv;const f=a[a.indexOf('-f')+1];let t='';process.stdin.on('data',d=>t+=d);process.stdin.on('end',()=>{require('fs').writeFileSync(f,'WAV:'+t.trim());});\n");
        fs.chmodSync(piper, 0o755);
        process.env.PIPER_BIN = piper;
    });

    test("no voice yet: nothing is spoken (the apps use their own voice)", async () => {
        expect(await voice.speak(OWNER, "Hello")).toBeNull();
    });

    test("only real Piper files are accepted", async () => {
        expect((await voice.saveModel(OWNER, "config", Buffer.from("{}"))).error).toContain("Piper voice");
        expect((await voice.saveModel(OWNER, "onnx", Buffer.from("tiny"))).error).toContain("Piper voice");
        expect((await voice.saveModel(OWNER, "config", Buffer.from(JSON.stringify({ audio: { sample_rate: 22050 }, phoneme_id_map: { a: [1] } })))).ok).toBe(true);
        const onnx = Buffer.alloc(2 * 1024 * 1024); onnx[0] = 0x08;
        expect((await voice.saveModel(OWNER, "onnx", onnx)).ok).toBe(true);
        expect((await voice.status(OWNER)).voice.ready).toBe(true);
    });

    test("speaks through Piper, with symbols said as words, and remembers recent answers", async () => {
        const out = await voice.speak(OWNER, "Battery 54% 🔋, “₹499” due");
        expect(out.toString()).toBe("WAV:Battery 54 percent , rupees 499 due");
        fs.writeFileSync(piper, "#!/bin/sh\nexit 1\n");          // Piper now fails: the cached answer still comes back
        expect((await voice.speak(OWNER, "Battery 54% 🔋, “₹499” due")).toString()).toBe("WAV:Battery 54 percent , rupees 499 due");
        expect(await voice.speak(OWNER, "Something new")).toBeNull();
    });

    test("deleting removes everything", async () => {
        await voice.deleteAll(OWNER);
        const s = await voice.status(OWNER);
        expect(s.recorded).toEqual([]);
        expect(s.voice.ready).toBe(false);
    });
});

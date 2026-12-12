/*
 * The render: one FFmpeg run, arguments only (no shell). Each picture is laid on a blurred copy of itself (no stretching, no black
 * bars), moved smoothly, joined with crossfades, and set to the chosen part of the song.
 */
const { spawn } = require("child_process");
const os = require("os");

const ASPECTS = { "9:16": [9, 16], "16:9": [16, 9], "1:1": [1, 1], "4:5": [4, 5] };
const QUALITY = { fast: { preset: "veryfast", crf: 26 }, balanced: { preset: "medium", crf: 23 }, high: { preset: "slow", crf: 20 } };
const ANIMATIONS = { zoom_in: "Slow zoom in", zoom_out: "Slow zoom out", ken_burns: "Ken Burns", pan_h: "Pan sideways", pan_v: "Pan up/down", none: "No animation" };
const even = (n) => Math.round(n / 2) * 2;

/** "9:16" + 1080 -> [1080, 1920]: the resolution names the short side. */
function frameSize(aspect, resolution) {
    const [w, h] = ASPECTS[aspect] || ASPECTS["9:16"];
    return w < h ? [even(resolution), even((resolution * h) / w)] : [even((resolution * w) / h), even(resolution)];
}

/** The part of the song used and how long the video is. */
function timing(settings, audioDuration, maxDuration) {
    const start = Math.max(0, Math.min(Number(settings.start) || 0, Math.max(0, audioDuration - 1)));
    const end = settings.end && settings.end > start ? Math.min(settings.end, audioDuration) : audioDuration;
    const clip = Math.max(0.5, end - start);
    let total = settings.duration === "full" ? clip : Number(settings.duration) || clip;
    if (total > clip && !settings.loop) total = clip;
    return { start, clip, total: Math.min(total, maxDuration), loops: total > clip + 0.05 };
}

/** How long each picture is on screen (they overlap by the crossfade). `weights`: your own seconds, used as proportions. */
function segments(count, total, weights = []) {
    if (count === 1) return { lengths: [total], fade: 0 };
    const fade = Math.min(1, total / (count * 3));
    const w = weights.length === count && weights.every((x) => x > 0) ? weights : Array(count).fill(1);
    const sum = w.reduce((a, b) => a + b, 0), visible = total - fade;
    return { lengths: w.map((x) => (visible * x) / sum + fade), fade };
}

/** zoompan's z/x/y over frames 0..n-1, eased so the movement starts and stops softly. */
function motion(animation, n, index) {
    const p = `(on/${Math.max(1, n - 1)})`, e = `(${p}*${p}*(3-2*${p}))`;
    const centre = { x: "iw/2-(iw/zoom/2)", y: "ih/2-(ih/zoom/2)" }, forward = index % 2 === 0;
    const run = forward ? e : `(1-${e})`;
    switch (animation) {
        case "zoom_in": return { z: `1+0.14*${e}`, ...centre };
        case "zoom_out": return { z: `1.14-0.14*${e}`, ...centre };
        case "ken_burns": return { z: forward ? `1.04+0.14*${e}` : `1.18-0.14*${e}`, x: `(iw-iw/zoom)*(0.25+0.5*${run})`, y: `(ih-ih/zoom)*(0.3+0.4*${run})` };
        case "pan_h": return { z: "1.16", x: `(iw-iw/zoom)*${run}`, y: centre.y };
        case "pan_v": return { z: "1.16", x: centre.x, y: `(ih-ih/zoom)*${run}` };
        default: return { z: "1", x: "0", y: "0" };
    }
}

/** -> { args, total, width, height }. `job`: { images: [path], audio: path, audioDuration, settings } */
function buildArgs(job, out, config) {
    const s = job.settings, fps = [24, 30, 60].includes(Number(s.fps)) ? Number(s.fps) : 30;
    const [W, H] = frameSize(s.aspect, Number(s.resolution) || 1080);
    const t = timing(s, job.audioDuration, config.maxDuration);
    const seg = segments(job.images.length, t.total, s.durations || []);
    const args = ["-hide_banner", "-nostats", "-loglevel", "error", "-y", "-progress", "pipe:1"];
    for (const img of job.images) args.push("-protocol_whitelist", "file", "-i", img);
    args.push("-protocol_whitelist", "file", "-i", job.audio);

    // Movement is computed on a larger picture than the output, which keeps it smooth (no one-pixel jumps).
    const k = s.animation === "none" ? 1 : W * H > 2.2e6 ? 1.5 : 2;
    const BW = even(W * k), BH = even(H * k), chain = [];
    job.images.forEach((_, i) => {
        const n = Math.max(2, Math.round(seg.lengths[i] * fps)), m = motion(s.animation, n, i);
        chain.push(`[${i}:v]format=rgb24,split[bg${i}][fg${i}]`);
        chain.push(`[bg${i}]scale=${even(BW / 8)}:${even(BH / 8)}:force_original_aspect_ratio=increase,crop=${even(BW / 8)}:${even(BH / 8)},gblur=sigma=6,eq=brightness=-0.12,scale=${BW}:${BH}[b${i}]`);
        chain.push(`[fg${i}]scale=${BW}:${BH}:force_original_aspect_ratio=decrease:flags=lanczos[f${i}]`);
        chain.push(`[b${i}][f${i}]overlay=(W-w)/2:(H-h)/2,zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${n}:s=${W}x${H}:fps=${fps},setsar=1,format=yuv420p,trim=end_frame=${n},setpts=PTS-STARTPTS[v${i}]`);
    });
    let last = "v0", at = 0;
    for (let i = 1; i < job.images.length; i++) {
        at += seg.lengths[i - 1] - seg.fade;
        chain.push(`[${last}][v${i}]xfade=transition=fade:duration=${seg.fade.toFixed(3)}:offset=${at.toFixed(3)}[x${i}]`);
        last = `x${i}`;
    }
    const look = [];
    // The last frame is held for a moment so rounding never leaves the end without a picture.
    look.push("tpad=stop_mode=clone:stop_duration=1");
    if (s.grade) look.push("eq=contrast=1.06:saturation=1.12:gamma=0.98", "colorbalance=rs=0.03:bs=-0.03:rh=0.02:bh=-0.02");
    if (s.vignette) look.push("vignette=angle=PI/5");
    const fadeLen = Math.min(1, t.total / 4);
    if (s.fadeIn) look.push(`fade=t=in:st=0:d=${fadeLen.toFixed(2)}`);
    if (s.fadeOut) look.push(`fade=t=out:st=${(t.total - fadeLen).toFixed(3)}:d=${fadeLen.toFixed(2)}`);
    // JPEG pictures are "full range"; players expect TV range.
    look.push("scale=in_range=auto:out_range=tv", "format=yuv420p", "setparams=range=tv");
    chain.push(`[${last}]${look.join(",")}[vout]`);

    const a = [`atrim=start=${t.start.toFixed(3)}:duration=${t.clip.toFixed(3)}`, "asetpts=PTS-STARTPTS", "aresample=48000", "aformat=channel_layouts=stereo"];
    if (t.loops) a.push(`aloop=loop=-1:size=${Math.round(t.clip * 48000)}`);
    a.push(`atrim=duration=${t.total.toFixed(3)}`);
    if (s.normalize) a.push("loudnorm=I=-14:TP=-1.5:LRA=11", "aresample=48000");
    const volume = Math.max(0, Math.min(200, s.volume === undefined ? 100 : Number(s.volume))) / 100;
    if (volume !== 1) a.push(`volume=${volume.toFixed(2)}`);
    a.push("alimiter=limit=0.95:level=false");
    const af = Math.min(2, t.total / 4);
    a.push(`afade=t=in:st=0:d=${Math.min(0.8, af).toFixed(2)}`, `afade=t=out:st=${(t.total - af).toFixed(3)}:d=${af.toFixed(2)}`);
    chain.push(`[${job.images.length}:a]${a.join(",")}[aout]`);

    // The video must fit what Telegram lets a bot send: cap the bitrate from the length.
    const audioK = t.total > 300 ? 128 : 192;
    const videoK = Math.floor((config.maxUploadBytes * 8 * 0.95) / t.total / 1000) - audioK;
    if (videoK < 250) throw new Error("That length does not fit in Telegram's 50 MB limit. Choose a shorter duration.");
    const q = QUALITY[s.quality] || QUALITY.balanced;
    const cap = Math.min(videoK, 12000);
    args.push("-filter_complex", chain.join(";"), "-map", "[vout]", "-map", "[aout]",
        "-c:v", "libx264", "-preset", q.preset, "-crf", String(q.crf), "-maxrate", `${cap}k`, "-bufsize", `${cap * 2}k`, "-pix_fmt", "yuv420p", "-profile:v", "high", "-r", String(fps),
        "-c:a", "aac", "-b:a", `${audioK}k`, "-ar", "48000", "-t", t.total.toFixed(3), "-threads", String(config.threads), "-filter_complex_threads", String(config.threads), "-movflags", "+faststart", out);
    return { args, total: t.total, width: W, height: H, fps };
}

/** Runs FFmpeg. onProgress(0..1). signal cancels. */
function render(job, out, config, { onProgress = () => {}, signal } = {}) {
    const built = buildArgs(job, out, config);
    return new Promise((resolve, reject) => {
        const p = spawn(config.ffmpeg, built.args, { stdio: ["ignore", "pipe", "pipe"] });
        try { os.setPriority(p.pid, 10); } catch { /* keeps normal priority */ }
        let err = "", buf = "", done = false;
        const finish = (e) => { if (done) return; done = true; clearTimeout(timer); signal && signal.removeEventListener("abort", abort); e ? reject(e) : resolve(built); };
        const abort = () => { p.kill("SIGKILL"); finish(Object.assign(new Error("Cancelled"), { cancelled: true })); };
        const timer = setTimeout(() => { p.kill("SIGKILL"); finish(new Error("Rendering took too long and was stopped.")); }, config.jobTimeoutMs);
        if (signal) { if (signal.aborted) return abort(); signal.addEventListener("abort", abort, { once: true }); }
        p.stdout.on("data", (d) => {
            buf += d;
            const lines = buf.split("\n"); buf = lines.pop();
            for (const l of lines) { const m = /^out_time_us=(\d+)/.exec(l); if (m) onProgress(Math.min(1, Number(m[1]) / 1e6 / built.total)); }
        });
        p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
        p.on("error", (e) => finish(new Error("FFmpeg could not be started: " + e.message)));
        p.on("close", (code) => finish(code === 0 ? null : Object.assign(new Error("Rendering failed (FFmpeg)."), { detail: err })));
    });
}

module.exports = { render, buildArgs, frameSize, timing, segments, motion, ASPECTS, QUALITY, ANIMATIONS };

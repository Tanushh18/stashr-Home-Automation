const { execFile } = require("child_process");

/** ffprobe over a local file only (no network or playlist protocols, so a crafted file cannot reach out). */
function probe(config, file) {
    return new Promise((resolve, reject) => {
        execFile(config.ffprobe, ["-v", "error", "-protocol_whitelist", "file", "-print_format", "json", "-show_format", "-show_streams", file],
            { timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
                if (err) return reject(new Error("The file could not be read: it may be damaged."));
                try { resolve(JSON.parse(stdout)); } catch { reject(new Error("The file could not be read.")); }
            });
    });
}

const MAX_PIXELS = 50e6;

/** Decodes the picture once, so a damaged one is refused now and not in the middle of a render. */
async function checkImage(config, file) {
    const v = ((await probe(config, file)).streams || []).find((s) => s.codec_type === "video");
    if (!v || !v.width || !v.height) throw new Error("That is not a readable picture.");
    if (v.width * v.height > MAX_PIXELS) throw new Error("The picture is too large (over 50 megapixels).");
    if (v.width < 64 || v.height < 64) throw new Error("The picture is too small (under 64 pixels).");
    await new Promise((resolve, reject) => execFile(config.ffmpeg, ["-v", "error", "-xerror", "-protocol_whitelist", "file", "-i", file, "-frames:v", "1", "-f", "null", "-"], { timeout: 60000 }, (err) => (err ? reject(new Error("The picture is damaged and cannot be opened.")) : resolve())));
    return { width: v.width, height: v.height };
}

async function checkAudio(config, file) {
    const info = await probe(config, file);
    const a = (info.streams || []).find((s) => s.codec_type === "audio");
    const duration = Number((info.format || {}).duration || (a && a.duration) || 0);
    if (!a || !(duration > 0.5)) throw new Error("No playable sound was found in that file.");
    return { duration };
}

module.exports = { probe, checkImage, checkAudio };

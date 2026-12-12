const { ASPECTS, ANIMATIONS, frameSize } = require("./video");

const CHOICES = {
    aspect: { title: "Video format", options: [["9:16", "9:16 Reel"], ["16:9", "16:9 Landscape"], ["1:1", "1:1 Square"], ["4:5", "4:5 Portrait"]] },
    animation: { title: "Animation", options: Object.entries(ANIMATIONS) },
    duration: { title: "Duration", options: [["full", "Full song"], ["15", "15 seconds"], ["30", "30 seconds"], ["60", "60 seconds"], ["custom", "Custom…"]] },
    resolution: { title: "Resolution", options: [["720", "720p"], ["1080", "1080p"], ["1440", "1440p (slow)"]] },
    fps: { title: "Frame rate", options: [["24", "24 FPS"], ["30", "30 FPS"], ["60", "60 FPS (slow)"]] },
    quality: { title: "Quality", options: [["fast", "Fast"], ["balanced", "Balanced"], ["high", "High quality"]] }
};
const TOGGLES = { loop: "Loop short audio", normalize: "Normalize loudness", fadeIn: "Fade in", fadeOut: "Fade out", grade: "Cinematic colour", vignette: "Vignette" };
const WIZARD = ["aspect", "animation", "duration"];
const NUMBERS = { start: "Start time", end: "End time", volume: "Volume %" };

const button = (text, data) => ({ text, callback_data: data });
const rows = (list, n = 2) => list.reduce((out, b, i) => { if (i % n === 0) out.push([]); out[out.length - 1].push(b); return out; }, []);
const label = (key, value) => (CHOICES[key].options.find(([v]) => v === String(value)) || [null, key === "duration" ? `${value} seconds` : String(value)])[1];

/** `scope`: "s" = this video, "d" = my defaults. */
function choiceKeyboard(key, current, scope, back) {
    const list = CHOICES[key].options.map(([v, text]) => button((String(current) === v ? "• " : "") + text, `${scope}:set:${key}:${v}`));
    const out = rows(list);
    if (back) out.push([button("⬅ Back", `${scope}:menu`)]);
    else out.push([button("Skip the questions", `${scope}:confirm`)]);
    return { inline_keyboard: out };
}

function summary(session) {
    const s = session.settings;
    const [w, h] = frameSize(s.aspect, Number(s.resolution));
    const on = Object.entries(TOGGLES).filter(([k]) => s[k]).map(([, t]) => t);
    return [`🎬 All set. Check and tap Generate.`,
        `Images: ${session.images.length}`, `Audio: ${session.audio ? session.audio.name : "—"}`,
        `Format: ${s.aspect} (${w}×${h}), ${s.fps} FPS, ${label("quality", s.quality)}`,
        `Animation: ${ANIMATIONS[s.animation]}`, `Duration: ${label("duration", s.duration)}`,
        `Song part: from ${s.start || 0}s to ${s.end ? s.end + "s" : "the end"}, volume ${s.volume}%`, on.join(", ")].join("\n");
}

function confirmKeyboard(session) {
    const out = [[button("▶️ Generate Video", "s:generate")], [button("⚙️ Change settings", "s:menu")]];
    if (session.images.length > 1) out.push([button("↕️ Image order", "s:ask:order"), button("⏱ Seconds per image", "s:ask:durations")]);
    out.push([button("✖️ Discard", "s:discard")]);
    return { inline_keyboard: out };
}

function menuKeyboard(settings, scope) {
    const out = rows(Object.keys(CHOICES).map((k) => button(`${CHOICES[k].title}: ${k === "animation" ? ANIMATIONS[settings[k]] : label(k, settings[k])}`, `${scope}:open:${k}`)), 1);
    out.push(...rows(Object.entries(TOGGLES).map(([k, t]) => button(`${settings[k] ? "✅" : "▫️"} ${t}`, `${scope}:toggle:${k}`))));
    if (scope === "s") {
        out.push(rows(Object.entries(NUMBERS).map(([k, t]) => button(t, `s:ask:${k}`)), 3)[0]);
        out.push([button("⬅ Back to Generate", "s:confirm")]);
    } else out.push([button("Done", "d:close")]);
    return { inline_keyboard: out };
}

const jobControls = (id) => ({ inline_keyboard: [[button("Cancel", `j:cancel:${id}`)]] });

function progressText(job, stage, progress) {
    const p = Math.round((progress || 0) * 100);
    const bar = "█".repeat(Math.round(p / 10)) + "░".repeat(10 - Math.round(p / 10));
    return `⏳ Job ${job.id.slice(0, 6)}: ${stage}${stage.startsWith("Rendering") ? `\n${bar} ${p}%` : "…"}`;
}

const describe = (r) => `Duration: ${Math.round(r.duration)} s\nResolution: ${r.width}×${r.height} (${r.aspect}, ${r.fps} FPS)\nSize: ${(r.size / 1048576).toFixed(1)} MB`;

module.exports = { CHOICES, TOGGLES, WIZARD, NUMBERS, ASPECTS, choiceKeyboard, confirmKeyboard, menuKeyboard, summary, jobControls, progressText, describe, button };

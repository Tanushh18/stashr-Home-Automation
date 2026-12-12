const fs = require("fs");
const path = require("path");
const video = require("./video");
const media = require("./media");
const files = require("./files");
const logger = require("./logger");
const { jobControls, progressText, describe } = require("./keyboards");

/** Renders one job and delivers it. Success is only said after Telegram has accepted the video. */
function createRunner({ tgFor, store, config, dirs }) {
    return async function run(job, { signal, set }) {
        const tg = await tgFor(job.owner);
        const out = path.join(dirs.renders, `${job.id}.mp4`);
        let shownAt = 0, shown = "";
        const show = async (stage, progress, force) => {
            const text = progressText(job, stage, progress);
            if (!job.statusMessageId || text === shown || (!force && Date.now() - shownAt < 3000)) return;
            shown = text; shownAt = Date.now();
            await tg.edit(job.chatId, job.statusMessageId, text, { reply_markup: jobControls(job.id) });
        };
        try {
            await show("Preparing images and audio", 0, true);
            if (await files.freeMb(dirs.root) < config.minFreeMb) throw Object.assign(new Error("The server is low on disk space. Please try again later."), { retry: false });
            for (const f of [...job.images, job.audio]) if (!fs.existsSync(f)) throw Object.assign(new Error("The uploaded files are no longer available. Please send them again."), { retry: false });
            set("RENDERING");
            await show("Rendering and encoding", 0, true);
            const built = await video.render(job, out, config, { signal, onProgress: (p) => { job.progress = p; show("Rendering and encoding", p).catch(() => {}); } });

            const info = await media.probe(config, out);
            const v = info.streams.find((s) => s.codec_type === "video"), a = info.streams.find((s) => s.codec_type === "audio");
            const duration = Number(info.format.duration), size = Number(info.format.size);
            if (!v || !a || !(duration > 0) || Math.abs(duration - built.total) > 1.5) throw new Error("The finished video failed its check.");
            if (size > config.maxUploadBytes) throw Object.assign(new Error("The video came out over Telegram's 50 MB limit. Choose a shorter duration, 720p or Fast quality."), { retry: false });

            set("UPLOADING", { progress: 1 });
            await show("Uploading to Telegram", 1, true);
            const result = { duration, size, width: v.width, height: v.height, aspect: job.settings.aspect, fps: built.fps };
            const sent = await tg.sendVideo(job.chatId, { path: out }, {
                caption: `✅ Your video is ready!\n${describe(result)}`, duration: Math.round(duration), width: v.width, height: v.height
            }, { signal }).catch((e) => { throw Object.assign(new Error("The video was made but Telegram did not accept it: " + (e.description || e.message)), { retry: false }); });
            const fileId = (sent.video || sent.document || {}).file_id;
            job.result = { ...result, fileId };
            const u = store.user(job.userId);
            u.recent = [{ id: job.id, at: Date.now(), ...job.result }, ...u.recent].slice(0, 10);
            if (job.statusMessageId) await tg.edit(job.chatId, job.statusMessageId, `✅ Done (job ${job.id.slice(0, 6)}).`);
            await files.remove(job.dir);
        } finally {
            await files.remove(out).catch((e) => logger.warn("cleanup", e));
        }
    };
}

module.exports = { createRunner };

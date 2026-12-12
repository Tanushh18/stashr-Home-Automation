const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const files = require("./files");
const logger = require("./logger");
const media = require("./media");
const youtube = require("./youtube");
const { sniff, youtubeUrl, seconds } = require("./validation");
const { rateLimiter } = require("./limiter");
const { HELP } = require("./help");
const { DEFAULTS } = require("./sessions");
const kb = require("./keyboards");

function createHandlers({ tg, owner, store, sessions, queue, config, dirs, fetchFn = fetch, albumDelay = 1200 }) {
    const messages = rateLimiter(60, 60000), jobsPerHour = rateLimiter(config.jobsPerHour, 3600000);
    const imageNotice = new Map();
    const say = (chatId, text, extra) => tg.send(chatId, text, extra);

    /** Shows the next thing needed: the missing input, the next question, or the Generate button. */
    async function next(chatId, userId) {
        const s = sessions.get(userId);
        if (!s.images.length) return say(chatId, "🖼 Now send one or more images.");
        if (!s.audio) return say(chatId, s.youtube ? "🎵 Now send the audio file for that song (MP3, WAV, M4A, AAC, FLAC or OGG)." : "🎵 Now send the song: an audio file, or its YouTube link.");
        if (s.wizard < kb.WIZARD.length) {
            const key = kb.WIZARD[s.wizard];
            return say(chatId, `Choose: ${kb.CHOICES[key].title}`, { reply_markup: kb.choiceKeyboard(key, s.settings[key], "s", false) });
        }
        return say(chatId, kb.summary(s), { reply_markup: kb.confirmKeyboard(s) });
    }

    /** Downloads into the session's folder and checks what the file really is. */
    async function receive(userId, fileId, expect, size) {
        if (size > config.maxDownloadBytes) throw new Error("That file is over 20 MB, the most a Telegram bot can receive. Send a smaller one (MP3 or M4A are small).");
        if (await files.freeMb(dirs.root) < config.minFreeMb) throw new Error("The server is low on disk space. Please try again later.");
        const temp = path.join(sessions.dir(userId), files.id());
        try {
            const buf = await tg.download(fileId, temp);
            const type = sniff(buf);
            if (!type || type.kind !== expect) throw new Error(expect === "image" ? "That is not a JPG, PNG or WEBP picture." : "That is not an MP3, WAV, M4A, AAC, FLAC or OGG file.");
            const file = `${temp}.${type.ext}`;
            await fs.promises.rename(temp, file);
            const info = expect === "image" ? await media.checkImage(config, file) : await media.checkAudio(config, file);
            return { file, ...info };
        } catch (e) {
            await files.remove(temp);
            throw e;
        }
    }

    async function onImage(msg, userId, f) {
        const s = sessions.get(userId);
        if (s.images.length >= config.maxImages) return say(msg.chat.id, `At most ${config.maxImages} images per video.`);
        const got = await receive(userId, f.file_id, "image", f.file_size);
        s.images.push({ file: got.file, unique: f.file_unique_id || f.file_id, at: msg.message_id });
        s.images.sort((a, b) => a.at - b.at);
        s.settings.durations = [];
        store.save();
        // An album arrives as separate messages: answer once, after the last of them.
        clearTimeout(imageNotice.get(userId));
        imageNotice.set(userId, setTimeout(() => {
            imageNotice.delete(userId);
            const n = sessions.get(userId).images.length;
            if (n) say(msg.chat.id, `✅ ${n === 1 ? "Image" : n + " images"} received.`).then(() => next(msg.chat.id, userId)).catch((e) => logger.warn("reply after images", e));
        }, albumDelay));
    }

    async function useAudio(userId, fileId, name, size, unique = fileId) {
        const got = await receive(userId, fileId, "audio", size);
        const s = sessions.get(userId);
        s.audio = { file: got.file, duration: got.duration, name: name.slice(0, 60), unique };
        s.settings.start = 0; s.settings.end = 0;
        store.save();
    }

    async function onAudio(msg, userId, f) {
        const name = [f.performer, f.title].filter(Boolean).join(" – ") || f.file_name || "your audio";
        await useAudio(userId, f.file_id, name, f.file_size, f.file_unique_id);
        const s = sessions.get(userId), u = store.user(userId);
        if (s.youtube) { u.library[s.youtube.url] = { fileId: f.file_id, unique: f.file_unique_id, name, size: f.file_size }; store.save(); }
        await say(msg.chat.id, `✅ Audio received (${Math.round(s.audio.duration)} s).`);
        await next(msg.chat.id, userId);
    }

    async function onLink(msg, userId, url) {
        const info = await youtube.describe(url, fetchFn);
        if (!info.found) return say(msg.chat.id, "That YouTube video was not found. Check the link.");
        const s = sessions.get(userId), u = store.user(userId);
        s.youtube = info; store.save();
        const known = u.library[url];
        if (known) {
            await useAudio(userId, known.fileId, known.name, known.size, known.unique);
            await say(msg.chat.id, `🔗 ${info.title || "Song link"}\n✅ Using the audio file you sent for this link before.`);
        } else {
            await say(msg.chat.id, `🔗 Song link received${info.title ? `: “${info.title}”` : ""}.\nI can't download audio from YouTube: its terms don't allow it. Please send the audio file you are allowed to use; I'll remember it for this link.`);
        }
        return next(msg.chat.id, userId);
    }

    async function prompt(chatId, s, text) {
        const sent = await say(chatId, text, { reply_markup: { force_reply: true } });
        s.promptId = sent && sent.message_id; store.save();
    }

    async function typed(msg, userId, text) {
        const s = sessions.get(userId), what = s.awaiting;
        const fail = (t) => say(msg.chat.id, t + " (or /video new to start over)");
        if (what === "custom") {
            const v = seconds(text);
            if (!v || v < 3 || v > config.maxDuration) return fail(`Send a length between 3 and ${config.maxDuration} seconds, like 45 or 1:30`);
            s.settings.duration = String(v);
            if (s.wizard < kb.WIZARD.length) s.wizard++;
        } else if (what === "start" || what === "end") {
            const v = seconds(text);
            if (v === null || (s.audio && v >= s.audio.duration + 1)) return fail("Send a time inside the song, like 0:45");
            if (what === "end" && v && v <= s.settings.start) return fail("The end must be after the start");
            s.settings[what] = v;
        } else if (what === "volume") {
            const v = Number(text.replace("%", ""));
            if (!(v >= 0 && v <= 200)) return fail("Send a number from 0 to 200");
            s.settings.volume = v;
        } else if (what === "order") {
            const order = text.split(/[^\d]+/).filter(Boolean).map(Number);
            if (order.length !== s.images.length || new Set(order).size !== order.length || order.some((n) => n < 1 || n > s.images.length)) return fail(`Send every number from 1 to ${s.images.length} once, like ${s.images.map((_, i) => i + 1).reverse().join(" ")}`);
            s.images = order.map((n) => s.images[n - 1]);
            s.settings.durations = [];
        } else if (what === "durations") {
            const list = text.split(/[^\d.]+/).filter(Boolean).map(Number);
            const sum = list.reduce((a, b) => a + b, 0);
            if (list.length !== s.images.length || list.some((n) => !(n >= 1)) || sum > config.maxDuration) return fail(`Send ${s.images.length} numbers of seconds (each 1 or more), like ${s.images.map(() => 5).join(" ")}`);
            s.settings.durations = list;
            s.settings.duration = String(sum);
        } else return say(msg.chat.id, "Send an image, an audio file or a YouTube link. /video explains.");
        s.awaiting = null; store.save();
        return next(msg.chat.id, userId);
    }

    async function command(msg, userId, name) {
        const chatId = msg.chat.id;
        if (name === "start" || name === "help") return say(chatId, HELP);
        if (name === "new") { await sessions.reset(userId); return say(chatId, "🆕 New video. Send your image(s)."); }
        if (name === "settings") {
            const settings = { ...DEFAULTS, ...store.user(userId).defaults };
            return say(chatId, "Your default settings for new videos:", { reply_markup: kb.menuKeyboard(settings, "d") });
        }
        if (name === "status") {
            const mine = queue.active(userId);
            if (!mine.length) return say(chatId, "Nothing is rendering.");
            return say(chatId, mine.map((j) => `Job ${j.id.slice(0, 6)}: ${j.status}${j.status === "RENDERING" ? ` ${Math.round((j.progress || 0) * 100)}%` : j.status === "QUEUED" ? ` (place ${queue.position(j.id)})` : ""}`).join("\n"));
        }
        if (name === "cancel") {
            const mine = queue.active(userId);
            if (mine.length) { await queue.cancel(mine[mine.length - 1]); return; }
            await sessions.reset(userId);
            return say(chatId, "Cancelled. Send an image to start again.");
        }
        if (name === "history") {
            const recent = store.user(userId).recent.filter((r) => r.fileId);
            if (!recent.length) return say(chatId, "No finished videos yet.");
            return say(chatId, "Recent videos (tap to get one again):", { reply_markup: { inline_keyboard: recent.map((r) => [kb.button(`${new Date(r.at).toISOString().slice(5, 16).replace("T", " ")} UTC · ${r.aspect} · ${Math.round(r.duration)}s`, `h:${r.id}`)]) } });
        }
        return say(chatId, "Unknown command. /video lists them.");
    }

    async function generate(chatId, userId) {
        const s = sessions.get(userId);
        if (!s.images.length || !s.audio) return next(chatId, userId);
        const key = crypto.createHash("sha256").update(JSON.stringify([s.images.map((i) => i.unique), s.audio.unique, s.settings])).digest("hex");
        if (queue.active(userId).some((j) => j.key === key)) return say(chatId, "That exact video is already being made. /video status shows it.");
        if (queue.active(userId).length >= 3) return say(chatId, "You already have 3 videos in line. Wait for one to finish or /video cancel it.");
        if (await files.freeMb(dirs.root) < config.minFreeMb) return say(chatId, "The server is low on disk space. Please try again later.");
        if (!jobsPerHour(userId)) return say(chatId, `Limit reached: ${config.jobsPerHour} videos an hour. Try again later.`);
        const id = files.id(), dir = path.join(dirs.uploads, `job-${id}`);
        const from = sessions.dir(userId);
        const moved = (f) => path.join(dir, path.basename(f));
        const job = { id, key, dir, owner, userId, chatId, images: s.images.map((i) => moved(i.file)), audio: moved(s.audio.file), audioDuration: s.audio.duration, settings: { ...s.settings } };
        await fs.promises.rename(from, dir);
        store.user(userId).session = null;
        const status = await say(chatId, `⏳ Job ${id.slice(0, 6)}: your video is being rendered…`, { reply_markup: kb.jobControls(id) });
        job.statusMessageId = status.message_id;
        queue.add(job);
        if (queue.position(id) > 1 || queue.running() >= config.concurrency) await tg.edit(chatId, status.message_id, `⏳ Job ${id.slice(0, 6)} is in line.`, { reply_markup: kb.jobControls(id) });
    }

    async function onButton(q) {
        const userId = q.from.id, chatId = q.message.chat.id, mid = q.message.message_id;
        const [scope, action, key] = String(q.data || "").split(":");
        const answer = (text) => tg.call("answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text } : {}) }).catch(() => {});
        if (scope === "j") {
            const job = store.state.jobs[key];
            if (!job || job.userId !== userId || !await queue.cancel(job)) return answer("That job is already over.");
            return answer("Cancelling…");
        }
        if (scope === "h") {
            const r = store.user(userId).recent.find((x) => x.id === action);
            await answer();
            return r ? tg.sendVideo(chatId, { fileId: r.fileId }, { caption: kb.describe(r) }) : say(chatId, "That one is no longer in the list.");
        }
        if (scope !== "s" && scope !== "d") return answer();
        const u = store.user(userId);
        if (scope === "s" && !u.session) return answer("This menu is old. Send your images again.");
        const s = scope === "s" ? sessions.get(userId) : null;
        const settings = s ? s.settings : { ...DEFAULTS, ...u.defaults };
        const keep = () => { if (!s) u.defaults = settings; store.save(); };
        const menu = () => tg.edit(chatId, mid, s ? "Settings for this video:" : "Your default settings for new videos:", { reply_markup: kb.menuKeyboard(settings, scope) });
        await answer();
        // aspect values contain ":" (9:16), so the value is everything after the key
        const v = String(q.data).split(":").slice(3).join(":");
        if (action === "set" && kb.CHOICES[key] && kb.CHOICES[key].options.some(([o]) => o === v)) {
            if (v === "custom") { if (!s) return menu(); s.awaiting = "custom"; store.save(); return prompt(chatId, s, "How long? Send seconds (45) or m:ss (1:30)."); }
            settings[key] = key === "resolution" || key === "fps" ? Number(v) : v;
            if (s && key === "duration") settings.durations = [];
            const inWizard = s && s.wizard < kb.WIZARD.length && kb.WIZARD[s.wizard] === key;
            if (inWizard) s.wizard++;
            keep();
            if (inWizard) { await tg.edit(chatId, mid, `${kb.CHOICES[key].title}: ${v === "full" ? "full song" : key === "animation" ? require("./video").ANIMATIONS[v] : v}`); return next(chatId, userId); }
            return menu();
        }
        if (action === "toggle" && key in kb.TOGGLES) { settings[key] = !settings[key]; keep(); return menu(); }
        if (action === "open" && kb.CHOICES[key]) return tg.edit(chatId, mid, `Choose: ${kb.CHOICES[key].title}`, { reply_markup: kb.choiceKeyboard(key, settings[key], scope, true) });
        if (action === "menu") return menu();
        if (scope === "d" && action === "close") return tg.edit(chatId, mid, "✅ Defaults saved.");
        if (!s) return;
        if (action === "confirm") { s.wizard = kb.WIZARD.length; s.awaiting = null; store.save(); return next(chatId, userId); }
        if (action === "ask") {
            s.awaiting = key; store.save();
            const prompts = { start: "Start the song at? (like 0:45, or 0)", end: "End the song at? (like 2:10, or 0 for the end)", volume: "Volume in percent? (0–200)", order: `New image order? Send the numbers 1–${s.images.length}, e.g. ${s.images.map((_, i) => i + 1).reverse().join(" ")}`, durations: `Seconds for each of the ${s.images.length} images, e.g. ${s.images.map(() => 5).join(" ")}` };
            return prompts[key] ? prompt(chatId, s, prompts[key]) : undefined;
        }
        if (action === "discard") { await sessions.reset(userId); return tg.edit(chatId, mid, "Discarded. Send an image to start again."); }
        if (action === "generate") {
            await tg.edit(chatId, mid, "Settings confirmed.");
            return generate(chatId, userId);
        }
    }

    async function onMessage(msg) {
        const userId = msg.from.id, chatId = msg.chat.id, text = String(msg.text || "").trim();
        const cmd = /^\/([a-z_]+)(@\S+)?/i.exec(text);
        if (cmd) return command(msg, userId, cmd[1].toLowerCase());
        const doc = msg.document;
        if (msg.photo) return onImage(msg, userId, msg.photo[msg.photo.length - 1]);
        if (doc && /^image\//.test(doc.mime_type || "")) return onImage(msg, userId, doc);
        const audio = msg.audio || msg.voice || (doc && (/^audio\//.test(doc.mime_type || "") || /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i.test(doc.file_name || "")) ? doc : null);
        if (audio) return onAudio(msg, userId, audio);
        if (doc || msg.video) return say(chatId, "I can use images (JPG, PNG, WEBP) and audio files (MP3, WAV, M4A, AAC, FLAC, OGG).");
        const url = youtubeUrl(text);
        if (url) return onLink(msg, userId, url);
        if (/https?:\/\//i.test(text)) return say(chatId, "That is not a YouTube video link. Send a YouTube link, or the audio file itself.");
        if (text) return typed(msg, userId, text);
    }

    /** One Telegram update. Never throws: whatever goes wrong is told to the sender. */
    async function handle(update) {
        const msg = update.message, q = update.callback_query;
        const from = (msg || q || {}).from, chat = msg ? msg.chat : q && q.message && q.message.chat;
        if (!from || from.is_bot || !chat || chat.type !== "private") return;
        try {
            if (!messages(from.id)) return;
            if (q) await onButton(q);
            else await onMessage(msg);
        } catch (e) {
            logger.warn(`update from a user failed`, e);
            await say(chat.id, "⚠️ " + (e.code !== undefined ? "Telegram had a problem. Please try that again." : logger.redact(e.message).slice(0, 300))).catch(() => {});
        }
    }

    return { handle };
}

module.exports = { createHandlers };

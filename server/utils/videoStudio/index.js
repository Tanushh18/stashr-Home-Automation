/*
 * The video maker inside Stashr's Telegram bot: pictures and a song sent to the bot come back as an MP4 (FFmpeg on this server).
 * utils/telegramBot.js hands over only the updates `wants` claims, and only from the linked chat.
 */
const os = require("os");
const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");
const files = require("./files");
const logger = require("./logger");
const { createStore } = require("./store");
const { createTelegram, PREFIX } = require("./telegram");
const { createSessions } = require("./sessions");
const { createHandlers } = require("./handlers");
const { createQueue } = require("./queue");
const { createRunner } = require("./worker");
const { cleanup } = require("./cleanup");
const { youtubeUrl } = require("./validation");

const num = (v, d) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
function loadConfig(env = process.env) {
    return {
        apiBase: env.TELEGRAM_API_BASE || "https://api.telegram.org",
        dataDir: path.resolve(env.VIDEO_DATA_DIR || path.join(os.homedir(), ".stashr-video")),
        ffmpeg: env.FFMPEG_PATH || "ffmpeg", ffprobe: env.FFPROBE_PATH || "ffprobe",
        concurrency: 1, threads: Math.max(1, num(env.VIDEO_THREADS, 2)),
        maxDuration: num(env.VIDEO_MAX_SEC, 600), maxImages: 20, minFreeMb: num(env.VIDEO_MIN_FREE_MB, 2048),
        jobTimeoutMs: num(env.VIDEO_TIMEOUT_MIN, 30) * 60000, failedRetentionMs: 24 * 3600000, jobsPerHour: num(env.VIDEO_JOBS_PER_HOUR, 12),
        maxDownloadBytes: 20 * 1024 * 1024, maxUploadBytes: 49 * 1024 * 1024
    };
}

/** The bot token of a Stashr account (kept encrypted there; never written by the video maker). */
async function stashrToken(owner) {
    const User = require("../../models/schema");
    const user = await User.findById(owner).select("telegram telegramHookId dataKey name");
    const state = user && await require("../telegramBot").readState(user);
    if (!state || !state.botToken) throw new Error("No Telegram bot is connected for this account.");
    return state.botToken;
}

function createStudio({ config = loadConfig(), tokenOf = stashrToken, overrides = {} } = {}) {
    const dirs = files.paths(config.dataDir);
    const store = createStore(config.dataDir);
    const sessions = createSessions({ store, dirs });
    const bots = new Map(), chains = new Map(), known = new Map();
    function bot(owner, token) {
        const key = `${owner}:${token}`;
        if (!bots.has(key)) {
            const tg = createTelegram({ ...config, token });
            logger.protect(token);
            bots.set(key, { tg, handlers: createHandlers({ tg, owner: String(owner), store, sessions, queue, config, dirs, ...overrides }) });
        }
        return bots.get(key);
    }
    const tgFor = async (owner) => bot(owner, known.get(String(owner)) || await tokenOf(owner)).tg;
    const queue = createQueue({
        store, config, run: createRunner({ tgFor, store, config, dirs }),
        onFailed: async (job) => {
            const tg = await tgFor(job.owner).catch(() => null);
            if (!tg) return;
            const text = `❌ Video ${job.id.slice(0, 6)} failed: ${job.error}`;
            if (job.statusMessageId) await tg.edit(job.chatId, job.statusMessageId, text);
            await tg.send(job.chatId, text + "\nSend the pictures and song again to retry.").catch((e) => logger.warn("could not report a failure", e));
        },
        onCancelled: async (job) => {
            await files.remove(job.dir);
            const tg = await tgFor(job.owner).catch(() => null);
            if (tg) await tg.send(job.chatId, `🛑 Video ${job.id.slice(0, 6)} cancelled.`).catch(() => {});
        }
    });
    let ready = null;
    const available = () => (ready = ready || new Promise((resolve) => execFile(config.ffmpeg, ["-version"], (err) => resolve(!err))));

    /** One update already known to be the video maker's. A user's updates are handled in order. */
    function handle(owner, token, update) {
        known.set(String(owner), token);
        const { tg, handlers } = bot(owner, token);
        const q = update.callback_query;
        let mine = update;
        if (q) mine = { ...update, callback_query: { ...q, data: String(q.data || "").replace(PREFIX, "") } };
        else if (typeof update.message.text === "string") {
            // "/video status" -> "/status"; "/video" alone -> help
            const m = /^\/video(?:@\S+)?(?:\s+(\w+))?/i.exec(update.message.text.trim());
            if (m) mine = { ...update, message: { ...update.message, text: "/" + (m[1] || "help").toLowerCase() } };
        }
        const who = ((q || update.message).from || {}).id;
        const run = (chains.get(who) || Promise.resolve()).then(async () => {
            if (!await available()) return tg.send((q ? q.message : update.message).chat.id, "The video maker is not available on this server (FFmpeg is missing).");
            return handlers.handle(mine);
        }).catch((e) => logger.error("update", e));
        chains.set(who, run);
        return run;
    }

    return { config, dirs, store, sessions, queue, handle, start: async () => { await cleanup({ store, config, dirs }); await queue.recover(); setInterval(() => cleanup({ store, config, dirs }).catch((e) => logger.warn("cleanup", e)), 30 * 60000).unref(); } };
}

let studio = null;
const instance = () => (studio = studio || createStudio());

/** Is this update for the video maker? `pinPending`: Stashr is waiting for a PIN, so typed digits are not ours. */
function wants(update, { pinPending = false, session = null } = {}) {
    const q = update && update.callback_query;
    if (q) return String(q.data || "").startsWith(PREFIX);
    const msg = update && update.message;
    if (!msg) return false;
    const doc = msg.document;
    if (msg.photo || msg.audio || msg.voice) return true;
    if (doc) return /^(image|audio)\//.test(doc.mime_type || "") || /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i.test(doc.file_name || "");
    const text = String(msg.text || "").trim();
    if (!text) return false;
    if (/^\/video(@\S+)?(\s|$)/i.test(text)) return true;
    if (/^https?:\/\/\S+$/i.test(text) && youtubeUrl(text)) return true;
    if (!session || !session.awaiting || text.startsWith("/") || pinPending) return false;
    if (msg.reply_to_message) return msg.reply_to_message.message_id === session.promptId;
    return /^[\d\s:.,%]+$/.test(text);
}

/** Called by the Telegram webhook for the linked chat. true = taken. */
function take(owner, state, update, { pinPending = false } = {}) {
    const from = ((update.callback_query || update.message || {}).from || {}).id;
    const saved = from && (studio || fs.existsSync(path.join(loadConfig().dataDir, "state.json"))) ? instance().store.state.users[from] : null;
    if (!wants(update, { pinPending, session: saved && saved.session })) return false;
    instance().handle(owner, state.botToken, update);
    return true;
}

/** At server start: continue videos that were being made. Does nothing until the maker has been used once. */
function start() {
    if (!fs.existsSync(path.join(loadConfig().dataDir, "state.json"))) return;
    instance().start().catch((e) => logger.error("start", e));
}

module.exports = { createStudio, loadConfig, wants, take, start };

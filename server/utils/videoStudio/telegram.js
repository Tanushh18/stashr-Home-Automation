const fs = require("fs");
const logger = require("./logger");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class TelegramError extends Error {
    constructor(method, code, description) { super(`Telegram ${method}: ${description}`); this.code = code; this.description = description; }
}

/** The few Bot API calls the app needs, with retries for rate limits and network trouble. */
const PREFIX = "vid:";
const mark = (markup) => (markup && markup.inline_keyboard
    ? { ...markup, inline_keyboard: markup.inline_keyboard.map((row) => row.map((b) => (b.callback_data ? { ...b, callback_data: PREFIX + b.callback_data } : b))) }
    : markup);

function createTelegram(config) {
    const base = `${config.apiBase}/bot${config.token}`;

    async function call(method, body, { timeoutMs = 30000, retries = 3, signal } = {}) {
        if (body && body.reply_markup) body = { ...body, reply_markup: mark(body.reply_markup) };
        for (let attempt = 0; ; attempt++) {
            let res, json;
            try {
                const form = typeof body === "function" ? await body() : null;
                res = await fetch(`${base}/${method}`, {
                    method: "POST", ...(form ? { body: form } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) }),
                    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
                });
                json = await res.json();
            } catch (e) {
                if (attempt >= retries || (signal && signal.aborted)) throw new TelegramError(method, 0, "network problem (" + logger.redact(e.cause ? e.cause.code || e.message : e.message) + ")");
                await sleep(1000 * 2 ** attempt);
                continue;
            }
            if (json.ok) return json.result;
            const wait = json.parameters && json.parameters.retry_after;
            if (attempt < retries && (wait || json.error_code >= 500)) { await sleep((wait ? Math.min(wait, 60) : 2 ** attempt) * 1000); continue; }
            throw new TelegramError(method, json.error_code, json.description || "request failed");
        }
    }

    /** Saves a sent file to disk, refusing anything larger than a bot is allowed to fetch. */
    async function download(fileId, dest) {
        const f = await call("getFile", { file_id: fileId });
        if (f.file_size > config.maxDownloadBytes) throw new Error("That file is larger than 20 MB, the most a Telegram bot can receive.");
        const r = await fetch(`${config.apiBase}/file/bot${config.token}/${f.file_path}`, { signal: AbortSignal.timeout(120000) }).catch(() => null);
        if (!r || !r.ok) throw new Error("The file could not be fetched from Telegram. Please send it again.");
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > config.maxDownloadBytes) throw new Error("That file is larger than 20 MB.");
        await fs.promises.writeFile(dest, buf, { mode: 0o600 });
        return buf;
    }

    /** `video` is a path to upload, or { fileId } to send again. */
    async function sendVideo(chatId, video, extra = {}, { signal } = {}) {
        const fields = { chat_id: chatId, supports_streaming: true, ...extra };
        if (video.fileId) return call("sendVideo", { ...fields, video: video.fileId });
        const form = async () => {
            const f = new FormData();
            for (const [k, v] of Object.entries(fields)) f.append(k, typeof v === "object" ? JSON.stringify(v) : String(v));
            f.append("video", await fs.openAsBlob(video.path, { type: "video/mp4" }), "video.mp4");
            return f;
        };
        return call("sendVideo", form, { timeoutMs: 10 * 60000, retries: 3, signal });
    }

    return {
        call, download, sendVideo,
        send: (chatId, text, extra = {}) => call("sendMessage", { chat_id: chatId, text, ...extra }),
        edit: (chatId, messageId, text, extra = {}) => call("editMessageText", { chat_id: chatId, message_id: messageId, text, ...extra }, { retries: 1 })
            .catch((e) => { if (!/not modified|not found|can't be edited/i.test(e.message)) logger.warn("edit failed", e); })
    };
}

module.exports = { createTelegram, TelegramError, PREFIX };

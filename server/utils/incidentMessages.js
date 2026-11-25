/*
 * Server-incident alerts in Telegram, kept in step with the incident itself.
 *  - remember(): an alert that was sent is saved in the notification history with its Telegram message id.
 *  - close():    when the incident ends (the service recovered, or it was resolved from the website or Telegram) the original
 *                alert is edited: its buttons go and it says "Resolved", so an old alert never looks live.
 * Both are best effort: a Telegram or database problem never stops monitoring.
 */
const TelegramNotification = require("../models/TelegramNotification");

/** One incident: the same group, service and type is the same thing (an open event and the event that closes it share this). */
const refOf = (incident) => "incident:" + [incident.groupId, incident.serviceKey, incident.type].join(":");

async function remember(owner, incident, text, messageId) {
    if (!owner || !incident || !Number.isFinite(Number(messageId))) return false;
    try {
        await TelegramNotification.create({
            owner, category: "servers", title: String(incident.serviceName || "").slice(0, 120), body: String(text || "").slice(0, 3900),
            dedupeKey: "incident:" + incident.id, status: "sent", attempts: 1, sentAt: new Date(), ref: refOf(incident).slice(0, 240), messageId: Number(messageId)
        });
        return true;
    } catch { return false; }
}

/** Edits every still-open alert of this incident ("note" goes under the original text) and marks it closed. Returns how many were closed. */
async function close(owner, config, incident, note, { fetchImpl = globalThis.fetch } = {}) {
    try {
        const rows = await TelegramNotification.find({ owner, ref: refOf(incident).slice(0, 240), resolvedAt: null }).lean();
        if (!rows.length) return 0;
        const token = config && config.notifications && config.notifications.telegramBotToken;
        const chatId = config && config.notifications && config.notifications.telegramChatId;
        let closed = 0;
        for (const row of rows) {
            if (token && chatId && row.messageId) {
                try {
                    await fetchImpl("https://api.telegram.org/bot" + token + "/editMessageText", {
                        method: "POST", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ chat_id: chatId, message_id: row.messageId, text: (String(row.body || "") + "\n\n" + String(note || "✅ Resolved")).slice(0, 4000), disable_web_page_preview: true, reply_markup: { inline_keyboard: [] } }),
                        signal: AbortSignal.timeout(8000)
                    });
                } catch { /* the message may be gone or too old to edit: the record is still closed */ }
            }
            await TelegramNotification.updateOne({ _id: row._id }, { $set: { resolvedAt: new Date() } });
            closed++;
        }
        return closed;
    } catch { return 0; }
}

module.exports = { refOf, remember, close };

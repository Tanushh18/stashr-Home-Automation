const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

const incidentMessages = require("../utils/incidentMessages");
const TelegramNotification = require("../models/TelegramNotification");

let mongo, owner;
before(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); await TelegramNotification.init(); });
after(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => { owner = new mongoose.Types.ObjectId(); await TelegramNotification.deleteMany({}); });

const incident = (over = {}) => ({ id: "11111111-1111-1111-1111-111111111111", groupId: "g1", serviceKey: "acc:srv-1", serviceName: "api", type: "health", severity: "critical", state: "open", ...over });
const config = { notifications: { telegramBotToken: "123:abc", telegramChatId: "42" } };
const fakeFetch = () => { const calls = []; const fn = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true, json: async () => ({ ok: true }) }; }; fn.calls = calls; return fn; };

describe("a server alert is remembered and closed when the incident ends", () => {
    test("a sent alert is saved in the history with its Telegram message", async () => {
        assert.equal(await incidentMessages.remember(owner, incident(), "🚨 api — DOWN", 77), true);
        const row = await TelegramNotification.findOne({ owner }).lean();
        assert.equal(row.category, "servers");
        assert.equal(row.status, "sent");
        assert.equal(row.messageId, 77);
        assert.equal(row.ref, "incident:g1:acc:srv-1:health");
        assert.equal(row.resolvedAt, null);
    });

    test("without a message id nothing is saved (the alert never reached Telegram)", async () => {
        assert.equal(await incidentMessages.remember(owner, incident(), "x", undefined), false);
        assert.equal(await TelegramNotification.countDocuments({ owner }), 0);
    });

    test("closing edits the original message: its buttons go and it says why, and the record is marked closed", async () => {
        await incidentMessages.remember(owner, incident(), "🚨 api — DOWN", 77);
        const f = fakeFetch();
        // The closing event has another id but the same group, service and type.
        const closed = await incidentMessages.close(owner, config, incident({ id: "22222222-2222-2222-2222-222222222222", state: "resolved" }), "✅ Recovered after 4 min", { fetchImpl: f });
        assert.equal(closed, 1);
        assert.equal(f.calls.length, 1);
        assert.match(f.calls[0].url, /bot123:abc\/editMessageText$/);
        assert.equal(f.calls[0].body.message_id, 77);
        assert.equal(f.calls[0].body.chat_id, "42");
        assert.match(f.calls[0].body.text, /🚨 api — DOWN\n\n✅ Recovered after 4 min/);
        assert.deepEqual(f.calls[0].body.reply_markup, { inline_keyboard: [] });
        assert.ok((await TelegramNotification.findOne({ owner }).lean()).resolvedAt);
    });

    test("closing twice edits once; an incident with no saved alert is ignored", async () => {
        await incidentMessages.remember(owner, incident(), "🚨 api — DOWN", 77);
        const f = fakeFetch();
        assert.equal(await incidentMessages.close(owner, config, incident(), "ok", { fetchImpl: f }), 1);
        assert.equal(await incidentMessages.close(owner, config, incident(), "ok", { fetchImpl: f }), 0);
        assert.equal(await incidentMessages.close(owner, config, incident({ serviceKey: "other" }), "ok", { fetchImpl: f }), 0);
        assert.equal(f.calls.length, 1);
    });

    test("a Telegram failure still closes the record and never throws", async () => {
        await incidentMessages.remember(owner, incident(), "🚨 api — DOWN", 77);
        const closed = await incidentMessages.close(owner, config, incident(), "ok", { fetchImpl: async () => { throw new Error("offline"); } });
        assert.equal(closed, 1);
        assert.ok((await TelegramNotification.findOne({ owner }).lean()).resolvedAt);
    });

    test("an alert for a later outage of the same service is separate from the closed one", async () => {
        await incidentMessages.remember(owner, incident(), "first", 1);
        await incidentMessages.close(owner, config, incident(), "ok", { fetchImpl: fakeFetch() });
        await incidentMessages.remember(owner, incident({ id: "33333333-3333-3333-3333-333333333333" }), "second", 2);
        const f = fakeFetch();
        assert.equal(await incidentMessages.close(owner, config, incident(), "ok", { fetchImpl: f }), 1);
        assert.equal(f.calls[0].body.message_id, 2);
    });
});

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";

const menu = require("../utils/telegramMenu");
const catalog = require("../utils/telegramCatalog");

const NOW = Date.parse("2026-11-25T08:00:00Z");           // 13:30 in India
const HOME = { lat: 28.6139, lon: 77.2090, radius: 200 };
// A phone as the server stores it: person, last seen, and its status with the location, battery and activity.
const phone = (id, person, lat, lon, ageMin, extra = {}) => ({
    _id: id, person, name: person, kind: "phone", lastSeen: new Date(NOW - ageMin * 60000),
    status: { location: { lat, lon, at: NOW - ageMin * 60000, acc: 20, act: extra.act || "still" }, battery: { pct: extra.pct ?? 80, charging: Boolean(extra.charging) } }
});

describe("the ☰ More panel", () => {
    test("four groups, and no screen has more than six command buttons", () => {
        const main = menu.mainView();
        const labels = main.reply_markup.inline_keyboard.flat().map((b) => b.text);
        assert.equal(labels.filter((t) => t !== "✖ Close").length, 4);
        for (const key of Object.keys(menu.PAGES)) {
            const page = menu.pageView(key);
            const run = page.reply_markup.inline_keyboard.flat().filter((b) => b.callback_data.startsWith("mn:run:"));
            assert.ok(run.length >= 1 && run.length <= 6, `${key} has ${run.length}`);
            assert.ok(page.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "mn:main"), `${key} has a Back button`);
        }
    });

    test("every button runs a real command from the catalog", () => {
        const all = new Set(catalog.ALL_COMMANDS.map((c) => c.command));
        for (const cmd of menu.RUNNABLE) assert.ok(all.has(cmd), `/${cmd} is not a command`);
    });

    test("a command button asks the bot to run it; an unknown one is refused", async () => {
        assert.deepEqual(await menu.callback("owner", "mn:run:servers"), { run: "servers" });
        assert.equal((await menu.callback("owner", "mn:run:rm-rf")).run, undefined);
    });

    test("the slash menu is short", () => {
        assert.ok(catalog.BOT_COMMANDS.length <= 8);
        assert.ok(catalog.BOT_COMMANDS.some((c) => c.command === "family"));
    });
});

describe("the family card", () => {
    const phones = [
        phone("a".repeat(24), "Tanush", 28.6139, 77.2090, 1),                                  // at home, fresh
        phone("b".repeat(24), "Mukta Parveen", 28.7041, 77.1025, 3, { act: "drive", pct: 45 }), // away, driving
        phone("c".repeat(24), "Dad", 28.5355, 77.3910, 90)                                      // away, old fix
    ];

    test("distances are from the phone named like the account owner", () => {
        const model = menu.buildFamily({ phones, homeSpot: HOME, now: NOW, userName: "Tanush Kumar" });
        assert.equal(model.me.name, "Tanush");
        const card = menu.familyCard(model, { now: NOW });
        assert.match(card.text, /Family now/);
        assert.match(card.text, /Distances are from Tanush's phone/);
        assert.match(card.text, /your phone/);
        assert.match(card.text, /Mukta/);
        assert.match(card.text, /km from you/);
        assert.match(card.text, /🔋45%/);
    });

    test("an old fix is marked, not shown as the present", () => {
        const card = menu.familyCard(menu.buildFamily({ phones, homeSpot: HOME, now: NOW, userName: "Tanush" }), { now: NOW });
        assert.match(card.text, /last fix/);
    });

    test("with no name match the freshest phone is 'yours', and a button switches the phone", () => {
        const model = menu.buildFamily({ phones, homeSpot: HOME, now: NOW, userName: "Nobody" });
        assert.equal(model.me.name, "Tanush");                          // the freshest fix
        const card = menu.familyCard(model, { now: NOW });
        const switchBtn = card.reply_markup.inline_keyboard.flat().find((b) => b.callback_data.startsWith("fm:from:"));
        assert.ok(switchBtn, "a measure-from button");
        const other = menu.buildFamily({ phones, homeSpot: HOME, now: NOW, fromId: switchBtn.callback_data.split(":")[2] });
        assert.notEqual(other.me.id, model.me.id);
    });

    test("callback data fits Telegram's 64-byte limit", () => {
        const card = menu.familyCard(menu.buildFamily({ phones, homeSpot: HOME, now: NOW, userName: "Tanush" }), { now: NOW });
        for (const b of card.reply_markup.inline_keyboard.flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
    });

    test("no phones paired: a clear message", () => {
        const card = menu.familyCard(menu.buildFamily({ phones: [], homeSpot: HOME, now: NOW }), { now: NOW });
        assert.match(card.text, /No family phones/);
    });

    test("distance reads in metres up close and kilometres further away", () => {
        assert.equal(menu.fmtDist(240), "240 m");
        assert.equal(menu.fmtDist(2300), "2.3 km");
    });
});

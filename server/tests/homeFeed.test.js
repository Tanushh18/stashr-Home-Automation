const { describe, test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

const feed = require("../utils/homeFeed");
const automation = require("../utils/homeAutomation");
const homeReport = require("../utils/homeReport");
const { record } = require("../utils/homeEvents");
const HomeEvent = require("../models/homeEvent");
const HomeSettings = require("../models/homeSettings");
const TelegramNotification = require("../models/TelegramNotification");

const NOON = new Date("2026-11-23T14:00:00+05:30").getTime();           // 2 pm, outside the default night window
const NIGHT = new Date("2026-11-23T02:00:00+05:30").getTime();
let mongo, owner;
const sent = [];
const keys = [];
let realSend, realReport, reportCalls;

before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    realSend = automation.sendTelegram; realReport = homeReport.sendReport;
    automation.sendTelegram = async (o, text, options = {}) => { sent.push(text); keys.push(options.dedupeKey); return true; };
    homeReport.sendReport = async (...a) => { reportCalls.push(a); return true; };
});
after(async () => { automation.sendTelegram = realSend; homeReport.sendReport = realReport; await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
    sent.length = 0; keys.length = 0; reportCalls = [];
    owner = new mongoose.Types.ObjectId();
    await HomeSettings.create({ owner });
    await HomeEvent.deleteMany({}); await TelegramNotification.deleteMany({});
    feed._reset();
});

const ev = (kind, text, extra = {}) => ({ owner, kind, text, ...extra });
const say = (e, now = NOON) => feed.deliver(owner, { kind: e.kind, text: e.text, at: now, person: e.person, notify: e.notify }, { now });

describe("which things matter", () => {
    test("the kinds are sorted: urgent at once, people and places as a line, the small stuff for the note, the noisy stuff never", () => {
        for (const k of ["camera", "place_failed", "empty_home", "lan_new"]) assert.equal(feed.tierOf(k), "urgent", k);
        for (const k of ["arrived", "eta", "place_left", "learned_arrived", "tv_limit", "offline"]) assert.equal(feed.tierOf(k), "normal", k);
        for (const k of ["online", "standby", "movie_added", "upload", "paired"]) assert.equal(feed.tierOf(k), "low", k);
        for (const k of ["lan_joined", "lan_left", "place_state", "learned_home", "room_change"]) assert.equal(feed.tierOf(k), "timeline", k);
        assert.equal(feed.tierOf("something_new", true), "normal");           // asked to notify
        assert.equal(feed.tierOf("something_new", false), "low");
    });

    test("quiet, balanced and everything", () => {
        assert.equal(feed.plan("normal", "arrived", "quiet"), "now");
        assert.equal(feed.plan("normal", "tv_limit", "quiet"), "never");
        assert.equal(feed.plan("urgent", "camera", "quiet"), "now");
        assert.equal(feed.plan("low", "online", "quiet"), "never");
        assert.equal(feed.plan("low", "online", "balanced"), "note");
        assert.equal(feed.plan("normal", "tv_limit", "balanced"), "now");
        assert.equal(feed.plan("low", "online", "everything"), "now");
        assert.equal(feed.plan("timeline", "lan_joined", "everything"), "never");
        assert.equal(feed.detailOf({ alerts: { detail: "everything" } }), "everything");
        assert.equal(feed.detailOf({ alerts: { everything: false } }), "quiet");     // the old switch
        assert.equal(feed.detailOf({ alerts: { everything: true } }), "balanced");
        assert.equal(feed.detailOf({}), "balanced");
    });
});

describe("the words", () => {
    const at = new Date("2026-11-23T15:41:00+05:30").getTime();
    test("an update is one friendly line with the time, never a report", () => {
        const l = (kind, text) => feed.line(kind, text, { at });
        assert.equal(l("arrived", "Open the door: Parveen (with Tanush A38) arrived home"), "🔑 Parveen (with Tanush A38) has reached home. Open the door · <i>3:41 pm</i>");
        assert.equal(l("eta", "Parveen is arriving in 10 mins"), "🚗 Parveen will be home in about 10 min · <i>3:41 pm</i>");
        assert.equal(l("eta", "Parveen is about to arrive"), "🚗 Parveen is almost home · <i>3:41 pm</i>");
        assert.equal(l("presence_away", "⚪ Parveen left home (2.1 km away)"), "👋 Parveen left home (2.1 km away) · <i>3:41 pm</i>");
        assert.equal(l("learned_arrived", "📍 Parveen reached Office · 15:41 · 94% sure"), "📍 Parveen reached Office · 94% sure · <i>3:41 pm</i>");
        assert.equal(l("learned_left", "🚪 Parveen left Office · 18:02 · stayed 8 h 30 min"), "🚪 Parveen left Office · stayed 8 h 30 min · <i>3:41 pm</i>");
        assert.equal(l("offline", "⚠️ Home tablet disconnected (no signal since 15:30)"), "⚠️ Home tablet disconnected · <i>3:41 pm</i>");
        assert.equal(l("online", "Living room TV turned on"), "📺 Living room TV turned on · <i>3:41 pm</i>");
        assert.equal(l("movie_added", "Movie on the USB drive: Jailer 2.mkv"), "🎬 Movie added: Jailer 2.mkv · <i>3:41 pm</i>");
        for (const x of [l("arrived", "Open the door: A arrived home"), l("camera", "📸 Movement at the door")]) { assert.ok(!/STASHR HOME|Last 24 hours|WHO IS HOME|━|📣/.test(x), x); }
        assert.equal(l("camera", "📸 Movement at the door"), "📸 Movement at the door · <i>3:41 pm</i>");
        assert.match(l("arrived", "Open the door: <b>X</b> arrived home"), /&lt;b&gt;/);                        // never raw markup from a name
    });

    test("the time is 12-hour in the household's time zone", () => {
        assert.equal(feed.humanTime(new Date("2026-11-23T09:05:00+05:30").getTime(), "Asia/Kolkata"), "9:05 am");
        assert.equal(feed.humanTime(new Date("2026-11-23T00:10:00+05:30").getTime(), "Asia/Kolkata"), "12:10 am");
        assert.equal(feed.humanTime(new Date("2026-11-23T12:00:00+05:30").getTime(), "Asia/Kolkata"), "12:00 pm");
        assert.equal(feed.humanTime(Date.UTC(2026, 10, 23, 12, 0), "America/New_York"), "7:00 am");
    });

    test("the quiet note folds repeats, keeps eight lines, and says how many more", () => {
        const base = NOON - 50 * 60000;
        const items = [];
        for (let i = 0; i < 4; i++) items.push({ at: base + i * 60000, kind: "online", text: "Living room TV turned on" });
        for (let i = 0; i < 10; i++) items.push({ at: base + 10 * 60000 + i * 60000, kind: "movie_added", text: `Movie on the USB drive: Film ${i}.mkv` });
        const text = feed.note(items, { now: NOON });
        assert.match(text, /^🗒 <b>Quietly noted<\/b> · past hour\n/);
        assert.match(text, /Living room TV turned on|Film 9\.mkv/);
        assert.equal(text.split("\n").filter((x) => x.startsWith("🎬") || x.startsWith("📺")).length, 8);
        assert.match(text, /…and 3 more on the Home timeline\./);
        const folded = feed.note(items.slice(0, 4), { now: NOON });
        assert.match(folded, /Living room TV turned on ×4/);
        assert.equal(folded.split("\n").length, 2);
    });
});

describe("what reaches Telegram", () => {
    test("someone reaching home is one short line, never the full report, and it is on the timeline too", async () => {
        await record({ ...ev("arrived", "Open the door: Parveen arrived home"), notify: true });
        assert.equal(sent.length, 1);
        assert.match(sent[0], /^🔑 Parveen has reached home\. Open the door · <i>\d{1,2}:\d\d [ap]m<\/i>$/);
        assert.equal(reportCalls.length, 0);                                              // the full report is only for /report, /week and the briefs
        assert.equal(await HomeEvent.countDocuments({ kind: "arrived" }), 1);
    });

    test("the small things wait and go out together as one note", async () => {
        assert.equal(await say(ev("online", "Living room TV turned on")), "held");
        assert.equal(await say(ev("movie_added", "Movie on the USB drive: Jailer 2.mkv")), "held");
        assert.equal(await say(ev("online", "Living room TV turned on")), "dropped");     // already held
        assert.equal(sent.length, 0);
        assert.equal(await TelegramNotification.countDocuments({ owner, status: "held" }), 2);
        assert.equal(await feed.flush(owner, { now: NOON + 5 * 60000 }), 0);               // too soon: under an hour and few
        assert.equal(await feed.flush(owner, { now: NOON + 61 * 60000 }), 2);
        assert.equal(sent.length, 1);
        assert.match(sent[0], /Quietly noted/);
        assert.match(sent[0], /Living room TV turned on/);
        assert.match(sent[0], /Movie added: Jailer 2\.mkv/);
        assert.equal(await TelegramNotification.countDocuments({ owner, status: "held" }), 0);
        assert.equal(await TelegramNotification.countDocuments({ owner, status: "sent" }), 2);
        assert.equal(await feed.flush(owner, { now: NOON + 120 * 60000 }), 0);              // nothing left: no empty note
    });

    test("a dozen small things do not wait the full hour", async () => {
        for (let i = 0; i < 12; i++) await say(ev("movie_added", `Movie on the USB drive: Film ${i}.mkv`));
        assert.equal(await feed.flush(owner, { now: NOON + 60000 }), 12);
        assert.equal(sent.length, 1);
    });

    test("the same line is not sent twice within 15 minutes, but is again later", async () => {
        assert.equal(await say(ev("presence_away", "⚪ Parveen left home (0.7 km away)")), "sent");
        assert.equal(await say(ev("presence_away", "⚪ Parveen left home (0.7 km away)"), NOON + 5 * 60000), "dropped");
        assert.equal(await say(ev("presence_away", "⚪ Parveen left home (0.7 km away)"), NOON + 20 * 60000), "sent");
        assert.equal(sent.length, 2);
    });

    test("every line carries a stable key for the history, so a restart or a second server cannot send the same line again", async () => {
        const line = "⚪ Parveen left home (0.7 km away)";
        await say(ev("presence_away", line), NOON);
        feed._reset();                                                    // as after a restart: the memory is gone
        await say(ev("presence_away", line), NOON + 60000);               // the same line, a minute later, in the same quarter of an hour
        assert.equal(keys.length, 2);
        assert.ok(keys[0] && keys[0] === keys[1]);                        // the same key: the history's unique index drops the second one
        await say(ev("presence_away", line), NOON + 20 * 60000);
        assert.notEqual(keys[2], keys[0]);                                // a later quarter of an hour may say it again
        await say(ev("presence_away", "⚪ Mukta left home (0.7 km away)"), NOON + 21 * 60000);
        assert.notEqual(keys[3], keys[2]);                                // another line is another key
    });

    test("no more than six lines an hour: the rest join the next note, urgent ones always go", async () => {
        const outcomes = [];
        for (let i = 0; i < 8; i++) outcomes.push(await say(ev("tv_limit", `TV time today is ${i} h, past the limit.`), NOON + i * 1000));
        assert.deepEqual(outcomes, ["sent", "sent", "sent", "sent", "sent", "sent", "held", "held"]);
        assert.equal(await say(ev("camera", "📸 Movement at the door"), NOON + 9000), "sent");      // urgent: never held
        assert.equal(await say(ev("tv_limit", "TV time today is 99 h, past the limit."), NOON + 3600000 + 5000), "sent");   // an hour later: room again
        assert.equal(await feed.flush(owner, { now: NOON + 2 * 3600000 }), 2);
        assert.match(sent[sent.length - 1], /Quietly noted/);
    });

    test("quiet sends only urgent things and people coming and going; everything sends the small things at once", async () => {
        await HomeSettings.updateOne({ owner }, { $set: { "alerts.detail": "quiet" } });
        assert.equal(await say(ev("online", "Living room TV turned on")), "dropped");
        assert.equal(await say(ev("tv_limit", "TV time is past the limit.")), "dropped");
        assert.equal(await say(ev("learned_arrived", "📍 Parveen reached Office · 9:56 · 90% sure")), "sent");
        assert.equal(await say(ev("camera", "📸 Movement at the door")), "sent");
        assert.equal(await TelegramNotification.countDocuments({ owner, status: "held" }), 0);
        await HomeSettings.updateOne({ owner }, { $set: { "alerts.detail": "everything" } });
        assert.equal(await say(ev("online", "Living room TV turned on")), "sent");
        await HomeSettings.updateOne({ owner }, { $set: { "alerts.detail": "balanced", "alerts.everything": false } });          // an explicit detail wins over the old switch
        assert.equal(await say(ev("online", "Living room TV turned on"), NOON + 3600000), "held");
    });

    test("an old account with the 'every update' switch off is quiet", async () => {
        await HomeSettings.collection.updateOne({ owner }, { $unset: { "alerts.detail": "" }, $set: { "alerts.everything": false } });
        assert.equal(await say(ev("online", "Living room TV turned on")), "dropped");
        assert.equal(await say(ev("presence_home", "Parveen came home")), "sent");
    });

    test("the noisy things stay on the timeline only", async () => {
        await record(ev("lan_joined", "Parveen-s-M36.hgu_lan joined the Wi-Fi"));
        await record(ev("lan_left", "Parveen-s-M36.hgu_lan left the Wi-Fi"));
        await record(ev("learned_home", "📍 Parveen reached Home · 9:00 am"));
        assert.equal(sent.length, 0);
        assert.equal(await TelegramNotification.countDocuments({ owner }), 0);
        assert.equal(await HomeEvent.countDocuments({}), 3);
    });

    test("through the night the small things wait, but a person at the door and an urgent thing do not", async () => {
        for (let i = 0; i < 12; i++) await say(ev("movie_added", `Movie on the USB drive: Film ${i}.mkv`), NIGHT);
        assert.equal(await feed.flush(owner, { now: NIGHT + 2 * 3600000 }), 0);             // 4 am: still the night window (until 5 am)
        assert.equal(await say(ev("arrived", "Open the door: Parveen arrived home"), NIGHT + 3600000), "sent");
        assert.equal(await say(ev("camera", "📸 Movement at the door"), NIGHT + 3600000), "sent");
        assert.equal(await feed.flush(owner, { now: new Date("2026-11-23T06:30:00+05:30").getTime() }), 12);               // after the night: one note
        assert.equal(sent.filter((x) => /Quietly noted/.test(x)).length, 1);
    });

    test("the minute-by-minute tick sends a note for things held over an hour, once", async () => {
        const old = NOON - 2 * 3600000;
        await feed.hold(owner, { kind: "online", text: "Living room TV turned on", at: old }, "Asia/Kolkata");
        await feed.hold(owner, { kind: "movie_added", text: "Movie on the USB drive: A.mkv", at: old + 60000 }, "Asia/Kolkata");
        await feed.tickAll(NOON);
        assert.equal(sent.length, 1);
        await feed.tickAll(NOON + 60000);
        assert.equal(sent.length, 1);
        assert.match(sent[0], /last 2 hours/);
    });

    test("when Telegram does not take the note, the things stay held and are tried again", async () => {
        await feed.hold(owner, { kind: "online", text: "Living room TV turned on", at: NOON - 2 * 3600000 }, "Asia/Kolkata");
        automation.sendTelegram = async () => false;
        assert.equal(await feed.flush(owner, { now: NOON }), 0);
        assert.equal(await TelegramNotification.countDocuments({ owner, status: "held" }), 1);
        automation.sendTelegram = async (o, t) => { sent.push(t); return true; };
        assert.equal(await feed.flush(owner, { now: NOON + 60000 }), 1);
    });
});

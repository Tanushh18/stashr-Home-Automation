const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

process.env.SECRET_KEY = "test-secret"; process.env.CRYPTO_SECRET_KEY = "test-crypto-secret"; process.env.HOME_ROUTING = "off";
const HomeDevice = require("../models/homeDevice");
const Bill = require("../models/bill");
const BillSettings = require("../models/billSettings");
const Vehicle = require("../models/vehicle");
const bwa = require("../utils/billsWhatsapp");
const pq = require("../utils/pendingQueue");

// 10:30 India time on 5 Dec 2026; 08:00 the same day
const AT_1030 = Date.parse("2026-12-05T05:00:00Z");
const AT_0800 = Date.parse("2026-12-05T02:30:00Z");

describe("Telegram /queue: what is still pending", () => {
    let mongo;
    const owner = new mongoose.Types.ObjectId();
    beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
    afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
    beforeEach(async () => {
        for (const M of [HomeDevice, Bill, BillSettings, Vehicle, Vehicle.Settings]) await M.deleteMany({});
        await BillSettings.create({ owner, group: "Family", days: [3, 1, 0] });
        await Bill.create({ owner, name: "Electricity", dueDate: "2026-12-06", amount: 1200 });            // due tomorrow
        await Bill.create({ owner, name: "Far away", dueDate: "2027-01-20" });                             // nothing due yet
        await Vehicle.create({ owner, name: "Creta", docs: [{ type: "insurance", expiresOn: "2026-12-12" }] }); // 7 days left
    });
    const tablet = (extra) => HomeDevice.create({ owner, name: "Hall tablet", kind: "hub", status: { agent: "stashr-hub" }, ...extra });

    test("tablet in tablet mode: WhatsApp reminders wait for it, Telegram ones do not need it", async () => {
        await tablet({ standby: true, online: false, lastSeen: new Date(AT_1030 - 3 * 3600000) });
        const p = await pq.pendingOf(owner, AT_1030);
        expect(p.tablets[0].state).toBe("standby");
        expect(p.tabletUp).toBe(false);
        expect(p.whatsapp.map((w) => w.text)).toEqual(["Electricity: due tomorrow", "Creta Insurance: expires in 7d"]);
        expect(p.telegram.map((t) => t.text).sort()).toEqual(["Creta Insurance: expires in 7d", "Electricity: due tomorrow"]);
        const text = pq.queueText(p, AT_1030);
        expect(text).toContain("tablet mode (Stashr off)");
        expect(text).toContain("last seen 3 h ago");
        expect(text).toContain("Waiting for the tablet");
        expect(text).toContain("Electricity: due tomorrow → Family");
    });

    test("work queued on the tablet is listed; done work and sent reminders are not", async () => {
        await tablet({ online: true, lastSeen: new Date(AT_1030 - 30000), commands: [
            { id: "a", type: "send_whatsapp", args: { group: "Family", text: "🧾 Bill reminder: Gas" }, status: "pending", createdAt: new Date(AT_1030 - 5 * 60000) },
            { id: "b", type: "send_whatsapp", args: { group: "Family", text: "old" }, status: "done", createdAt: new Date(AT_1030 - 3600000) }
        ] });
        await Bill.updateOne({ name: "Electricity" }, { $set: { waSent: ["1"], notifiedDay: "2026-12-05" } });
        const p = await pq.pendingOf(owner, AT_1030);
        expect(p.tabletUp).toBe(true);
        expect(p.commands.length).toBe(1);
        expect(p.commands[0].label).toContain("WhatsApp to Family: 🧾 Bill reminder: Gas");
        expect(p.whatsapp.map((w) => w.kind)).toEqual(["vehicle"]);
        expect(p.telegram.map((t) => t.kind)).toEqual(["vehicle"]);
        expect(pq.queueText(p, AT_1030)).toContain("5 min ago");
    });

    test("before 9 AM it says when they go; with nothing pending it says so", async () => {
        const early = pq.queueText(await pq.pendingOf(owner, AT_0800), AT_0800);
        expect(early).toContain("They go from 9 AM.");
        expect(early).toContain("They come at 9 AM");
        await Bill.deleteMany({}); await Vehicle.deleteMany({});
        const none = pq.queueText(await pq.pendingOf(owner, AT_1030), AT_1030);
        expect(none).toContain("Tablet:</b> none linked");
        expect(none.match(/Nothing waiting\./g).length).toBe(3);
    });

    test("a reminder the tablet could not take stays in the queue view until it is sent", async () => {
        await tablet({ standby: true, online: false });
        expect(await bwa.groupTick({ now: AT_1030 })).toBe(0);                     // tablet off: nothing handed over
        expect((await pq.pendingOf(owner, AT_1030)).whatsapp.some((w) => w.kind === "bill")).toBe(true);
        await bwa.groupTick({ now: AT_1030, send: async () => true });             // tablet back: it goes
        expect((await pq.pendingOf(owner, AT_1030)).whatsapp.some((w) => w.kind === "bill")).toBe(false);
    });

    test("names with markup are escaped", async () => {
        await Bill.create({ owner, name: "<b>x</b>", dueDate: "2026-12-05" });
        expect(pq.queueText(await pq.pendingOf(owner, AT_1030), AT_1030)).toContain("&lt;b&gt;x&lt;/b&gt;");
    });
});

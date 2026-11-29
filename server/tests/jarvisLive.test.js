const { test, describe } = require("node:test");
const assert = require("node:assert");
const pro = require("../utils/jarvisProactive");
const live = require("../utils/jarvisLive");
const jarvis = require("../utils/jarvis");

describe("jarvis live and proactive", () => {
    test("quiet hours cross midnight", () => {
        const p = pro.settingsOf({});
        assert.strictEqual(pro.quiet(23 * 60, p), true);
        assert.strictEqual(pro.quiet(6 * 60, p), true);
        assert.strictEqual(pro.quiet(12 * 60, p), false);
        assert.strictEqual(pro.quiet(12 * 60, pro.settingsOf({ jarvis: { proactive: { quietFrom: "12:00", quietTo: "13:00" } } })), true);
    });
    test("server changes: what went down and what came back", () => {
        const d = (own, sites) => ({ own: { down: own }, sites: { down: sites.map((name) => ({ name })) } });
        assert.deepStrictEqual(pro.serverChanges(d([], ["A"]), d(["Oracle"], [])), { down: ["Oracle"], back: ["A"] });
        assert.deepStrictEqual(pro.serverChanges(null, d([], ["A"])), { down: ["A"], back: [] });
    });
    test("the spoken server report", () => {
        const t = live.sayServers({ own: { up: 7, total: 7, parked: 0, down: [] }, oracle: { cpu: 12, mem: 40 }, hot: [], sites: { up: 7, total: 8, down: [{ name: "WeCode", why: "error 503" }], slow: [] } });
        assert.strictEqual(t, "I just checked everything. Stashr servers: 7 of 7 answered OK. The Oracle server is at 12 percent CPU and 40 percent memory, comfortable. Websites: 7 of 8 are up. Down: WeCode (error 503).");
    });
    test("a slow live check is acknowledged at once", () => {
        assert.strictEqual(jarvis.ackFor({ tool: "stashr_do", args: { action: "servers_check_now" } }), "Checking every server now.");
        assert.strictEqual(jarvis.ackFor({ tool: "stashr_do", args: { action: "automations_list" } }), "");
        assert.strictEqual(jarvis.ackFor({ tool: "where_is", args: { person: "" } }, { phones: [{ _id: 1, name: "A38", person: "Tanush" }] }), "Locating everyone now.");
    });
    test("am/pm times", () => {
        assert.strictEqual(live.ampm("09:25"), "9:25 AM");
        assert.strictEqual(live.ampm("18:00"), "6 PM");
    });
});

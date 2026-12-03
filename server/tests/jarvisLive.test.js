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

describe("jarvis controls the Mac", () => {
    const t = (q) => { const r = jarvis.intentOf(q, { phones: [], aliases: {} }); return r && [r.args.action, r.args.text || r.args.value || ""]; };
    test("Mac commands by their words", () => {
        assert.deepStrictEqual(t("lock my mac"), ["mac_lock", ""]);
        assert.deepStrictEqual(t("mute the laptop"), ["mac_volume", "mute"]);
        assert.deepStrictEqual(t("set mac volume to 30"), ["mac_volume", "30"]);
        assert.deepStrictEqual(t("open spotify on my mac"), ["mac_open_app", "spotify"]);
        assert.deepStrictEqual(t("close chrome on my laptop"), ["mac_quit_app", "chrome"]);
        assert.deepStrictEqual(t("open github.com on my mac"), ["mac_open_url", "github.com"]);
        assert.deepStrictEqual(t("take a screenshot on my mac"), ["mac_screenshot", ""]);
        assert.deepStrictEqual(t("say hello sir on my mac"), ["mac_say", "hello sir"]);
        assert.strictEqual(t("play arijit songs on my laptop"), null);          // music tools find the video first
    });
    test("an offline Mac says how to connect it", async () => {
        const acts = require("../utils/jarvisActions");
        const out = await acts.ACTION.mac_lock.run({ owner: "nobody", args: {} });
        assert.match(out, /isn't connected/);
    });
});

describe("jarvis rules made by talking", () => {
    const R = require("../utils/jarvisRules");
    test("a rule sentence becomes trigger and actions", () => {
        assert.deepStrictEqual(R.parse("When Papa reaches Office, tell Mummy he reached and turn off the TV"), { personSaid: "Papa", placeSaid: "Office", event: "arrive", actions: ["tell Mummy he reached", "turn off the TV"] });
        assert.strictEqual(R.parse("when mukta leaves home then lock my mac").event, "leave");
        assert.deepStrictEqual(R.parse("jab papa office pahunche to mummy ko bolo papa pahunch gaye").actions, ["mummy ko bolo papa pahunch gaye"]);
        assert.strictEqual(R.parse("remind me when papa reaches office"), null);
    });
    test("each action is something Jarvis can run by itself", () => {
        const ctx = { phones: [], aliases: {} };
        assert.strictEqual(R.callFor("lock my mac", ctx).args.action, "mac_lock");
        assert.strictEqual(R.callFor("turn off the TV", ctx).tool, "home");
        assert.deepStrictEqual(R.callFor("mummy ko bolo papa pahunch gaye", ctx).args, { action: "send_whatsapp", to: "mummy", text: "papa pahunch gaye" });
        assert.strictEqual(R.callFor("do my taxes", ctx), null);
    });
    test("the person and place are matched to known names", () => {
        const r = R.resolve({ personSaid: "papa", placeSaid: "office" }, { phones: [{ person: "Parveen" }, { person: "Mukta" }], places: ["Home", "Office"], aliases: { papa: "Parveen" } });
        assert.deepStrictEqual(r, { person: "Parveen", place: "Office" });
    });
    test("a rule sentence is routed to the rule maker", () => {
        assert.strictEqual(jarvis.intentOf("When Papa reaches Office, tell Mummy he reached", { phones: [], aliases: {} }).args.action, "rule_add");
    });
});

describe("jarvis learns instant rules from its own answers", () => {
    const L = require("../utils/jarvisLearn");
    const turn = (text, name, args, at = new Date()) => ({ messages: [{ role: "system", content: "x" }, { role: "user", content: text }], toolCalls: [{ name, args }], at });
    test("a phrasing that led to the same action twice becomes a rule", () => {
        const rules = L.build([turn("Hey Jarvis, band kar do TV", "media", { action: "pause" }), turn("band kar do tv!", "media", { action: "pause" }), turn("what is 2+2", "web_search", { query: "2+2" }), turn("what is 2+2", "web_search", { query: "2+2" })]);
        assert.deepStrictEqual(rules.map((r) => [r.text, r.call.tool, r.hits]), [["band kar do tv", "media", 2]]);
    });
    test("information tools and one-off phrasings are not learned", () => {
        assert.deepStrictEqual(L.build([turn("servers?", "stashr_do", { action: "servers_all" }), turn("servers?", "stashr_do", { action: "servers_all" })]), []);
        assert.deepStrictEqual(L.build([turn("lock my mac now please", "stashr_do", { action: "mac_lock" })]), []);
    });
    test("an undone sentence is never learned", () => {
        const t = { messages: [{ role: "user", content: "mute it" }, { role: "assistant", content: "ok" }, { role: "user", content: "no, wrong" }], toolCalls: [] };
        assert.ok(L.undoneTexts([t]).has("mute it"));
    });
});

describe("jarvis researches fresh questions on the web", () => {
    test("travel, plans, news and comparisons go to research; Stashr and family questions do not", () => {
        for (const q of ["How long will it take to drive from Gurgaon to Dehradun if I leave now", "plan a 3 day trip to Rishikesh", "best phones under 30000", "what is the latest news on India"]) assert.strictEqual(jarvis.needsResearch(q), true, q);
        for (const q of ["how much did I spend this month", "where is papa", "tell me a joke", "are my servers down"]) assert.strictEqual(jarvis.needsResearch(q), false, q);
    });
});

describe("jarvis makes things and sends them to the owner", () => {
    const D = require("../utils/jarvisDeliver");
    test("what to make and where to send it", () => {
        assert.deepStrictEqual(D.parse("Make a 3 day itinerary for Rishikesh and mail me the pdf"), { channels: ["email"], pdf: true, task: "make a 3 day itinerary for rishikesh", useLast: false });
        assert.deepStrictEqual(D.parse("send that to me on whatsapp").useLast, true);
        assert.deepStrictEqual(D.parse("plan a weekend trip to jaipur and send it to me on telegram and email").channels, ["email", "telegram"]);
        assert.strictEqual(D.parse("send this to mummy on whatsapp"), null);
        assert.strictEqual(D.parse("what is the weather"), null);
    });
    test("a real PDF", () => {
        const pdf = D.pdfOf("Trip", "Day 1\nMorning: aarti, ₹200");
        assert.strictEqual(pdf.slice(0, 8).toString(), "%PDF-1.4");
        assert.match(pdf.toString("binary"), /Rs\. 200/);
    });
    test("delivers to every channel asked and says where", async () => {
        const sent = [];
        const deps = { research: async () => ({ content: "Day 1. Visit the ghats. Day 2. Rafting." }), lastAnswer: async () => "", userEmail: async () => "me@example.com",
            mail: async (o) => { sent.push(["mail", o.attachment.length]); return { ok: true }; }, telegram: async () => { sent.push(["tg"]); return true; }, whatsapp: async () => { sent.push(["wa"]); return true; } };
        const reply = await D.run("o", D.parse("make a 2 day plan for rishikesh and email and telegram it to me"), deps, {});
        assert.deepStrictEqual(sent, [["mail", 1], ["tg"]]);
        assert.match(reply, /^Done\. I sent the 2 day plan for rishikesh to your email as a PDF and Telegram\./);
    });
});

describe("jarvis opens apps on the device you talk to", () => {
    const t = (q, fromHub) => { const r = jarvis.intentOf(q, { phones: [], aliases: {}, fromHub }); return r && [r.args.action, r.args.text || "", r.args.where || ""]; };
    test("open words become open_app, Stashr's own words do not", () => {
        assert.deepStrictEqual(t("open youtube", true), ["open_app", "youtube", ""]);
        assert.deepStrictEqual(t("whatsapp kholo", true), ["open_app", "whatsapp", ""]);
        assert.deepStrictEqual(t("netflix chala do", true), ["open_app", "netflix", ""]);
        assert.deepStrictEqual(t("open chrome", true), ["open_app", "chrome", ""]);
        assert.deepStrictEqual(t("open chrome", false), ["mac_open_app", "chrome", ""]);
        assert.deepStrictEqual(t("open camera on the tablet", false), ["open_app", "camera", "tablet"]);
        assert.deepStrictEqual(t("open spotify on my mac", true), ["mac_open_app", "spotify", ""]);
        assert.strictEqual(t("open settings", true), null);
        assert.strictEqual(t("open the door", true), null);
    });
    test("the app opens on the tablet that asked", async () => {
        const acts = require("../utils/jarvisActions");
        const out = await acts.ACTION.open_app.run({ owner: "nobody", fromHub: true, args: { text: "youtube music" } });
        assert.deepStrictEqual(out, { reply: "Opening Youtube Music.", local: { type: "app", args: { action: "Youtube Music" } } });
    });
});

describe("open-app requests reach Jarvis before the TV rules", () => {
    test("no TV named: Jarvis; TV named: the TV rules", () => {
        assert.strictEqual(jarvis.wantsJarvis("open youtube"), true);
        assert.strictEqual(jarvis.wantsJarvis("whatsapp kholo"), true);
        assert.strictEqual(jarvis.wantsJarvis("open youtube on the tv"), false);
        assert.strictEqual(jarvis.wantsJarvis("tv pe netflix kholo"), false);
    });
});

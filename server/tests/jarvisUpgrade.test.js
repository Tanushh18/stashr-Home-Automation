const { describe, test, beforeEach } = require("node:test");
const expect = require("./expect");
const assert = require("node:assert/strict");
const jarvis = require("../utils/jarvis");
const reading = require("../utils/jarvisReading");
const devices = require("../utils/jarvisDevices");
const notices = require("../utils/jarvisNotices");
const deliver = require("../utils/jarvisDeliver");
const actions = require("../utils/jarvisActions");
const mac = require("../utils/macLink");
const llm = require("../utils/jarvisLLM");

const papa = { _id: "a1", name: "Papa's Pixel", person: "Papa", status: { battery: 54 }, lastSeen: new Date() };
const mukta = { _id: "b2", name: "Mukta phone", person: "Mukta", status: { battery: { pct: 90, charging: true } } };

/** A fake world like tests/jarvis.test.js: the brain answers `said`, every action is recorded. */
function world(said, { phones = [papa, mukta], settings = { timezone: "Asia/Kolkata" } } = {}) {
    const log = [];
    const deps = {
        context: async () => ({ settings, phones, aliases: { papa: "Papa", mummy: "Mukta" } }),
        brain: async (o) => {
            const last = o.messages[o.messages.length - 1];
            log.push(["llm", last.content, o.tools.length, o.tier]);
            if (last.role === "tool") return { content: `read: ${o.messages.filter((m) => m.role === "tool").map((m) => m.content).join(" | ")}`, toolCalls: [] };
            const raw = typeof said === "function" ? said(last.content, o) : said;
            return raw && raw.toolCalls ? raw : { content: String(raw || ""), toolCalls: [] };
        },
        whereIs: (s, p) => (p._id === "a1" ? { state: "away", distanceKm: 4.2 } : { state: "home" }),
        push: async (p, d) => { log.push(["push", p._id, d.type]); return true; },
        note: async () => {},
        weather: async (s, city, day) => `${city || "home"} ${day}: 21 degrees.`,
        data: async (area) => ({ area, text: `${area} summary` }),
        stashrDo: async (o, args, opts) => { log.push(["do", args.action, Boolean(opts.fromHub)]); return args.action === "bills_due" ? { reply: "DATA: {\"due\":[1]}", info: true } : { reply: `did ${args.action}` }; },
        logAction: async (row) => { log.push(["logged", row.action, row.source, row.ok]); },
        rules: async (c) => ({ reply: `rules: ${c}` })
    };
    return { log, deps };
}

beforeEach(() => { jarvis.pending.clear(); jarvis.lastRouted.clear(); reading.clear("o1"); });

describe("jarvis upgrade: hearing Hinglish right", () => {
    test("common mishearings are put right before any rule reads the sentence", () => {
        expect(jarvis.fixHeard("Papa ka phone bhajao")).toBe("papa ka phone bajao");
        expect(jarvis.fixHeard("mummy kaha hai")).toBe("mummy kahan hai");
        expect(jarvis.fixHeard("whats app status")).toBe("whatsapp status");
        expect(jarvis.fixHeard("aaj mosam kaisa hai")).toBe("aaj mausam kaisa hai");
        expect(jarvis.fixHeard("hey jervis what time is it")).toBe("hey jarvis what time is it");
        expect(jarvis.fixHeard("Open GitHub.com")).toBe("Open GitHub.com");             // nothing to fix: the letters stay
    });

    test("the recogniser's other guesses: a clear rule in one of them wins", async () => {
        const w = world("model answer");
        const out = await jarvis.think("o1", "pa pa ka hai", w.deps, { alts: ["papa kahan hai"] });
        expect(out.tool).toBe("where_is");
        expect(w.log.some((l) => l[0] === "llm")).toBe(false);
    });

    test("short follow-ups reuse the last instant answer: 'aur mummy?', 'and tomorrow?'", async () => {
        const w = world("x");
        await jarvis.think("o1", "papa kahan hai", w.deps);
        const f = await jarvis.think("o1", "aur mummy?", w.deps);
        expect(f.tool).toBe("where_is");
        expect(f.reply).toContain("Mukta");
        await jarvis.think("o1", "aaj mausam kaisa hai", w.deps);
        expect((await jarvis.think("o1", "and tomorrow?", w.deps)).reply).toBe("home tomorrow: 21 degrees.");
        expect((await jarvis.think("o1", "aur mumbai?", w.deps)).reply).toBe("mumbai tomorrow: 21 degrees.");
    });
});

describe("jarvis upgrade: natural and quick", () => {
    test("small talk is instant and does not repeat itself", async () => {
        const w = world("never");
        const a = await jarvis.think("o1", "thank you", w.deps), b = await jarvis.think("o1", "thanks", w.deps);
        expect(a.reply).not.toBe(b.reply);
        expect(w.log.some((l) => l[0] === "llm")).toBe(false);
        expect(jarvis.smallTalk("o2", "good evening jarvis")).toBe("Good evening. What can I do for you?");
        expect(jarvis.smallTalk("o2", "papa kahan hai")).toBe("");
    });

    test("the router: chat gets no tools and a short budget; devices and fresh facts get tools; explain/plan gets room", async () => {
        expect(jarvis.tierOf("tell me a joke")).toBe("chat");
        expect(jarvis.tierOf("what is the capital of france")).toBe("chat");
        expect(jarvis.tierOf("papa ki battery kitni hai")).toBe("tools");
        expect(jarvis.tierOf("india ka score kya hai")).toBe("tools");
        expect(jarvis.tierOf("explain how black holes form")).toBe("complex");
        expect(jarvis.tierOf("and him?", { turns: 4 })).toBe("tools");               // a short follow-up may need the last tool
        const w = world("Why did the robot cross the road?");
        await jarvis.think("o1", "tell me a joke", w.deps);
        expect(w.log.find((l) => l[0] === "llm").slice(2)).toEqual([0, "chat"]);
        expect(llm.BUDGET.chat < llm.BUDGET.tools).toBe(true);
    });

    test("robotic filler is taken out of answers", () => {
        expect(jarvis.cleanReply("Certainly! The capital is Paris. Let me know if you need anything else.")).toBe("The capital is Paris.");
        expect(jarvis.cleanReply("Of course, it is 5 PM.")).toBe("It is 5 PM.");
        expect(jarvis.cleanReply("Let me know if you need anything else.")).toBe("Let me know if you need anything else.");
    });

    test("the persona asks for short, natural, Hinglish-aware answers", () => {
        const p = jarvis.persona({});
        expect(p).toContain("mishears");
        expect(p).toContain("1 or 2 short sentences");
        expect(p).toContain("Certainly");
    });

    test("several tools in one round run side by side, answers in order", async () => {
        const w = world((q, o) => (o.tools.length ? { content: "", toolCalls: [{ id: "1", name: "weather", args: { city: "Delhi" } }, { id: "2", name: "weather", args: { city: "Goa" } }] } : "x"));
        const out = await jarvis.think("o1", "delhi aur goa ka mausam batao aur bills bhi", w.deps);
        expect(out.reply).toBe("read: Delhi today: 21 degrees. | Goa today: 21 degrees.");
    });

    test("data a Stashr action returns for the model is never spoken as 'DATA: …'", async () => {
        const w = world((q, o) => (o.messages[o.messages.length - 1].role === "user" ? { content: "", toolCalls: [{ id: "1", name: "stashr_do", args: { action: "bills_due" } }] } : "x"));
        const out = await jarvis.think("o1", "electricity payment pending list", w.deps);
        expect(out.reply.startsWith("read: DATA")).toBe(true);                          // the model got it to read, and answered
        expect(out.reply.startsWith("DATA")).toBe(false);
    });
});

describe("jarvis upgrade: Smart Reading Mode", () => {
    test("codes and card numbers are never read out", () => {
        expect(reading.redact("Your OTP is 482913. Do not share.")).toBe("Your OTP is a code. Do not share.");
        expect(reading.redact("482913 is your verification code")).toBe("a code is your verification code");
        expect(reading.redact("card 4111 1111 1111 1111 used")).toBe("card a long number used");
    });

    test("a list is ranked (deadlines, security, family first) and summarised; the rest by sender", () => {
        const now = Date.now();
        const items = [
            { from: "Swiggy", title: "50% off tonight only", at: now },
            { from: "HDFC Bank", title: "Your credit card bill is due tomorrow", at: now },
            { from: "LinkedIn", title: "You appeared in 4 searches", at: now },
            { from: "Papa", title: "Call me when free", at: now },
            { from: "Amazon", title: "Your parcel is out for delivery", at: now }
        ];
        const r = reading.summarizeList("mail", items, { now });
        expect(r.summary.startsWith("You have 5 new mails. The important ones: HDFC Bank: Your credit card bill is due tomorrow; Papa: Call me when free")).toBe(true);
        expect(r.summary).toContain("Say “read full details”");
        expect(r.summary).not.toContain("50% off");
        expect(r.full.split("\n")).toHaveLength(5);
        expect(reading.summarizeList("notification", []).summary).toBe("No new notifications.");
    });

    test("'read full details' reads what was summarised, 'continue' the next part, then it is done", async () => {
        const w = world("x");
        w.deps.mailItems = async () => ({ items: Array.from({ length: 12 }, (_, i) => ({ from: `Sender ${i}`, title: `A rather long subject line number ${i} about something that happened today and needs reading`, at: Date.now() })) });
        const first = await jarvis.think("o1", "koi naya mail aaya?", w.deps);
        expect(first.reply.startsWith("You have 10 new mails") || first.reply.startsWith("You have 12 new mails")).toBe(true);
        expect(w.log.some((l) => l[0] === "llm")).toBe(false);                          // the summary is made here: no model, nothing private sent
        const full = await jarvis.think("o1", "read full details", w.deps);
        expect(full.reply.startsWith("1. Sender 0")).toBe(true);
        expect(full.reply).toContain("Say “continue” for more.");
        const more = await jarvis.think("o1", "continue", w.deps);
        expect(more.reply).not.toContain("1. Sender 0");
        let n = 0, last = more;
        while (last.reply !== "That's everything." && n++ < 10) last = await jarvis.think("o1", "aage", w.deps);
        expect(last.reply).toBe("That's everything.");
        expect(reading.readIntent("poora padho")).toBe("full");
        expect(reading.readIntent("sab log kahan hain")).toBe("");
        expect(reading.readIntent("tell me more")).toBe("full");
    });

    test("research: the short answer is spoken, the details kept for 'full details'", async () => {
        const w = world("x");
        w.deps.research = async ({ onText }) => {
            const text = "Take the Shatabdi, it is fastest. It leaves at 6 AM.\nDETAILS: The train takes 4 hours. Book on IRCTC a week ahead.";
            for (let i = 0; i < text.length; i += 7) onText(text.slice(i, i + 7));
            return { content: text, provider: "groq-research" };
        };
        const heard = [];
        const out = await jarvis.think("o1", "best train from delhi to dehradun tomorrow", w.deps, { onText: (p) => heard.push(p) });
        expect(heard.join("")).toBe("Let me look that up. Take the Shatabdi, it is fastest. It leaves at 6 AM. Say “full details” for more.");
        expect(out.reply).toBe("Take the Shatabdi, it is fastest. It leaves at 6 AM. Say “full details” for more.");
        expect((await jarvis.think("o1", "full details", w.deps)).reply).toBe("The train takes 4 hours. Book on IRCTC a week ahead.");
    });

    test("the marker gate holds back a half-written DETAILS and passes a plain answer through", () => {
        const got = [];
        const g = reading.gate((p) => got.push(p));
        for (const p of ["Yes, it rains", " today.", "\nDET", "AILS: more here"]) g.push(p);
        g.end();
        expect(got.join("")).toBe("Yes, it rains today.");
        expect(g.details()).toBe("more here");
        const g2 = reading.gate(null);
        g2.push("Just an answer."); g2.end();
        expect(g2.spoken()).toBe("Just an answer.");
        expect(g2.details()).toBe("");
    });

    test("'read this page' only ever reaches public addresses, redirects included", async () => {
        expect(reading.privateAddress("127.0.0.1")).toBe(true);
        expect(reading.privateAddress("169.254.169.254")).toBe(true);
        expect(reading.privateAddress("10.0.0.5")).toBe(true);
        expect(reading.privateAddress("::ffff:192.168.1.2")).toBe(true);
        expect(reading.privateAddress("fd00::1")).toBe(true);
        expect(reading.privateAddress("93.184.216.34")).toBe(false);
        const lookup = async (h) => [{ address: h === "evil.example" ? "169.254.169.254" : "93.184.216.34" }];
        const fetchImpl = async (u) => (u.includes("redirect") ? { status: 302, ok: false, headers: { get: () => "https://evil.example/meta" } } : { status: 200, ok: true, headers: { get: () => null }, text: async () => "<p>ok</p>" });
        expect(await reading.safeFetch("https://good.example/page", { lookup, fetchImpl })).toBe("<p>ok</p>");
        await assert.rejects(reading.safeFetch("https://good.example/redirect", { lookup, fetchImpl }), /public/);
        await assert.rejects(reading.safeFetch("https://evil.example/x", { lookup, fetchImpl }), /public/);
        await assert.rejects(reading.safeFetch("http://good.example/x", { lookup, fetchImpl }), /https/);
    });

    test("a web page is reduced to its readable words", () => {
        const p = reading.pageText("<html><head><title>Big News &amp; More</title><script>x()</script></head><body><nav>Home About</nav><p>The council approved the new metro line on Monday after a long debate.</p><p>Short.</p></body></html>");
        expect(p.title).toBe("Big News & More");
        expect(p.text).toBe("The council approved the new metro line on Monday after a long debate.");
    });
});

describe("jarvis upgrade: devices, permissions, activity", () => {
    test("every device in one spoken line", () => {
        const now = Date.now();
        const line = devices.line([
            { kind: "hub", online: true, battery: 80 }, { kind: "mac", online: true, battery: 64, charging: true },
            { kind: "phone", person: "Mukta", online: false, jarvis: true, lastSeen: new Date(now - 2 * 3600 * 1000) },
            { kind: "phone", person: "Guest", online: false, jarvis: false }
        ], now);
        expect(line).toBe("Online: the tablet at 80 percent and your Mac at 64 percent, charging. Offline: Mukta's phone for 2 h.");
        expect(devices.wordOf("play it on my macbook")).toBe("laptop");
        expect(devices.wordOf("tablet pe chalao")).toBe("tablet");
    });

    test("permissions: on unless switched off; a switched-off device is never touched", async () => {
        expect(devices.permissionsOf({ jarvis: { permissions: { mac: false } } })).toMatchObject({ mac: false, tv: true, phones: true });
        expect(devices.needs("stashr_do", "mac_lock", "Mac")).toBe("mac");
        expect(devices.needs("ring_phone")).toBe("phones");
        expect(devices.needs("weather")).toBe("");
        const w = world("x", { settings: { jarvis: { permissions: { mac: false, phones: false } } } });
        expect((await jarvis.think("o1", "lock my mac", w.deps)).reply).toContain("switched off Jarvis's access to the Mac");
        expect((await jarvis.think("o1", "papa ka phone bajao", w.deps)).reply).toContain("the family phones");
        expect(w.log.some((l) => l[0] === "do" || l[0] === "push")).toBe(false);
    });

    test("actions are logged with where they came from; questions are not", async () => {
        const w = world("x");
        await jarvis.think("o1", "lock my mac", w.deps, { source: "tablet" });
        await jarvis.think("o1", "papa ka phone bajao", w.deps, { source: "website" });     // ringing asks first (8adfb7b3)
        await jarvis.think("o1", "yes", w.deps, { source: "website" });
        await jarvis.think("o1", "what time is it", w.deps);
        await new Promise((r) => setImmediate(r));
        const logged = w.log.filter((l) => l[0] === "logged");
        expect(logged.map((l) => l.slice(1, 3))).toEqual([["mac_lock", "tablet"], ["ring_phone", "website"]]);      // the time is only a question
    });

    test("asked on the tablet, the tablet's own music is controlled there and then", async () => {
        const out = await actions.ACTION.tablet_media.run({ args: { value: "pause music on my tablet" }, fromHub: true });
        expect(out).toEqual({ reply: "Paused on the tablet.", local: { type: "media", args: { action: "pause" } } });
        const v = await actions.ACTION.tablet_media.run({ args: { value: "tablet ki awaaz kam karo" }, fromHub: true });
        expect(v.local.args.action).toBe("volume_down");
        const w = world("x");
        await jarvis.think("o1", "pause music on my tablet", w.deps, { source: "tablet" });
        expect(w.log.find((l) => l[0] === "do")).toEqual(["do", "tablet_media", true]);
    });

    test("the new device commands are understood by their words", () => {
        const ctx = { phones: [papa] };
        expect(jarvis.intentOf("open chrome and search for azure tutorials", ctx).args).toEqual({ action: "mac_search", text: "azure tutorials", value: "chrome", to: "" });
        expect(jarvis.intentOf("mac pe azure tutorials search karo", ctx).args.text).toBe("azure tutorials");
        expect(jarvis.intentOf("show my laptop screen", ctx).args.action).toBe("mac_screen");
        expect(jarvis.intentOf("increase laptop volume", ctx).args).toEqual({ action: "mac_volume", value: "up" });
        expect(jarvis.intentOf("what notifications do I have", ctx).args.action).toBe("notifications");
        expect(jarvis.intentOf("which devices are online", ctx).args.action).toBe("devices_list");
        expect(jarvis.intentOf("mere naye mails", ctx).tool).toBe("read_mail");
        expect(jarvis.intentOf("read https://example.com/a", ctx).args).toEqual({ action: "read_page", text: "https://example.com/a" });
        expect(jarvis.intentOf("tab tv ki awaaz kam karo", ctx).tool).toBe("home");      // "tab" = then: the TV, not the tablet
        expect(jarvis.intentOf("show a notification on my mac saying dinner is ready", ctx).args).toEqual({ action: "mac_notify", text: "dinner is ready" });
    });

    test("'send this to my phone' goes to the owner's own phone", () => {
        expect(deliver.parse("send this to my phone")).toMatchObject({ channels: ["phone"], useLast: true });
        expect(deliver.parse("send it to my phone on whatsapp").channels).toEqual(["whatsapp"]);
        expect(deliver.parse("papa ke phone pe bhejo")).toBeNull();
    });

    test("a phone's notifications are cleaned: codes out, password-like ones dropped", () => {
        expect(notices.cleanNotice({ key: "k1", app: "Messages", title: "HDFC", text: "OTP 123456 for your txn", at: 5 })).toMatchObject({ key: "k1", app: "Messages", text: "OTP a code for your txn" });
        expect(notices.cleanNotice({ key: "k2", title: "Wi-Fi", text: "password: hunter2" })).toBeNull();
        expect(notices.cleanNotice({ key: "", title: "x" })).toBeNull();
    });
});

describe("jarvis upgrade: the Mac's screen", () => {
    test("only a real JPEG/PNG is kept, for 10 minutes", () => {
        const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200)]);
        expect(mac.saveScreen("o9", Buffer.from("not an image at all, just some words that are long enough to pass the size check....................................................................................................."))).toBe(false);
        expect(mac.saveScreen("o9", jpeg, "image/jpeg", 1000)).toBe(true);
        expect(mac.screen("o9", 2000).type).toBe("image/jpeg");
        expect(mac.screen("o9", 1000 + 11 * 60 * 1000)).toBeNull();
        expect(Object.keys(mac.COMMANDS)).toContain("search");
    });
});

describe("jarvis upgrade: the brain connection", () => {
    test("a key that does not start answering in time is left for the next one", async () => {
        const env = { ...process.env };
        process.env.GROQ_API_KEY = "k1"; process.env.GROQ_API_KEY_2 = "k2"; process.env.JARVIS_GROQ_MODELS = "m1"; delete process.env.OLLAMA_URL;
        llm.cooling.clear();
        const asked = [];
        const fetchImpl = (url, o) => {
            asked.push(o.headers.Authorization);
            if (asked.length === 1) return new Promise((resolve, reject) => o.signal.addEventListener("abort", () => reject(new Error("aborted"))));
            return Promise.resolve({ ok: true, json: async () => ({ choices: [{ message: { content: "fast" } }] }) });
        };
        try {
            process.env.JARVIS_FIRST_BYTE_MS = "50";
            delete require.cache[require.resolve("../utils/jarvisLLM")];
            const fresh = require("../utils/jarvisLLM");
            const r = await fresh.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl, tier: "chat" });
            expect(r.content).toBe("fast");
            expect(asked).toHaveLength(2);
        } finally { process.env = env; llm.cooling.clear(); delete require.cache[require.resolve("../utils/jarvisLLM")]; require("../utils/jarvisLLM"); }
    });

    test("the budget follows the kind of question", async () => {
        const env = { ...process.env };
        process.env.GROQ_API_KEY = "k1"; process.env.JARVIS_GROQ_MODELS = "m1";
        llm.cooling.clear();
        const budgets = [];
        const fetchImpl = async (url, o) => { budgets.push(JSON.parse(o.body).max_tokens); return { ok: true, json: async () => ({ choices: [{ message: { content: "ok" } }] }) }; };
        try {
            for (const tier of ["chat", "tools", "complex"]) await llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl, tier });
            expect(budgets).toEqual([llm.BUDGET.chat, llm.BUDGET.tools, llm.BUDGET.complex]);
        } finally { process.env = env; llm.cooling.clear(); }
    });

    test("half an answer already spoken is never started again on another key", async () => {
        const env = { ...process.env };
        process.env.GROQ_API_KEY = "k1"; process.env.GROQ_API_KEY_2 = "k2"; process.env.JARVIS_GROQ_MODELS = "m1"; delete process.env.OLLAMA_URL;
        llm.cooling.clear();
        let calls = 0;
        const fetchImpl = async () => {
            calls++;
            const body = (async function* () { yield Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello" } }] })}\n\n`); throw new Error("connection reset"); })();
            return { ok: true, body };
        };
        const heard = [];
        try {
            await assert.rejects(llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl, onText: (t) => heard.push(t) }));
            expect(calls).toBe(1);
            expect(heard).toEqual(["Hello"]);
        } finally { process.env = env; llm.cooling.clear(); }
    });
});

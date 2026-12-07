const { describe, test, beforeEach } = require("node:test");
const expect = require("./expect");
const jarvis = require("../utils/jarvis");
const { parse } = require("../utils/homeAssistant");

const papa = { _id: "a1", name: "Papa's Pixel", person: "Papa", status: { battery: 54, charging: false, wifi: false }, lastSeen: new Date(Date.now() - 5 * 60000) };
const mukta = { _id: "b2", name: "Mukta phone", person: "Mukta", status: { battery: { pct: 90, charging: true }, wifi: true } };

/** Fake world: the model says `said`; every action is recorded. */
function world(said, phones = [papa, mukta]) {
    const log = [];
    return {
        log,
        deps: {
            context: async () => ({ settings: { timezone: "Asia/Kolkata" }, phones }),
            // A fake brain: the first round answers with `said` (a tool pick or an answer, as JSON); after tools ran it reads their
            // results back as its answer (what a real model does in its own words).
            brain: async ({ messages, tools }) => {
                const lastMsg = messages[messages.length - 1];
                if (lastMsg.role === "tool") return { content: messages.filter((m) => m.role === "tool").map((m) => m.content).join(" "), toolCalls: [], provider: "fake" };
                const user = lastMsg.content;
                log.push(["llm", user, messages[0].content, tools.length]);
                const raw = typeof said === "function" ? said(user) : said;
                if (raw === null) throw new Error("down");
                const pick = jarvis.parseReply(raw) || { answer: raw };
                return pick.tool ? { content: "", toolCalls: [{ id: "c1", name: pick.tool, args: pick.args }], provider: "fake" } : { content: pick.answer, toolCalls: [], provider: "fake" };
            },
            web: async (q) => `web: ${q}`,
            mail: async (q) => `mail: ${q || "unread"}`,
            youtube: async (q) => ({ reply: `youtube: ${q}`, sent: [{ device: "TV", type: "open_url" }] }),
            whereIs: (s, p) => (p._id === "a1" ? { state: "away", distanceKm: 4.2 } : { state: "home" }),
            push: async (p, data) => { log.push(["push", p._id, data.type]); log.push(["pushdata", p._id, data]); return true; },
            contact: async (to) => (/mummy|mukta/i.test(to) ? { phone: "919811946056", name: "Mukta" } : /^\+?[\d\s]{10,16}$/.test(to) ? { phone: to.replace(/\D/g, ""), name: to.replace(/\D/g, "") } : null),
            notice: async (p, text) => { log.push(["notice", p._id, text]); return { id: "n1" }; },
            note: async () => {},
            rules: async (command) => { log.push(["rules", command]); return { reply: "Turning the TV volume up.", sent: [{ device: "TV", type: "volume" }] }; },
            history: async (q) => `history: ${q}`,
            weather: async () => "Delhi: 21°C, clear.",
            data: async (area) => { log.push(["data", area]); return { area, text: `${area} summary` }; },
            checkReminder: (f) => (f.when.startsWith("+") || /\d\/\d/.test(f.when) ? { name: { mom: "Mukta", dad: "Parveen", tanush: "Tanush" }[f.contact], dueAt: 1764400000000 } : { error: "Type it like 30/11/26 18:00." }),
            addReminder: async (f) => { log.push(["reminder", f.contact, f.text, f.when]); return { reminder: {} }; },
            fmtWhen: () => "29 Nov 2025, 12:36"
        }
    };
}

beforeEach(() => jarvis.pending.clear());

describe("jarvis: reading the model", () => {
    test("a tool call, a plain answer, fences and junk", () => {
        expect(jarvis.parseReply('{"tool":"where_is","args":{"person":"papa"}}')).toEqual({ tool: "where_is", args: { person: "papa" } });
        expect(jarvis.parseReply('```json\n{"answer":"Namaste!"}\n```')).toEqual({ answer: "Namaste!" });
        expect(jarvis.parseReply('{"action":"ring_phone","action_input":{"person":"Mukta"}}')).toEqual({ tool: "ring_phone", args: { person: "Mukta" } });
        expect(jarvis.parseReply('{"tool":"rm_rf","args":{}}')).toBeNull();        // a tool that does not exist is never run
        expect(jarvis.parseReply("{not json")).toBeNull();
        expect(jarvis.parseReply("Just words")).toEqual({ answer: "Just words" });
    });

    test("the persona knows the time, the people, the family words and the remembered facts; every tool has a schema", () => {
        const s = jarvis.persona({ people: ["Parveen", "Mukta"], aliases: { papa: "Parveen", mummy: "Mukta" }, facts: ["office is in Gurgaon"], home: "Gurugram", now: Date.UTC(2026, 10, 28, 12, 0) });
        expect(s).toContain("Parveen, Mukta (papa = Parveen, mummy = Mukta)");
        expect(s).toContain("office is in Gurgaon");
        expect(s).toContain("Home is in Gurugram");
        expect(s).toContain("28 November");
        expect(jarvis.TOOL_SCHEMAS.map((t) => t.function.name)).toEqual(jarvis.TOOLS.map((t) => t.name));
        expect(jarvis.cleanReply("**Sure!**\n- one\n- two")).toBe("Sure!\none\ntwo");
        expect(jarvis.cleanReply("Mukta ghar par hain, battery 66%.Mukta ghar par hain, battery 66%.")).toBe("Mukta ghar par hain, battery 66%.");
        expect(jarvis.cleanReply("Haan. Haan. Theek hai.")).toBe("Haan. Theek hai.");
    });

    test("matching a spoken name to a ticked phone", () => {
        expect(jarvis.matchPhone([papa, mukta], "papa")._id).toBe("a1");
        expect(jarvis.matchPhone([papa, mukta], "Papa ka phone")._id).toBe("a1");
        expect(jarvis.matchPhone([papa, mukta], "MUKTA")._id).toBe("b2");
        expect(jarvis.matchPhone([papa, mukta], "mummy")).toBeNull();
        expect(jarvis.matchPhone([papa], "")._id).toBe("a1");          // only one phone: no name needed
        expect(jarvis.matchPhone([papa, mukta], "")).toBeNull();
    });

    test("the wake word is not part of the request", () => {
        expect(jarvis.stripWake("Hey Jarvis, volume up")).toBe("volume up");
        expect(jarvis.stripWake("jarvis papa kahan hai")).toBe("papa kahan hai");
        expect(jarvis.stripWake("volume up")).toBe("volume up");
    });
});

describe("jarvis: doing things", () => {
    test("where is someone: battery, Wi-Fi and distance from the phone's last report", async () => {
        const w = world('{"tool":"where_is","args":{"person":"Papa"}}');
        const out = await jarvis.think("o1", "papa kahan hai", w.deps);
        expect(out.reply).toMatch(/^Papa: out, 4\.2 km from home, battery 54%, on mobile data, last seen 5 min ago\.$/);
        expect(out.by).toBe("jarvis");
    });

    test("where is everyone, when no person is named", async () => {
        const out = await jarvis.think("o1", "sab kahan hain", world('{"tool":"where_is","args":{}}').deps);
        expect(out.reply).toContain("Papa: out");
        expect(out.reply).toContain("Mukta: at home, battery 90% (charging), on Wi-Fi");
    });

    test("ring and refresh go straight to the phone", async () => {
        const w = world('{"tool":"ring_phone","args":{"person":"mukta"}}');
        // Ringing asks first (a phone ringing loudly by mistake is not harmless); "yes" rings it at once.
        const ask = await jarvis.think("o1", "mukta ka phone bajao", w.deps);
        expect(ask.reply).toContain("Ring Mukta's phone now?");
        expect(w.log.find((l) => l[0] === "push")).toBe(undefined);
        expect((await jarvis.think("o1", "yes", w.deps)).reply).toContain("Ringing Mukta");
        expect(w.log.find((l) => l[0] === "push")).toEqual(["push", "b2", "ring"]);
        const r = world('{"tool":"refresh_location","args":{"person":"papa"}}');
        await jarvis.think("o1", "papa ki location refresh karo", r.deps);
        expect(r.log.find((l) => l[0] === "push")).toEqual(["push", "a1", "now"]);
    });

    test("lock waits for yes; the yes is not sent to the model", async () => {
        const w = world('{"tool":"lock_phone","args":{"person":"papa"}}');
        const ask = await jarvis.think("o1", "papa ka phone lock karo", w.deps);
        expect(ask.reply).toContain("Lock Papa's phone?");
        expect(w.log.some((l) => l[0] === "push")).toBe(false);
        expect(jarvis.answersPending("o1", "haan")).toBe(true);
        expect(jarvis.answersPending("o2", "haan")).toBe(false);       // another account has nothing waiting
        const done = await jarvis.think("o1", "haan", w.deps);
        expect(done.reply).toContain("Lock sent to Papa's phone");
        expect(w.log.filter((l) => l[0] === "llm")).toHaveLength(0);      // "lock" + a name: decided by the words, not the model
        expect(w.log.find((l) => l[0] === "push")).toEqual(["push", "a1", "lock"]);
        expect(jarvis.answersPending("o1", "yes")).toBe(false);        // used up
    });

    test("a message waits for yes, then is queued and the phone woken; no cancels", async () => {
        const w = world('{"tool":"message_phone","args":{"person":"mukta","text":"Khana ready hai"}}');
        expect((await jarvis.think("o1", "mukta ko bolo khana ready hai", w.deps)).reply).toContain("Send “Khana ready hai” to Mukta's phone?");
        await jarvis.think("o1", "yes", w.deps);
        expect(w.log.find((l) => l[0] === "notice")).toEqual(["notice", "b2", "Khana ready hai"]);
        expect(w.log.find((l) => l[0] === "push")).toEqual(["push", "b2", "now"]);

        const c = world('{"tool":"lock_phone","args":{"person":"mukta"}}');
        await jarvis.think("o1", "lock mukta", c.deps);
        expect((await jarvis.think("o1", "nahi", c.deps)).reply).toBe("Okay, cancelled.");
        expect(c.log.some((l) => l[0] === "push")).toBe(false);
    });

    test("a message with the person left out finds the name in the sentence", async () => {
        const w = world('{"tool":"message_phone","args":{"text":"Khana ready hai"}}');
        expect((await jarvis.think("o1", "papa ko bolo khana ready hai", w.deps)).reply).toContain("to Papa's phone?");
    });

    test("a name written as the key still finds the phone and the text", async () => {
        const w = world('{"tool":"message_phone","args":{"papa":"khana ready hai"}}');
        expect((await jarvis.think("o1", "papa ko bolo khana ready hai", w.deps)).reply).toContain("Send “Khana ready hai” to Papa's phone?");
    });

    test("the time the person said wins over the model's guess", async () => {
        const w = world('{"tool":"add_reminder","args":{"to":"mummy","text":"Dawai","when":"in 2 hours"}}');
        await jarvis.think("o1", "mummy ko 30 minute baad dawai ki reminder bhejo", w.deps);
        await jarvis.think("o1", "yes", w.deps);
        expect(w.log.find((l) => l[0] === "reminder")[3]).toBe("+30m");
    });

    test("an invented tool is answered 'no such tool' and the model goes on", async () => {
        const w = world("");
        const seen = [];
        w.deps.brain = async (o) => { seen.push(o.messages[o.messages.length - 1]); return o.messages[o.messages.length - 1].role === "tool" ? { content: "180", toolCalls: [] } : { content: "", toolCalls: [{ id: "x", name: "calculate", args: { a: 15 } }] }; };
        expect((await jarvis.think("o1", "what is 15 times 12 today", w.deps)).reply).toBe("180");
        expect(seen[1].content).toBe("There is no such tool.");
    });

    test("an old question expires", async () => {
        const w = world('{"tool":"lock_phone","args":{"person":"papa"}}');
        const t0 = Date.now();
        await jarvis.think("o1", "lock papa", w.deps, { now: t0 });
        expect(jarvis.answersPending("o1", "yes", t0 + jarvis.CONFIRM_MS + 1)).toBe(false);
    });

    test("phones that are not ticked are never touched", async () => {
        const w = world('{"tool":"ring_phone","args":{"person":"papa"}}', [mukta]);
        expect((await jarvis.think("o1", "ring papa", w.deps)).reply).toContain("Which phone? Jarvis can use: Mukta");
        const none = world('{"tool":"where_is","args":{"person":"papa"}}', []);
        expect((await jarvis.think("o1", "papa kahan", none.deps)).reply).toContain("No family phone is ticked");
        expect([...w.log, ...none.log].some((l) => l[0] === "push")).toBe(false);
    });

    test("TV and tablet commands go through the existing rules", async () => {
        const w = world('{"tool":"home","args":{"command":"tv volume up"}}');
        const out = await jarvis.think("o1", "TV thoda tez kar do yaar", w.deps);
        expect(w.log.find((l) => l[0] === "rules")).toEqual(["rules", "tv volume up"]);
        expect(out.sent).toHaveLength(1);
    });

    test("chat, weather, history; a silent model", async () => {
        expect((await jarvis.think("o1", "tell me something nice", world('{"answer":"Namaste! Kya karna hai?"}').deps)).reply).toBe("Namaste! Kya karna hai?");
        expect((await jarvis.think("o1", "mausam?", world('{"tool":"weather","args":{}}').deps)).reply).toContain("21°C");
        expect((await jarvis.think("o1", "papa kal kab nikle", world('{"tool":"history","args":{"question":"papa kal kab nikle"}}').deps)).reply).toBe("history: papa kal kab nikle");
        const quiet = await jarvis.think("o1", "tell me something nice", world(null).deps);
        expect(quiet.modelDown).toBe(true);
        expect(quiet.error).toBeUndefined();         // not an error for the routes: the reply explains it
    });

    test("a slow model: the tablet hears 'thinking' and gets the answer later", async () => {
        const w = world('{"answer":"Late answer"}');
        let release;
        w.deps.brain = () => new Promise((r) => { release = () => r({ content: "Late answer", toolCalls: [] }); });
        let later = null;
        const first = await jarvis.ask("o1", "kuch bhi", { deps: w.deps, budgetMs: 20, late: (out) => { later = out; } });
        expect(first.later).toBe(true);
        release();
        await new Promise((r) => setTimeout(r, 10));
        expect(later.reply).toBe("Late answer");
    });
});

describe("jarvis: all of Stashr", () => {
    const data = require("../utils/jarvisData");

    test("reading an area", async () => {
        const w = world('{"tool":"stashr","args":{"area":"money"}}');
        expect((await jarvis.think("o1", "is mahine kitna kharch hua", w.deps)).reply).toBe("money summary");
    });

    test("a reminder waits for yes, then is created", async () => {
        const w = world('{"tool":"add_reminder","args":{"to":"papa","text":"Dawai le lo","when":"in 2 hours"}}');
        const ask = await jarvis.think("o1", "papa ko 2 ghante baad dawai yaad dilana", w.deps);
        expect(ask.reply).toContain("Remind Parveen on 29 Nov 2025, 12:36: “Dawai”?");
        expect(w.log.some((l) => l[0] === "reminder")).toBe(false);
        expect((await jarvis.think("o1", "haan", w.deps)).reply).toContain("Reminder set for Parveen");
        expect(w.log.find((l) => l[0] === "reminder")).toEqual(["reminder", "dad", "Dawai", "+2h"]);
    });

    test("a reminder without a person or text asks for it", async () => {
        expect((await jarvis.think("o1", "reminder lagao", world('{"tool":"add_reminder","args":{"text":"x","when":"+1h"}}').deps)).reply).toContain("Who is the reminder for");
    });

    test("spoken lines for money and bills", () => {
        expect(data.moneyLine("2026-11", { debit: 12345.6, credit: 50000, flagged: 0, byCategory: [{ category: "Food", amount: 4000 }, { category: "Reversed", amount: 10 }, { category: "Fuel", amount: 2000 }] }, 2))
            .toBe("So far in November 2026 you've spent ₹12,346. Money in was ₹50,000, money out ₹12,346. Most went on Food ₹4,000, Fuel ₹2,000. 2 have no category yet.");
        expect(data.moneyLine("2026-11", { debit: 0, credit: 0 })).toBe("No spending is recorded for November 2026 yet.");
        expect(data.billsLine([{ name: "Airtel", amount: 499, status: "unpaid", daysLeft: 0 }, { name: "Rent", status: "paid", daysLeft: 3 }, { name: "Card", amount: 1200, status: "unpaid", daysLeft: -2 }]))
            .toBe("2 bills to pay: Airtel ₹499, due today; Card ₹1,200, 2 days overdue.");
        expect(data.plain("💼 <b>LinkedIn</b> — on &amp; ok")).toBe("LinkedIn — on & ok");
    });

    test("who and when for a reminder", () => {
        expect(data.reminderContact("mummy")).toBe("mom");
        expect(data.reminderContact("Papa ko")).toBe("dad");
        expect(data.reminderContact("mujhe")).toBe("tanush");
        expect(data.reminderContact("family group")).toBe("wethree");
        expect(data.reminderContact("raju")).toBeNull();
        expect(data.whenText("in 2 hours")).toBe("+2h");
        expect(data.whenText("30 minute baad")).toBe("+30m");
        const now = Date.UTC(2026, 10, 28, 10, 0);              // 15:30 in India
        expect(data.whenText("kal 9 baje", now)).toBe("29/11/2026 09:00");
        expect(data.whenText("6 pm", now)).toBe("28/11/2026 18:00");
        expect(data.whenText("9 am", now)).toBe("29/11/2026 09:00");   // already past today: tomorrow
    });

    test("money, bills and reminders go to Jarvis, not the TV rules", () => {
        expect(jarvis.wantsJarvis("is mahine kitna kharch hua")).toBe(true);
        expect(jarvis.wantsJarvis("koi bill due hai?")).toBe(true);
        expect(jarvis.wantsJarvis("papa ko yaad dilana")).toBe(true);
        expect(jarvis.wantsJarvis("tv band karo")).toBe(false);
    });
});

describe("jarvis: clear requests are decided by their words (the real test on the server showed the 1.5B model guessing)", () => {
    const parveen = { _id: "p1", name: "Parveen phone", person: "Parveen" }, muk = { _id: "m1", name: "Mukta phone", person: "Mukta" };
    const ctx = { phones: [parveen, muk], aliases: jarvis.aliasMap([{ key: "dad", name: "Parveen" }, { key: "mom", name: "Mukta" }, { key: "tanush", name: "Tanush" }]) };
    const t = (s) => { const r = jarvis.intentOf(s, ctx); return r && [r.tool, r.args.area || r.args.person || r.args.text || ""]; };

    test("Stashr areas", () => {
        expect(t("is mahine kitna kharch hua")).toEqual(["stashr", "money"]);
        expect(t("koi bill due hai")).toEqual(["stashr", "bills"]);
        expect(t("mere reminders batao")).toEqual(["stashr", "reminders"]);
        expect(t("linkedin ka status kya hai")).toEqual(["stashr", "linkedin"]);
        expect(t("aaj whatsapp par kitne message gaye")).toEqual(["stashr", "whatsapp"]);
        const act = (q) => { const r = jarvis.intentOf(q, ctx); return r && r.tool === "stashr_do" ? r.args.action : r && r.tool; };
        expect(act("servers theek chal rahe hain")).toBe("servers_check_now");
        expect(act("are all the servers running fine")).toBe("servers_check_now");
        expect(act("ping ggnhome admin panel")).toBe("ping_server");
        expect(act("check if we-three-api.onrender.com is responding")).toBe("ping_server");
        expect(act("give me an overall view")).toBe("briefing");
        expect(act("what automations are set in my smart home")).toBe("automations_list");
        expect(act("restart the oracle server")).toBe(null);
        expect(act("are papa and mummy together")).toBe("where_is");
        expect(t("aaj mausam kaisa hai")).toEqual(["weather", ""]);
    });

    test("family words reach the right phone", () => {
        expect(t("papa kahan hai")).toEqual(["where_is", "Parveen"]);
        expect(t("mummy ka phone bajao")).toEqual(["ring_phone", "Mukta"]);
        expect(t("papa ka phone lock karo")).toEqual(["lock_phone", "Parveen"]);
        expect(t("sab log kahan hain")).toEqual(["where_is", ""]);
        expect(t("papa ki location refresh karo")).toEqual(["refresh_location", "Parveen"]);
        expect(t("mummy ko bolo khana ready hai")).toEqual(["message_phone", "Mukta"]);
        expect(jarvis.intentOf("mummy ko bolo khana ready hai", ctx).args.text).toBe("Khana ready hai");
        expect(jarvis.matchPhone(ctx.phones, "papa", ctx.aliases)._id).toBe("p1");
    });

    test("reminders take the message out of the sentence", () => {
        const r = jarvis.intentOf("mummy ko kal subah 9 baje bolo dawai le lo", ctx);
        expect(r.tool).toBe("add_reminder");
        expect(r.args.text).toBe("Dawai le lo");
        expect(jarvis.intentOf("papa ko 2 ghante baad dawai yaad dilana", ctx).args.text).toBe("Dawai");
    });

    test("'mera' alone is not a phone; two things in one question go to the model; roles are named", () => {
        const c = { ...ctx, phones: [...ctx.phones, { _id: "t1", name: "Tanush A38", person: "Tanush" }], aliases: jarvis.aliasMap([{ key: "dad", name: "Parveen" }, { key: "mom", name: "Mukta" }, { key: "tanush", name: "Tanush" }]) };
        expect(jarvis.intentOf("mera office kahan hai?", c)).toBeNull();
        expect(jarvis.intentOf("mera phone kahan hai", c)).toEqual({ tool: "where_is", args: { person: "Tanush" } });
        expect(jarvis.intentOf("is mahine kitna kharch hua aur koi bill due hai?", c)).toBeNull();
        expect(jarvis.roleLabel({ person: "Parveen" }, c.aliases)).toBe("Parveen (papa)");
        expect(jarvis.roleLabel({ person: "Tanush" }, c.aliases)).toBe("Tanush");
    });

    test("everything else is left to the model", () => {
        expect(t("hello jarvis kaise ho")).toBeNull();
        expect(t("what is 15 times 12")).toBeNull();
    });

    test("clear TV controls go straight to the TV rules", () => {
        expect(jarvis.intentOf("TV ki awaaz kam karo", ctx)).toEqual({ tool: "home", args: { command: "TV ki awaaz kam karo" } });
        expect(jarvis.intentOf("pause the movie", ctx).tool).toBe("home");
    });

    test("an answer only in Devanagari is not used (the voice reads English letters)", async () => {
        expect((await jarvis.think("o1", "kuch accha sunao", world("मैं ठीक हूँ").deps)).reply).toBe("Sorry, I don't have an answer for that.");
        expect((await jarvis.think("o1", "kuch accha sunao", world('{"answer":"Main badhiya hoon!"}').deps)).reply).toBe("Main badhiya hoon!");
    });

    test("a question about the laptop never becomes a TV command, even when the model picks the home tool", async () => {
        for (const q of ["laptop band karo", "what is the capital of France"]) {
            const w = world('{"tool":"home","args":{"command":"volume down"}}');
            const out = await jarvis.think("o1", q, w.deps);
            expect(w.log.filter((l) => l[0] === "rules")).toHaveLength(0);
            // The laptop question is handed back to the model by the home tool's guard; general knowledge gets no tools at all.
            if (q.startsWith("laptop")) expect(out.reply).toContain("Not done");
            else expect(w.log.find((l) => l[0] === "llm")[3]).toBe(0);
        }
        const w = world('{"tool":"home","args":{"command":"volume down"}}');
        await jarvis.think("o1", "tv ki awaaz thodi kam karo", w.deps);
        expect(w.log.filter((l) => l[0] === "rules")).toHaveLength(1);
        // The laptop's battery is the Mac agent's answer, never a phone's.
        expect(jarvis.intentOf("mera laptop ka battery kitna hai", { phones: [papa, mukta] }).args.action).toBe("mac_status");
        expect(jarvis.intentOf("mera laptop ka battery kitna hai", { phones: [papa, mukta], aliases: { mera: "Tanush" } }).args.action).toBe("mac_status");
        expect(jarvis.intentOf("papa ka laptop on hai kya", { phones: [papa, mukta] })).toBeNull();
        expect(jarvis.intentOf("kal Gurgaon mein barish hogi kya", {}).args).toEqual({ city: "gurgaon", day: "tomorrow" });
        expect(jarvis.intentOf("aaj ka mausam", {}).args.day).toBe("today");
    });

    test("a bare yes or no with nothing waiting", async () => {
        expect((await jarvis.think("o9", "nahi", world("{}").deps)).reply).toBe("Okay.");
    });
});

describe("jarvis: the agent (any question, several tools, memory, streaming)", () => {
    /** An in-memory stand-in for utils/jarvisMemory. */
    const memStub = () => { const m = { turns: [], facts: [] }; return { m, load: async () => ({ turns: m.turns.slice(), facts: m.facts.slice() }), addTurns: async (o, list) => { m.turns.push(...list); }, remember: async (o, f) => (/password/i.test(f) ? { error: "no passwords" } : (m.facts.push(f), { ok: true })), forget: async (o, w) => { const b = m.facts.length; m.facts = m.facts.filter((f) => !f.includes(w)); return b - m.facts.length; } }; };

    test("two tools in one turn, then one answer from both", async () => {
        const w = world("");
        let round = 0;
        w.deps.brain = async ({ messages }) => {
            round++;
            if (round === 1) return { content: "", toolCalls: [{ id: "a", name: "where_is", args: { person: "Papa" } }, { id: "b", name: "weather", args: {} }] };
            const results = messages.filter((m) => m.role === "tool").map((m) => m.content);
            return { content: `Papa is out and it is ${/21°C/.test(results[1]) ? "21°C" : "?"}.`, toolCalls: [] };
        };
        const out = await jarvis.think("o1", "papa bahar hain to wahan ka haal batao", w.deps);
        expect(out.reply).toBe("Papa is out and it is 21°C.");
        expect(out.tools).toEqual(["where_is", "weather"]);
    });

    test("the conversation is remembered, so a follow-up reaches the model with the earlier turns", async () => {
        const w = world('{"answer":"Mukta is at home."}');
        const mem = memStub();
        w.deps.memory = mem;
        let seen = null;
        const brain = w.deps.brain;
        w.deps.brain = async (o) => { seen = o.messages; return brain(o); };
        await jarvis.think("o1", "papa kahan hai", w.deps);                  // routed by its words, still remembered
        await jarvis.think("o1", "aur mummy?", w.deps);
        expect(seen.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
        expect(seen[1].content).toBe("papa kahan hai");
        expect(mem.m.turns).toHaveLength(4);
    });

    test("remember, recall and forget; passwords are refused", async () => {
        const w = world('{"tool":"remember","args":{"fact":"Tanush ka office Gurgaon mein hai"}}');
        const mem = memStub();
        w.deps.memory = mem;
        expect((await jarvis.think("o1", "yaad rakhna mera office gurgaon mein hai", w.deps)).reply).toBe("Okay, I'll remember that.");
        expect(mem.m.facts).toEqual(["Tanush ka office Gurgaon mein hai"]);
        const r = world('{"tool":"recall","args":{}}'); r.deps.memory = mem;
        expect((await jarvis.think("o1", "tumhe mere baare mein kya yaad hai", r.deps)).reply).toContain("Gurgaon");
        const p = world('{"tool":"remember","args":{"fact":"my password is 1234"}}'); p.deps.memory = mem;
        expect((await jarvis.think("o1", "remember my password is 1234", p.deps)).reply).toBe("no passwords");
        const f = world('{"tool":"forget","args":{"what":"office"}}'); f.deps.memory = mem;
        expect((await jarvis.think("o1", "office wali baat bhool jao", f.deps)).reply).toBe("Forgotten (1).");
    });

    test("web, mail, music, YouTube and media go to their tools", async () => {
        const one = async (said, q) => (await jarvis.think("o1", q, world(said).deps));
        expect((await one('{"tool":"web_search","args":{"query":"india vs australia score"}}', "india australia match ka score kya hai")).reply).toBe("web: india vs australia score");
        expect((await one('{"tool":"read_mail","args":{}}', "koi naya mail aaya?")).reply).toBe("mail: unread");
        const yt = await one('{"tool":"play_youtube","args":{"query":"Sandeep Maheshwari"}}', "tv par sandeep maheshwari ka video chalao");
        expect(yt.reply).toBe("youtube: Sandeep Maheshwari");
        expect(yt.sent).toHaveLength(1);
        const w = world('{"tool":"play_music","args":{"query":"arijit singh","where":"tv"}}');
        await jarvis.think("o1", "tv pe arijit ke gaane", w.deps);
        expect(w.log.find((l) => l[0] === "rules")).toEqual(["rules", "play arijit singh songs on tv"]);
        const m = world('{"tool":"media","args":{"action":"next"}}');
        await jarvis.think("o1", "agla gaana", m.deps);
        expect(m.log.find((l) => l[0] === "rules")).toEqual(["rules", "next"]);
    });

    test("mail keeps the rest of the turn on the private model", async () => {
        const w = world("");
        const seen = [];
        w.deps.mail = async () => "2 mails: Bank: statement; Rahul: dinner?";
        w.deps.brain = async (o) => { seen.push([o.privateOnly, o.tools.length]); return seen.length === 1 ? { content: "", toolCalls: [{ id: "m", name: "read_mail", args: {} }] } : { content: "Two mails.", toolCalls: [] }; };
        await jarvis.think("o1", "rahul ke mails search karo", w.deps);
        expect(seen).toEqual([[false, jarvis.schemasFor("rahul ke mails search karo").length], [true, 0]]);     // only the tools its words need
        // Gmail not connected: nothing private came back, so the turn may stay on any brain
        const n = world(""); const seen2 = [];
        n.deps.mail = async () => "Gmail is not connected.";
        n.deps.brain = async (o) => { seen2.push(o.privateOnly); return seen2.length === 1 ? { content: "", toolCalls: [{ id: "m", name: "read_mail", args: {} }] } : { content: "Not connected.", toolCalls: [] }; };
        await jarvis.think("o1", "rahul ke mails search karo", n.deps);
        expect(seen2).toEqual([false, false]);
    });

    test("the answer streams as it is written; a routed answer is sent once", async () => {
        const w = world("");
        w.deps.brain = async ({ onText }) => { onText("Hello "); onText("there."); return { content: "Hello there.", toolCalls: [] }; };
        const pieces = [];
        const out = await jarvis.think("o1", "kuch bolo", w.deps, { onText: (p) => pieces.push(p) });
        expect(pieces).toEqual(["Hello ", "there."]);
        expect(out.reply).toBe("Hello there.");
        const r = [];
        await jarvis.think("o1", "koi bill due hai", world("").deps, { onText: (p) => r.push(p) });
        expect(r).toEqual(["bills summary"]);
    });

    test("weather for a named city goes to that city", () => {
        const ctx = { phones: [], aliases: {} };
        expect(jarvis.intentOf("weather in mumbai today", ctx)).toEqual({ tool: "weather", args: { city: "mumbai", day: "today" } });
        expect(jarvis.intentOf("delhi ka mausam kaisa hai", ctx)).toEqual({ tool: "weather", args: { city: "delhi", day: "today" } });
        expect(jarvis.intentOf("aaj mausam kaisa hai", ctx)).toEqual({ tool: "weather", args: { city: "", day: "today" } });
    });
});

describe("jarvis: weather places", () => {
    test("the home city by its old or new name uses home's own place; another city takes its most populated match", async () => {
        const home = { city: "Gurugram, Haryana, India", lat: 28.46, lon: 77.03 };
        expect(jarvis.isHomeCity("gurgaon", home)).toBe(true);
        expect(jarvis.isHomeCity("Gurugram", home)).toBe(true);
        expect(jarvis.isHomeCity("mumbai", home)).toBe(false);
        const fetchImpl = async () => ({ json: async () => ({ results: [{ name: "Gurgaon", admin1: "Maharashtra", country: "India", latitude: 19, longitude: 73, population: 900 }, { name: "Gurugram", admin1: "Haryana", country: "India", latitude: 28.46, longitude: 77.03, population: 876000 }] }) });
        expect((await jarvis.bestPlace("gurgaon", fetchImpl)).city).toBe("Gurugram, Haryana, India");
    });
});

describe("jarvis: the laptop", () => {
    const link = require("../utils/laptopLink");
    test("the tab checks in, Jarvis queues a video for it, the next check-in takes it; old commands and offline laptops are refused", () => {
        const t0 = 1_000_000;
        expect(link.queue("L1", "open_url", { url: "x" }, t0)).toBeNull();                 // no tab yet
        expect(link.poll("L1", { battery: 81.4, charging: true, visible: true }, t0)).toEqual([]);
        const c = link.queue("L1", "open_url", { url: "https://youtu.be/a" }, t0 + 1000);
        expect(link.poll("L1", {}, t0 + 2000).map((x) => x.id)).toEqual([c.id]);
        expect(link.poll("L1", {}, t0 + 3000)).toEqual([]);                                  // taken once
        link.queue("L1", "open_url", { url: "late" }, t0 + 4000);
        expect(link.poll("L1", {}, t0 + 4000 + link.TTL_MS + 1)).toEqual([]);              // too late to play
        expect(link.line("L1", t0 + 5000)).toBe("Laptop: online, battery 81% (charging).");
        expect(link.line("L1", t0 + 4000 + link.TTL_MS + link.ONLINE_MS + 10)).toBe("Laptop: no Stashr tab open on it right now.");
    });

    test("'mac pe gaana chalao' plays on the laptop, the TV stays the default; laptop sentences are Jarvis's", async () => {
        expect(jarvis.wantsJarvis("mac pe arijit ke gaane chalao")).toBe(true);
        expect(jarvis.onLaptop("tv pe gaana chalao")).toBe(false);
        const w = world('{"tool":"play_music","args":{"query":"arijit singh"}}');
        const went = [];
        w.deps.laptop = async (q, o) => { went.push([q, o.music]); return { reply: "Playing on your laptop." }; };
        expect((await jarvis.think("o1", "mac pe arijit ke gaane chalao", w.deps)).reply).toBe("Playing on your laptop.");
        expect(went).toEqual([["arijit singh", true]]);
        const v = world('{"tool":"play_youtube","args":{"query":"Sandeep Maheshwari"}}');
        expect((await jarvis.think("o1", "sandeep maheshwari ka video chalao", v.deps)).reply).toBe("youtube: Sandeep Maheshwari");   // the TV
    });
});

describe("jarvis: the web search reader", () => {
    const web = require("../utils/jarvisWeb");
    test("DuckDuckGo's HTML becomes title, link and snippet; ads are skipped", () => {
        const html = `<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.espncricinfo.com%2Fscore&amp;rut=x">India vs <b>Australia</b> live</a></div><a class="result__snippet" href="x">India 245/3 in 40 overs &amp; going</a></div></div>
            <a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Buy now</a><a class="result__snippet" href="y">ad</a>`;
        const r = web.parseDuck(html);
        expect(r).toHaveLength(1);
        expect(r[0]).toEqual({ title: "India vs Australia live", link: "https://www.espncricinfo.com/score", snippet: "India 245/3 in 40 overs & going" });
        expect(web.asText(r)).toContain("[1] India vs Australia live: India 245/3");
    });
});

describe("jarvis: the brain connection", () => {
    const llm = require("../utils/jarvisLLM");
    test("tool calls with string or object arguments; bad JSON becomes {}", () => {
        expect(llm.toolCallsOf({ tool_calls: [{ id: "x", function: { name: "where_is", arguments: "{\"person\":\"Papa\"}" } }, { function: { name: "weather", arguments: { city: "Delhi" } } }, { function: { name: "recall", arguments: "{bad" } }] }))
            .toEqual([{ id: "x", name: "where_is", args: { person: "Papa" } }, { id: "call_1", name: "weather", args: { city: "Delhi" } }, { id: "call_2", name: "recall", args: {} }]);
    });

    test("a Groq stream: text pieces in order, tool-call pieces joined", async () => {
        const lines = [
            { choices: [{ delta: { content: "Namaste" } }] }, { choices: [{ delta: { content: " Tanush!" } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "where", arguments: "{\"per" } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "_is", arguments: "son\":\"Papa\"}" } }] } }] }
        ].map((j) => `data: ${JSON.stringify(j)}\n\n`).join("") + "data: [DONE]\n\n";
        const body = (async function* () { const b = Buffer.from(lines); yield b.subarray(0, 37); yield b.subarray(37); })();
        const got = [];
        const r = await llm.readStream(body, (t) => got.push(t));
        expect(got).toEqual(["Namaste", " Tanush!"]);
        expect(r.content).toBe("Namaste Tanush!");
        expect(r.toolCalls).toEqual([{ id: "t1", name: "where_is", args: { person: "Papa" } }]);
    });

    test("a limited Groq model rests and the next Groq model answers at once (not the slow local one)", async () => {
        const env = { ...process.env };
        process.env.GROQ_API_KEY = "k1"; delete process.env.GROQ_API_KEY_2; process.env.OLLAMA_URL = "http://ollama";
        process.env.JARVIS_GROQ_MODELS = "big,small";
        llm.cooling.clear();
        const asked = [];
        const fetchImpl = async (url, o) => {
            const b = JSON.parse(o.body); asked.push(b.model || "local");
            if (b.model === "big") return { ok: false, status: 429, headers: { get: () => "30" } };
            return { ok: true, json: async () => ({ choices: [{ message: { content: `from ${b.model}` } }] }) };
        };
        try {
            expect((await llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl })).content).toBe("from small");
            expect((await llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl })).content).toBe("from small");
            expect(asked).toEqual(["big", "small", "small"]);                // "big" is resting after its 429
        } finally { process.env = env; llm.cooling.clear(); }
    });

    test("Groq down (no connection, 5xx): one other Groq model is tried, then the local model, not every Groq model in turn", async () => {
        const env = { ...process.env };
        process.env.GROQ_API_KEY = "k1"; delete process.env.GROQ_API_KEY_2; process.env.OLLAMA_URL = "http://ollama"; delete process.env.JARVIS_GROQ_MODELS;
        llm.cooling.clear();
        const asked = [];
        const fetchImpl = async (url) => { asked.push(url.includes("groq") ? "groq" : "local"); if (url.includes("groq")) return { ok: false, status: 503 }; return { ok: true, json: async () => ({ message: { content: "local" } }) }; };
        try {
            expect((await llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl })).provider).toBe("local");
            expect(asked).toEqual(["groq", "groq", "local"]);
        } finally { process.env = env; llm.cooling.clear(); }
    });

    test("the last round keeps the tools listed but forbids calling them", async () => {
        const env = { ...process.env };
        process.env.GROQ_API_KEY = "k1"; process.env.JARVIS_GROQ_MODELS = "m";
        let body = null;
        const fetchImpl = async (url, o) => { body = JSON.parse(o.body); return { ok: true, json: async () => ({ choices: [{ message: { content: "ok" } }] }) }; };
        try {
            await llm.chat({ messages: [{ role: "user", content: "hi" }], tools: [{ type: "function", function: { name: "x" } }], finalRound: true, fetchImpl });
            expect(body.tool_choice).toBe("none");
            expect(body.tools).toHaveLength(1);
        } finally { process.env = env; }
    });

    test("Groq first with its keys in turn, the local model when every key fails", async () => {
        const env = { ...process.env };
        process.env.GROQ_API_KEY = "k1"; process.env.GROQ_API_KEY_2 = "k2"; process.env.OLLAMA_URL = "http://ollama";
        process.env.JARVIS_GROQ_MODELS = "m1";
        llm.cooling.clear();
        const calls = [];
        const fetchImpl = async (url, o) => {
            calls.push(url.includes("groq") ? o.headers.Authorization : url);
            if (url.includes("groq")) return { ok: false, status: 429 };
            return { ok: true, json: async () => ({ message: { content: "local answer" } }) };
        };
        try {
            const r = await llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl });
            expect(r).toMatchObject({ provider: "local", content: "local answer" });
            expect(calls.slice(0, 2).sort()).toEqual(["Bearer k1", "Bearer k2"]);
            expect(llm.brains({ privateOnly: true }).map((b) => b.id)).toEqual(["local"]);
        } finally { process.env = env; }
    });
});

describe("jarvis: the rules hand over what they do not understand", () => {
    test("unknown sentences are marked, known ones are not", () => {
        expect(parse("mukta ko bolo khana ready hai", []).unknown).toBe(true);
        expect(jarvis.wantsJarvis("Papa ka phone bajao")).toBe(true);      // the music rule would have played "papa phone"
        expect(jarvis.wantsJarvis("lock mukta's mobile")).toBe(true);
        expect(jarvis.wantsJarvis("mukta ko bolo khana ready hai")).toBe(true);
        expect(jarvis.wantsJarvis("volume up")).toBe(false);
        expect(jarvis.wantsJarvis("arijit ke gaane bajao")).toBe(false);
        expect(parse("volume up", [{ kind: "tv", name: "TV", online: true }]).unknown).toBeUndefined();
    });
});

describe("jarvis: which device plays it", () => {
    test("several devices on: Jarvis asks, and the answer plays it there", async () => {
        const w = world('{"tool":"play_music","args":{"query":"arijit singh"}}');
        const played = [];
        w.deps.devicesOnline = async () => ({ tablet: true, tv: true, laptop: true });
        w.deps.laptop = async (q, o) => { played.push(["laptop", q, o.music]); return { reply: `Playing ${q} on the Mac.` }; };
        w.deps.rules = async (cmd) => { played.push(["rules", cmd]); return { reply: "ok" }; };
        const ask = await jarvis.think("o7", "arijit singh ke gaane chalao", w.deps);
        expect(/tablet, TV ya Mac/.test(ask.reply)).toBe(true);
        const out = await jarvis.think("o7", "mac pe", w.deps);
        expect(played).toEqual([["laptop", "arijit singh", true]]);
        expect(out.reply).toBe("Playing arijit singh on the Mac.");
    });
    test("the device said in the words, or only one device on: no question", async () => {
        const w = world('{"tool":"play_music","args":{"query":"lofi"}}');
        const played = [];
        w.deps.devicesOnline = async () => ({ tablet: true, tv: false, laptop: false });
        w.deps.rules = async (cmd) => { played.push(cmd); return { reply: "ok" }; };
        await jarvis.think("o8", "lofi chalao", w.deps);
        await jarvis.think("o8", "tv pe lofi chalao", w.deps);
        expect(played).toEqual(["play lofi songs", "play lofi songs on tv"]);
        expect(jarvis.deviceWord("macbook pe chalao")).toBe("laptop");
    });
});

describe("jarvis: Stashr areas always reach Jarvis (not the quick TV rules)", () => {
    test("a sender's status is not the home status", () => {
        for (const q of ["whatsapp sender ka status batao", "sms sending band karo", "naukri on karo", "telegram test bhejo", "camera se photo lo"]) expect(jarvis.wantsJarvis(q)).toBe(true);
        expect(jarvis.wantsJarvis("tv ki awaaz kam karo")).toBe(false);
    });
});

describe("jarvis: commands are actions, questions are status", () => {
    test("band karo / on karo go to the model; a plain question gets the status", () => {
        expect(jarvis.intentOf("whatsapp sending band karo", {})).toBeNull();
        expect(jarvis.intentOf("linkedin auto apply on karo", {})).toBeNull();
        expect(jarvis.intentOf("aaj whatsapp par kitne message gaye", {}).args.area).toBe("whatsapp");
        expect(jarvis.intentOf("linkedin ka status", {}).args.area).toBe("linkedin");
    });
});

describe("jarvis: a call or a link on a family phone", () => {
    const pushed = (w) => w.log.filter((l) => l[0] === "pushdata").map((l) => [l[1], l[2]]);

    test("call_from_phone asks first, then pushes the number to the phone that makes the call", async () => {
        const w = world('{"tool":"call_from_phone","args":{"who":"papa","to":"mummy"}}');
        const ask = await jarvis.think("o1", "papa ke phone se mummy ko call karo", w.deps);
        expect(ask.reply).toBe("Make Papa's phone call Mukta? Say “yes” to confirm.");
        expect(pushed(w)).toEqual([]);
        const done = await jarvis.think("o1", "haan", w.deps);
        expect(done.reply).toContain("opens the dialer to call Mukta");
        expect(pushed(w)).toEqual([["a1", { type: "call", number: "919811946056", name: "Mukta" }]]);
    });

    test("a plain number works; no target or a bad number is asked about and nothing is sent", async () => {
        const w = world('{"tool":"call_from_phone","args":{"who":"mukta","to":"+91 98999 00011"}}');
        expect((await jarvis.think("o1", "mukta ke phone se +91 98999 00011 call karo", w.deps)).reply).toBe("Make Mukta's phone call 919899900011? Say “yes” to confirm.");
        await jarvis.think("o1", "yes", w.deps);
        expect(pushed(w)).toEqual([["b2", { type: "call", number: "919899900011", name: "919899900011" }]]);

        const none = world('{"tool":"call_from_phone","args":{"who":"papa","to":"the plumber"}}');
        expect((await jarvis.think("o1", "papa ke phone se plumber ko call karo", none.deps)).reply).toContain("Whom should Papa's phone call");
        expect(jarvis.answersPending("o1", "yes")).toBe(false);
        const nobody = world('{"tool":"call_from_phone","args":{"who":"papa"}}');
        expect((await jarvis.think("o1", "papa ke phone se call karo", nobody.deps)).reply).toContain("Whom should Papa's phone call");
        expect(pushed(none).length + pushed(nobody).length).toBe(0);
    });

    test("only a ticked phone can make the call", async () => {
        const w = world('{"tool":"call_from_phone","args":{"who":"nani","to":"mummy"}}');
        expect((await jarvis.think("o1", "nani ke phone se call karo", w.deps)).reply).toContain("Which phone?");
        const n = world('{"tool":"call_from_phone","args":{"who":"papa","to":"mummy"}}', []);
        expect((await jarvis.think("o1", "papa ke phone se mummy ko call karo", n.deps)).reply).toContain("No family phone is ticked");
        expect(pushed(w).length + pushed(n).length).toBe(0);
    });

    test("open_on_phone: https only, asks first, then pushes the link; no cancels", async () => {
        const w = world('{"tool":"open_on_phone","args":{"person":"mukta","url":"https://maps.google.com/?q=Gurgaon"}}');
        expect((await jarvis.think("o1", "mukta ke phone par yeh link kholo", w.deps)).reply).toBe("Open maps.google.com on Mukta's phone? Say “yes” to confirm.");
        await jarvis.think("o1", "yes", w.deps);
        expect(pushed(w)).toEqual([["b2", { type: "open_url", url: "https://maps.google.com/?q=Gurgaon" }]]);

        const http = world('{"tool":"open_on_phone","args":{"person":"mukta","url":"http://example.com"}}');
        expect((await jarvis.think("o1", "mukta ke phone par link kholo", http.deps)).reply).toBe("I can only open https links on a phone.");
        const js = world('{"tool":"open_on_phone","args":{"person":"mukta","url":"javascript:alert(1)"}}');
        expect((await jarvis.think("o1", "mukta ke phone par link kholo", js.deps)).reply).toBe("I can only open https links on a phone.");
        const c = world('{"tool":"open_on_phone","args":{"person":"papa","url":"https://example.com"}}');
        await jarvis.think("o1", "papa ke phone par link kholo", c.deps);
        expect((await jarvis.think("o1", "nahi", c.deps)).reply).toBe("Okay, cancelled.");
        expect(pushed(http).length + pushed(js).length + pushed(c).length).toBe(0);
    });

    test("the phone commands and their push data are checked", () => {
        const home = require("../utils/home");
        const pc = require("../utils/phoneCommands");
        expect(home.cleanCommand("phone", "call", { number: "98111 22334" })).toEqual({ type: "call", args: { number: "9811122334" } });
        expect(home.cleanCommand("phone", "call", { number: "123456789" })).toBeNull();          // 9 digits
        expect(home.cleanCommand("phone", "call", { number: "12345678901234" })).toBeNull();     // 14 digits
        expect(home.cleanCommand("phone", "call", { number: "98111x22334" })).toBeNull();
        expect(home.cleanCommand("phone", "open_url", { url: "https://example.com/a" })).toEqual({ type: "open_url", args: { url: "https://example.com/a" } });
        for (const url of ["http://example.com", "intent://x#Intent;end", "https://user:pw@example.com", "https://exa mple.com", "file:///sdcard/x"]) expect(home.cleanCommand("phone", "open_url", { url })).toBeNull();
        expect(pc.pushData({ type: "call", args: { number: "919811946056", name: "Mukta" } })).toEqual({ type: "call", number: "919811946056", name: "Mukta" });
        expect(pc.pushData({ type: "notice", args: { text: "hi" } })).toBeNull();               // a notice goes through the queue, not a push
        expect(jarvis.schemasFor("papa ke phone se mummy ko call karo").map((t) => t.function.name).includes("call_from_phone")).toBe(true);
        expect(jarvis.schemasFor("mukta ke phone par yeh link kholo").map((t) => t.function.name).includes("open_on_phone")).toBe(true);
    });
});

describe("jarvis: each sentence gets only its tools", () => {
    test("phones for people, media for music, always web search and Stashr actions; Hindi script too", () => {
        const names = (q) => jarvis.schemasFor(q).map((t) => t.function.name);
        expect(names("papa kahan hai").includes("where_is")).toBe(true);
        expect(names("पापा कहाँ हैं").includes("where_is")).toBe(true);
        expect(names("arijit ke gaane chalao").includes("play_music")).toBe(true);
        expect(names("capital of japan kya hai")).toEqual(["weather", "web_search", "recall", "stashr_do"]);
        expect(names("mails padho").includes("read_mail")).toBe(true);
    });
});

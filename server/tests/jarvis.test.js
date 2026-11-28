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
            llm: async (system, text) => { log.push(["llm", text, system]); return typeof said === "function" ? said(text) : said; },
            whereIs: (s, p) => (p._id === "a1" ? { state: "away", distanceKm: 4.2 } : { state: "home" }),
            push: async (p, data) => { log.push(["push", p._id, data.type]); return true; },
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

    test("the prompt names every tool and the ticked people", () => {
        const s = jarvis.systemPrompt(["Papa", "Mukta"]);
        for (const t of jarvis.TOOLS) expect(s).toContain(t.name + "(");
        expect(s).toContain("Papa, Mukta");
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
        expect((await jarvis.think("o1", "mukta ka phone bajao", w.deps)).reply).toContain("Ringing Mukta");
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

    test("an invented tool gets a second, plain answer", async () => {
        const w = world((text) => (w.log.filter((l) => l[0] === "llm").length === 1 ? '{"tool":"calculate","args":{"a":15}}' : '{"answer":"180"}'));
        expect((await jarvis.think("o1", "what is 15 times 12", w.deps)).reply).toBe("180");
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
        expect((await jarvis.think("o1", "hello", world('{"answer":"Namaste! Kya karna hai?"}').deps)).reply).toBe("Namaste! Kya karna hai?");
        expect((await jarvis.think("o1", "mausam?", world('{"tool":"weather","args":{}}').deps)).reply).toContain("21°C");
        expect((await jarvis.think("o1", "papa kal kab nikle", world('{"tool":"history","args":{"question":"papa kal kab nikle"}}').deps)).reply).toBe("history: papa kal kab nikle");
        const quiet = await jarvis.think("o1", "hello", world(null).deps);
        expect(quiet.modelDown).toBe(true);
        expect(quiet.error).toBeUndefined();         // not an error for the routes: the reply explains it
    });

    test("a slow model: the tablet hears 'thinking' and gets the answer later", async () => {
        const w = world('{"answer":"Late answer"}');
        let release;
        w.deps.llm = () => new Promise((r) => { release = r; });
        let later = null;
        const first = await jarvis.ask("o1", "kuch bhi", { deps: w.deps, budgetMs: 20, late: (out) => { later = out; } });
        expect(first.later).toBe(true);
        release('{"answer":"Late answer"}');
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
            .toBe("In November 2026 you spent ₹12,346 and received ₹50,000. Most went on Food ₹4,000, Fuel ₹2,000. 2 have no category yet.");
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
        expect(t("servers theek chal rahe hain")).toEqual(["stashr", "servers"]);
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

    test("everything else is left to the model", () => {
        expect(t("hello jarvis kaise ho")).toBeNull();
        expect(t("what is 15 times 12")).toBeNull();
        expect(t("TV ki awaaz kam karo")).toBeNull();
    });

    test("plain talk is answered with the chat prompt; Devanagari is not used (the voice reads English letters)", async () => {
        const w = world('{"answer":"x"}');
        w.deps.chat = async () => "Main badhiya hoon! Aap batao, kya karna hai?";
        expect((await jarvis.think("o1", "kaise ho", w.deps)).reply).toBe("Main badhiya hoon! Aap batao, kya karna hai?");
        w.deps.chat = async () => "मैं ठीक हूँ";
        expect((await jarvis.think("o1", "kaise ho", w.deps)).reply).toBe("x");
        expect(jarvis.cleanChat("“Hello!”")).toBe("Hello!");
    });

    test("a question about the laptop never becomes a TV command, even when the model picks the home tool", async () => {
        for (const q of ["mera laptop ka battery kitna hai", "laptop band karo", "what is the capital of France"]) {
            const w = world('{"tool":"home","args":{"command":"volume down"}}');
            w.deps.chat = async () => "I can't see the laptop yet.";
            const out = await jarvis.think("o1", q, w.deps);
            expect(w.log.filter((l) => l[0] === "rules")).toHaveLength(0);
            expect(out.reply).toBe("I can't see the laptop yet.");
        }
        const w = world('{"tool":"home","args":{"command":"volume down"}}');
        await jarvis.think("o1", "tv ki awaaz thodi kam karo", w.deps);
        expect(w.log.filter((l) => l[0] === "rules")).toHaveLength(1);
        expect(jarvis.intentOf("mera laptop ka battery kitna hai", { phones: [papa, mukta] })).toBeNull();
    });

    test("a bare yes or no with nothing waiting", async () => {
        expect((await jarvis.think("o9", "nahi", world("{}").deps)).reply).toBe("Okay.");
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

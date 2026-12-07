/*
 * Jarvis 2.0 (docs/JARVIS_2.md): the global Groq switch, cancelled turns, spoken answers, the reply language, the memory Jarvis
 * offers to keep, the facts that fit the question, and the same action twice. Offline: every model and store is faked.
 */
const { describe, test, beforeEach, afterEach } = require("node:test");
const expect = require("./expect");
const assert = require("node:assert/strict");
const jarvis = require("../utils/jarvis");
const llm = require("../utils/jarvisLLM");
const sw = require("../utils/groqSwitch");

const papa = { _id: "a1", name: "Papa's Pixel", person: "Papa", status: { battery: 54 }, lastSeen: new Date() };

/** A fake world: `said(text, opts)` is the brain; turns and suggested facts are recorded. */
function world(said, { settings = { timezone: "Asia/Kolkata" } } = {}) {
    const log = [], turns = [], suggested = [];
    const deps = {
        context: async () => ({ settings, phones: [papa], aliases: { papa: "Papa" } }),
        brain: async (o) => { log.push(["brain", o]); return typeof said === "function" ? said(o) : { content: String(said || ""), toolCalls: [] }; },
        memory: {
            load: async () => ({ turns: [], facts: ["Office is in Gurgaon", "Is learning Azure"] }),
            addTurns: async (owner, list) => { turns.push(...list); },
            suggest: async (owner, text) => { suggested.push(text); return true; }
        },
        push: async (p, d) => { log.push(["push", p._id, d.type]); return true; },
        whereIs: () => ({ state: "home" }),
        note: async () => {},
        logAction: async () => {}
    };
    return { log, turns, suggested, deps };
}

const saved = { ...process.env };
beforeEach(() => { jarvis.pending.clear(); jarvis.recentDone.clear(); sw.reset(); llm.cooling.clear(); });
afterEach(() => { process.env = { ...saved }; sw.reset(); llm.cooling.clear(); });

describe("jarvis 2: the global Groq switch is never bypassed", () => {
    test("off: no Groq keys, no Groq brain, and a turn goes to the in-house model only", async () => {
        process.env.GROQ_API_KEY = "k1"; process.env.OLLAMA_URL = "http://local.test"; process.env.JARVIS_GROQ_MODELS = "m1";
        expect(llm.groqKeys().length).toBe(1);
        sw.set(false);
        expect(llm.groqKeys()).toEqual([]);
        expect(llm.brains({ mode: "cloud" }).map((b) => b.id)).toEqual(["local"]);
        const asked = [];
        const fetchImpl = async (url) => { asked.push(url); return { ok: true, json: async () => ({ message: { content: "from the house" } }) }; };
        const r = await llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl, tier: "chat", mode: "cloud" });
        expect(r.provider).toBe("local");
        expect(asked.every((u) => !/groq/.test(u))).toBe(true);
    });

    test("off: research (Groq's web search) refuses without calling anyone; on again: Groq is used", async () => {
        process.env.GROQ_API_KEY = "k1"; process.env.JARVIS_GROQ_MODELS = "m1"; delete process.env.OLLAMA_URL;
        sw.set(false);
        let calls = 0;
        const fetchImpl = async () => { calls++; return { ok: true, json: async () => ({ choices: [{ message: { content: "groq" } }] }) }; };
        await assert.rejects(llm.research({ messages: [{ role: "user", content: "news" }], fetchImpl }));
        await assert.rejects(llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl, tier: "chat" }), /No AI brain/);
        expect(calls).toBe(0);
        sw.set(true);
        expect((await llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl, tier: "chat" })).provider).toBe("groq");
        expect(calls).toBe(1);
    });
});

describe("jarvis 2: cancelling a turn (barge-in, page closed)", () => {
    test("an already cancelled turn never calls a model", async () => {
        process.env.GROQ_API_KEY = "k1"; process.env.OLLAMA_URL = "http://local.test";
        let calls = 0;
        const ctl = new AbortController(); ctl.abort();
        await assert.rejects(llm.chat({ messages: [{ role: "user", content: "hi" }], fetchImpl: async () => { calls++; }, signal: ctl.signal }), (e) => e.aborted === true);
        expect(calls).toBe(0);
    });

    test("cancelled mid-answer: the stream stops and no other key or model is tried", async () => {
        process.env.GROQ_API_KEY = "k1"; process.env.GROQ_API_KEY_2 = "k2"; process.env.JARVIS_GROQ_MODELS = "m1,m2"; process.env.OLLAMA_URL = "http://local.test";
        const ctl = new AbortController();
        let calls = 0;
        const fetchImpl = async (url, o) => {
            calls++;
            const body = (async function* () {
                yield Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: "So basically, " } }] })}\n\n`);
                await new Promise((resolve, reject) => {
                    const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
                    if (o.signal.aborted) fail(); else o.signal.addEventListener("abort", fail);
                });
            })();
            return { ok: true, body };
        };
        const heard = [];
        const p = llm.chat({ messages: [{ role: "user", content: "explain" }], fetchImpl, signal: ctl.signal, onText: (t) => { heard.push(t); ctl.abort(); } });
        await assert.rejects(p, (e) => e.aborted === true);
        expect(calls).toBe(1);
        expect(heard).toEqual(["So basically, "]);
    });

    test("talked over: the question and what was said are remembered as [interrupted]; no error is spoken", async () => {
        const ctl = new AbortController();
        const w = world((o) => { o.onText("So basically, the main reason is "); ctl.abort(); throw llm.cancelled(ctl.signal); });
        const pieces = [];
        const out = await jarvis.think("o1", "why is the sky blue in the evening", w.deps, { onText: (p) => pieces.push(p), signal: ctl.signal, source: "tablet" });
        expect(out.interrupted).toBe(true);
        expect(out.reply).toBe("So basically, the main reason is");
        expect(pieces.join("")).not.toContain("brain is not answering");
        expect(w.turns.map((t) => t.content)).toEqual(["why is the sky blue in the evening", "So basically, the main reason is [interrupted]"]);
    });

    test("cancelled between the model's tool call and the tool: nothing is done on his behalf", async () => {
        const ctl = new AbortController();
        const w = world(() => { ctl.abort(); return { content: "", toolCalls: [{ id: "c1", name: "ring_phone", args: { person: "Papa" } }] }; });
        const out = await jarvis.think("o1", "could you give papa a buzz", w.deps, { signal: ctl.signal, source: "website" });
        expect(out.interrupted).toBe(true);
        expect(w.log.filter((l) => l[0] === "push")).toEqual([]);
        expect(jarvis.pending.size).toBe(0);
    });

    test("talked over and asked again at once: the new question reads the answer that was cut off", async () => {
        const stored = [];
        const ctl = new AbortController();
        let started;
        const going = new Promise((r) => { started = r; });
        const seen = [];
        const w = world((o) => {
            if (!seen.length && !ctl.signal.aborted && o.onText && !w.cut) {
                w.cut = true;
                o.onText("There are three reasons. First, the hum of the road. Second, ");
                started();
                return new Promise((_, rej) => { const f = () => rej(llm.cancelled(ctl.signal)); if (ctl.signal.aborted) f(); else ctl.signal.addEventListener("abort", f); });
            }
            seen.push(o.messages.map((m) => m.content).join("\n"));
            return { content: "The second one is the warm car.", toolCalls: [] };
        });
        w.deps.memory.load = async () => ({ turns: stored.map((t) => ({ ...t })), facts: [] });
        w.deps.memory.addTurns = async (owner, list) => { await new Promise((r) => setTimeout(r, 30)); stored.push(...list); };
        const one = jarvis.think("o1", "why do long drives make me so sleepy", w.deps, { onText: () => {}, signal: ctl.signal, source: "tablet" });
        await going;
        // The tablet closes the old answer and asks at once; the server notices the closed connection a moment after the new question.
        const two = jarvis.think("o1", "tell me the second reason", w.deps, { onText: () => {}, source: "tablet" });
        setTimeout(() => ctl.abort(), 20);
        const [a, b] = await Promise.all([one, two]);
        expect(a.interrupted).toBe(true);
        expect(b.reply).toBe("The second one is the warm car.");
        expect(seen[0]).toContain("Second, [interrupted]");
    });

    test("a turn whose app is already gone runs nothing at all, not even an instant rule", async () => {
        const ctl = new AbortController(); ctl.abort();
        const w = world("unused");
        const out = await jarvis.think("o1", "ring papa's phone", w.deps, { signal: ctl.signal, source: "tablet" });
        expect(out.interrupted).toBe(true);
        expect(jarvis.pending.size).toBe(0);
        expect(w.log).toEqual([]);
    });
});

describe("jarvis 2: talking like a person", () => {
    test("spoken answers: short natural sentences, no lists or markdown, follow-ups and interruptions understood", () => {
        const p = jarvis.persona({ spoken: true });
        expect(p).toContain("1 or 2 short sentences");
        expect(p).toContain("no lists, bullet points, tables");
        expect(p).toContain("\"it\"");
        expect(p).toContain("[interrupted]");
        expect(p).toContain("Never name the AI model");
        expect(p).not.toContain("never spoken aloud");
    });

    test("text answers (typed, Telegram) may use short lists", () => {
        const p = jarvis.persona({ spoken: false });
        expect(p).toContain("shown on screen as text");
        expect(p).toContain("Short lists");
    });

    test("the agent writes for the ear on the tablet and for the eye when the website is silent", async () => {
        const w = world("Sure.");
        await jarvis.think("o1", "what is cashkaro exactly", w.deps, { source: "tablet" });
        await jarvis.think("o1", "what is cashkaro exactly", w.deps, { source: "website", spoken: false });
        const systems = w.log.filter((l) => l[0] === "brain").map((l) => l[1].messages[0].content);
        expect(systems[0]).toContain("talking to you out loud");
        expect(systems[1]).toContain("shown on screen as text");
    });

    test("the language he spoke, from the words", () => {
        expect(jarvis.langOf("papa kahan hai")).toBe("hinglish");
        expect(jarvis.langOf("aaj mausam kaisa hai")).toBe("hinglish");
        expect(jarvis.langOf("what is cashkaro")).toBe("en");
        expect(jarvis.langOf("नमस्ते जार्विस")).toBe("hi");
    });

    test("reply language: English by default; Hinglish in English letters when he chose 'match' and spoke Hinglish", async () => {
        expect(jarvis.replyLanguageLine("en", "hinglish")).toContain("clear, natural English");
        expect(jarvis.replyLanguageLine("match", "en")).toContain("clear, natural English");
        expect(jarvis.replyLanguageLine("match", "hinglish")).toContain("Hinglish written in English letters");
        const w = world("Theek hai.", { settings: { timezone: "Asia/Kolkata", jarvis: { replyLang: "match" } } });
        await jarvis.think("o1", "mujhe azure ke baare mein batao", w.deps, { source: "tablet" });
        expect(w.log.find((l) => l[0] === "brain")[1].messages[0].content).toContain("Hinglish written in English letters");
    });

    test("the in-house model keeps one fixed prompt: the reply language moves in front of the question", () => {
        const sys = jarvis.persona({ replyLang: "match", heard: "hinglish" });
        const { messages } = jarvis.localForm([{ role: "system", content: sys }, { role: "user", content: "kya haal" }]);
        expect(messages[0].content).not.toContain("Reply language:");
        expect(messages[1].content).toContain("Reply language:");
    });
});

describe("jarvis 2: memory", () => {
    test("something he says about himself is only suggested, never stored as a fact by itself", async () => {
        const w = world("Nice, Azure is a good one to learn.");
        await jarvis.think("o1", "I am learning Azure", w.deps, { source: "tablet" });
        expect(w.suggested).toEqual(["Is learning Azure"]);
        expect(jarvis.selfFact("main Azure seekh raha hoon")).toBe("Is learning Azure");
        expect(jarvis.selfFact("I prefer short answers")).toBe("Prefers short answers");
        expect(jarvis.selfFact("I don't like spicy food")).toBe("Doesn't like spicy food");
        expect(jarvis.selfFact("my password is 1234")).toBe("");
        expect(jarvis.selfFact("I work at 221 Baker Street 400001")).toBe("");
        expect(jarvis.selfFact("what is cashkaro")).toBe("");
    });

    test("Jarvis asks out loud before remembering it: “yes” keeps it, “no” drops it, and it is never asked twice", async () => {
        const decided = [];
        const w = world("Nice, Azure is a good one to learn.");
        w.deps.memory.decide = async (owner, text, keep) => { decided.push([text, keep]); return { ok: true }; };
        const spoken = [];
        const out = await jarvis.think("o1", "I am learning Azure", w.deps, { source: "tablet", onText: (p) => spoken.push(p) });
        expect(out.reply).toBe("Nice, Azure is a good one to learn. Should I remember that you're learning Azure?");
        expect(spoken.join("")).toContain("Should I remember that you're learning Azure?");
        expect(out.confirm).toEqual({ tool: "remember_fact" });
        const yes = await jarvis.think("o1", "haan", w.deps, { source: "tablet" });
        expect(yes.reply).toBe("Okay, I'll remember that.");
        expect(decided).toEqual([["Is learning Azure", true]]);
        expect(jarvis.pending.size).toBe(0);

        await jarvis.think("o1", "I prefer short answers", w.deps, { source: "tablet" });
        expect((await jarvis.think("o1", "no", w.deps, { source: "tablet" })).reply).toBe("Okay, I won't keep that.");
        expect(decided[1]).toEqual(["Prefers short answers", false]);

        // Already known or already suggested (the store says no): nothing is asked.
        w.deps.memory.suggest = async () => false;
        const again = await jarvis.think("o1", "I am learning Azure", w.deps, { source: "tablet" });
        expect(again.reply).toBe("Nice, Azure is a good one to learn.");
        expect(jarvis.pending.size).toBe(0);
    });

    test("only the facts that fit the question (and the newest) are sent, not all of them", () => {
        const facts = Array.from({ length: 30 }, (_, i) => `Fact number ${i}`);
        facts[3] = "Is learning Azure for the AZ-104 exam";
        const got = jarvis.relevantFacts(facts, "explain availability zones in azure", 8);
        expect(got).toHaveLength(8);
        expect(got).toContain("Is learning Azure for the AZ-104 exam");
        expect(got).toContain("Fact number 29");
        expect(jarvis.relevantFacts(["a", "b"], "x")).toEqual(["a", "b"]);
    });
});

describe("jarvis 2: actions", () => {
    test("the same confirmed action twice within a minute asks once more before doing it again", async () => {
        const w = world(() => ({ content: "", toolCalls: [{ id: "c1", name: "ring_phone", args: { person: "Papa" } }] }));
        const t0 = Date.now();
        expect((await jarvis.think("o1", "please ring papa's phone", w.deps, { now: t0 })).confirm).toBeTruthy();
        await jarvis.think("o1", "yes", w.deps, { now: t0 + 1000 });
        expect(w.log.filter((l) => l[0] === "push")).toHaveLength(1);
        expect((await jarvis.think("o1", "please ring papa's phone", w.deps, { now: t0 + 5000 })).confirm).toBeTruthy();
        const again = await jarvis.think("o1", "yes", w.deps, { now: t0 + 6000 });
        expect(again.reply).toContain("Do it again?");
        expect(w.log.filter((l) => l[0] === "push")).toHaveLength(1);
        await jarvis.think("o1", "yes", w.deps, { now: t0 + 7000 });
        expect(w.log.filter((l) => l[0] === "push")).toHaveLength(2);
    });

    test("every answer carries the server's timing, without naming a model", async () => {
        const w = world("Hello there.");
        const out = await jarvis.think("o1", "tell me something interesting about owls", w.deps, { source: "tablet" });
        expect(typeof out.timing.firstMs).toBe("number");
        expect(typeof out.timing.totalMs).toBe("number");
        expect(JSON.stringify(out.timing)).not.toMatch(/gpt|qwen|llama/i);
    });
});

describe("jarvis 2: the errors in the live log", () => {
    const mac = require("../utils/macLink");
    const actions = require("../utils/jarvisActions");
    const real = { online: mac.online, send: mac.send };
    let sent;
    /** A fake Mac that answers like the real one did: no app called that, and no Spotify or Music open. */
    beforeEach(() => {
        sent = [];
        mac.online = () => true;
        mac.send = async (owner, type, args) => {
            sent.push([type, args]);
            if (type === "open_app" && /web|website/.test(args.app)) return { ok: false, text: `I couldn't find an app called ${args.app} on your Mac` };
            if (type === "open_app" && args.app === "whatsapp") return { ok: false, text: "I couldn't find an app called whatsapp on your Mac" };
            if (type === "media") return { ok: false, text: "neither Spotify nor Music is open on the Mac" };
            return { ok: true, text: "" };
        };
    });
    afterEach(() => { mac.online = real.online; mac.send = real.send; });

    test("“whatsapp web (on chrome)” and “station website” open as pages, not as Mac apps", async () => {
        expect((await actions.run("o1", { action: "mac_open_app", text: "whatsapp web on chrome" })).reply).toBe("Opening web.whatsapp.com on your Mac.");
        expect((await actions.run("o1", { action: "mac_open_app", text: "station website" })).reply).toBe("Searching for station website on your Mac.");
        expect(sent).toEqual([["open_url", { url: "https://web.whatsapp.com" }], ["open_url", { url: "https://www.google.com/search?q=station%20website" }]]);
        // A real app still opens as an app; a site's plain name that is no app there opens the site.
        sent.length = 0;
        expect((await actions.run("o1", { action: "mac_open_app", text: "Spotify" })).reply).toBe("Opening Spotify on your Mac.");
        expect((await actions.run("o1", { action: "mac_open_app", text: "whatsapp" })).reply).toBe("whatsapp isn't an app on your Mac, so I opened its website.");
        expect(sent.map((x) => x[0])).toEqual(["open_app", "open_app", "open_url"]);
        expect(actions.siteOf("VS Code")).toBeNull();
        expect(actions.siteOf("irctc.co.in")).toBe("https://irctc.co.in");
    });

    test("a song asked for on the Mac with no music app open plays on YouTube there; pause says what is true", async () => {
        const out = await actions.run("o1", { action: "mac_media", value: "play guzarish on my macbook" });
        expect(out.reply).toBe("Spotify and Music aren't open on your Mac, so I opened YouTube for “guzarish” there.");
        expect(sent[1]).toEqual(["open_url", { url: "https://www.youtube.com/results?search_query=guzarish" }]);
        expect((await actions.run("o1", { action: "mac_media", value: "pause the song on macbook" })).reply).toBe("Nothing is playing in Spotify or Music on your Mac. If it's playing in the browser, pause it there.");
        // Plain "play" with nothing to search: the Mac's own answer, nothing else opened.
        sent.length = 0;
        expect((await actions.run("o1", { action: "mac_media", value: "play" })).reply).toContain("neither Spotify nor Music");
        expect(sent.map((x) => x[0])).toEqual(["media"]);
    });
});

describe("jarvis 2: choosing the reply language by voice (the tablet has no settings page for it)", () => {
    test("“Hinglish mein baat karo” / “answer in English” change it at once; questions about a language do not", async () => {
        const j = require("../utils/jarvis");
        const a = require("../utils/jarvisActions");
        expect(j.intentOf("Hinglish mein baat karo", {}).args.action).toBe("jarvis_language");
        expect(j.intentOf("answer me in English", {}).args.action).toBe("jarvis_language");
        expect(j.intentOf("how do you speak thank you in hindi", {})).toBeNull();
        expect(a.replyLangOf("hindi mein jawab do")).toBe("match");
        expect(a.replyLangOf("reply in english")).toBe("en");
        const calls = [];
        const self = { call: async (owner, method, path, body) => { calls.push([method, path, body]); return { status: 200, json: { replyLang: body.replyLang } }; } };
        expect((await a.run("o1", { action: "jarvis_language", value: "hinglish mein baat karo" }, { self })).reply).toBe("Okay, I'll answer in the language you speak. Hinglish stays in English letters.");
        expect(calls).toEqual([["PUT", "/home/jarvis/style", { replyLang: "match" }]]);
    });
});

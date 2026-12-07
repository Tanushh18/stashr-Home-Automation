/*
 * Jarvis 2.0 end to end, through the real app and database: a talk turn whose app goes away mid-answer stops the model at once
 * and is remembered as interrupted; the global Groq switch (AI Infrastructure) keeps every Jarvis turn off Groq; the memory
 * Jarvis suggests is kept or dropped by the owner; the reply language is saved.
 * The in-house model is a small fake Ollama on this machine; Groq is caught at fetch() and never reached.
 */
const { describe, test, before: beforeAll, after: afterAll } = require("node:test");
const expect = require("./expect");
const http = require("node:http");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.HOME_ROUTING = "off";
process.env.PLACE_NAMES = "off";
process.env.GROQ_API_KEY = "gsk_test_never_used";
process.env.JARVIS_GROQ_MODELS = "m1";

// The fake in-house model: streams the first sentence at once, then holds the rest until the request is closed (or `release`).
const ollama = { seen: [], closed: 0, hold: true };
const fake = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
        const j = JSON.parse(body || "{}");
        ollama.seen.push(j);
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        res.write(JSON.stringify({ message: { role: "assistant", content: "So basically, the main reason is " }, done: false }) + "\n");
        if (!ollama.hold) { res.end(JSON.stringify({ message: { role: "assistant", content: "light scattering." }, done: true }) + "\n"); return; }
        res.on("close", () => { ollama.closed++; });
    });
});

// Groq is caught here: any call to it is counted and refused.
const groqCalls = [];
const realFetch = global.fetch;
global.fetch = (url, opts) => {
    if (/api\.groq\.com/.test(String(url))) { groqCalls.push(String(url)); return Promise.resolve(new Response("{}", { status: 503 })); }
    return realFetch(url, opts);
};

const app = require("../app");
let mongo, server, base;
beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await new Promise((r) => fake.listen(0, "127.0.0.1", r));
    process.env.OLLAMA_URL = `http://127.0.0.1:${fake.address().port}`;
    server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
    process.env.PORT = String(server.address().port);              // Jarvis's actions call Stashr's own API here (utils/stashrSelf.js)
});
afterAll(async () => {
    global.fetch = realFetch;
    server.close(); fake.close();
    await mongoose.disconnect(); await mongo.stop();
});

const signUp = async (email) => {
    await request(app).post("/register").send({ name: "Tanush", email, password: "master-pass", cpassword: "master-pass" });
    const res = await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" });
    return { Authorization: `Bearer ${res.body.token}` };
};
const owner = async (email) => (await require("../models/schema").findOne({ email }))._id;
const wait = async (ok, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

/** One talk turn over real HTTP; `cutAfterFirst`: the app goes away as soon as the first words arrive (barge-in). */
function talk(auth, text, { cutAfterFirst = false, voice } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(base + "/home/jarvis/talk", { method: "POST", headers: { ...auth, "Content-Type": "application/json" } }, (res) => {
            let got = "";
            res.on("data", (c) => {
                got += c;
                if (cutAfterFirst && got.includes("\"t\":\"text\"")) { req.destroy(); resolve(got); }
            });
            res.on("end", () => resolve(got));
            res.on("error", () => resolve(got));
        });
        req.on("error", (e) => (cutAfterFirst ? resolve("") : reject(e)));
        req.end(JSON.stringify({ text, ...(voice === undefined ? {} : { voice }) }));
    });
}

describe("jarvis 2 end to end", () => {
    test("talked over mid-answer: the model is stopped at once and the turn is remembered as interrupted", async () => {
        const auth = await signUp("cut@example.com");
        require("../utils/groqSwitch").set(false);
        ollama.hold = true;
        const before = ollama.closed;
        const got = await talk(auth, "why is the sky blue in the evening", { cutAfterFirst: true });
        expect(got).toContain("So basically");
        expect(await wait(() => ollama.closed > before)).toBe(true);          // the model's request was closed, not left running
        const me = await owner("cut@example.com");
        const mem = require("../utils/jarvisMemory");
        expect(await wait(async () => (await mem.load(me)).turns.length === 2)).toBe(true);
        const turns = (await mem.load(me)).turns;
        expect(turns[0].content).toBe("why is the sky blue in the evening");
        expect(turns[1].content).toBe("So basically, the main reason is [interrupted]");
    });

    test("the global Groq switch off (saved on the AI page): Jarvis answers on the in-house model and never calls Groq", async () => {
        const auth = await signUp("groq@example.com");
        const settings = require("../aiGateway/lib/settings");
        const sw = require("../utils/groqSwitch");
        await settings.saveSettings({ fallback: { enabled: false } });
        sw.reset();                                                     // as after a restart: the switch is read from the database
        ollama.hold = false;
        groqCalls.length = 0;
        const asked = ollama.seen.length;
        const out = await talk(auth, "tell me something about light");
        const done = out.trim().split("\n").map((l) => JSON.parse(l)).pop();
        expect(done.t).toBe("done");
        expect(done.reply).toContain("light scattering");
        expect(groqCalls).toEqual([]);
        expect(ollama.seen.length).toBe(asked + 1);
        expect(ollama.seen[ollama.seen.length - 1].messages[0].content).toContain("talking to you out loud");
        const status = await request(app).get("/home/jarvis").set(auth);
        expect(status.body.model.groqEnabled).toBe(false);

        // On again: Groq is asked first (here it refuses), and the in-house model still answers.
        await settings.saveSettings({ fallback: { enabled: true } });
        sw.reset();
        await talk(auth, "tell me something about light");
        expect(groqCalls.length > 0).toBe(true);
    });

    test("the website's silent mode asks for an on-screen answer", async () => {
        const auth = await signUp("silent@example.com");
        require("../utils/groqSwitch").set(false);
        ollama.hold = false;
        await talk(auth, "tell me something about owls", { voice: false });
        expect(ollama.seen[ollama.seen.length - 1].messages[0].content).toContain("shown on screen as text");
    });

    test("memory by voice: Jarvis asks after its answer, and “yes” keeps it; the reply language changes by voice", async () => {
        const auth = await signUp("voice-keep@example.com");
        require("../utils/groqSwitch").set(false);
        ollama.hold = false;
        const first = (await talk(auth, "I prefer short answers")).trim().split("\n").map((l) => JSON.parse(l)).pop();
        expect(first.reply.endsWith("Should I remember that you prefer short answers?")).toBe(true);
        const yes = (await talk(auth, "yes")).trim().split("\n").map((l) => JSON.parse(l)).pop();
        expect(yes.reply).toBe("Okay, I'll remember that.");
        const mem = (await request(app).get("/home/jarvis/memory").set(auth)).body;
        expect(mem.facts).toEqual(["Prefers short answers"]);
        expect(mem.suggested).toEqual([]);
        // "Hinglish mein baat karo": the reply language changes by voice.
        const lang = (await talk(auth, "Hinglish mein baat karo")).trim().split("\n").map((l) => JSON.parse(l)).pop();
        expect(lang.reply).toContain("the language you speak");
        expect((await request(app).get("/home/jarvis").set(auth)).body.replyLang).toBe("match");
    });

    test("memory: a suggestion is kept or dropped by the owner; the reply language is saved", async () => {
        const auth = await signUp("keep@example.com");
        require("../utils/groqSwitch").set(false);
        ollama.hold = false;
        await talk(auth, "I am learning Azure");
        const mem = await wait(async () => (await request(app).get("/home/jarvis/memory").set(auth)).body.suggested.length === 1);
        expect(mem).toBe(true);
        expect((await request(app).get("/home/jarvis/memory").set(auth)).body.suggested).toEqual(["Is learning Azure"]);
        expect((await request(app).post("/home/jarvis/memory/suggested").set(auth).send({ text: "Is learning Azure", keep: true })).status).toBe(200);
        const after = (await request(app).get("/home/jarvis/memory").set(auth)).body;
        expect(after.facts).toEqual(["Is learning Azure"]);
        expect(after.suggested).toEqual([]);
        expect((await request(app).post("/home/jarvis/memory/suggested").set(auth).send({ text: "Is learning Azure", keep: true })).status).toBe(404);
        expect((await request(app).post("/home/jarvis/memory/suggested").set(auth).send({ text: "x" })).status).toBe(400);

        expect((await request(app).put("/home/jarvis/style").set(auth).send({ replyLang: "fr" })).status).toBe(400);
        expect((await request(app).put("/home/jarvis/style").set(auth).send({ replyLang: "match" })).body.replyLang).toBe("match");
        expect((await request(app).get("/home/jarvis").set(auth)).body.replyLang).toBe("match");
        await talk(auth, "mujhe owls ke baare mein batao");
        expect(ollama.seen[ollama.seen.length - 1].messages.some((m) => /Hinglish written in English letters/.test(m.content))).toBe(true);
    });

    test("the Jarvis switch is on Smart Home now: settings show it, and the off answer says where to turn it back on", async () => {
        const auth = await signUp("switch@example.com");
        expect((await request(app).get("/home/settings").set(auth)).body.jarvis).toEqual({ enabled: true });
        expect((await request(app).put("/home/jarvis/enabled").set(auth).send({ enabled: false })).status).toBe(200);
        expect((await request(app).get("/home/settings").set(auth)).body.jarvis).toEqual({ enabled: false });
        const off = await talk(auth, "what time is it");
        expect(off).toContain("Jarvis is switched off");
        expect(off).toContain("Smart Home");
        expect(off).not.toContain("Jarvis page");
        expect((await request(app).put("/home/jarvis/enabled").set(auth).send({ enabled: true })).status).toBe(200);
        expect((await request(app).get("/home/settings").set(auth)).body.jarvis).toEqual({ enabled: true });
    });
});

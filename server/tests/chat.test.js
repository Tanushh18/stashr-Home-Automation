const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret"; process.env.CRYPTO_SECRET_KEY = "test-crypto-secret"; process.env.RATE_LIMIT_MAX = "1000"; process.env.ALLOW_SIGNUP = "true"; process.env.HOME_ROUTING = "off";
delete process.env.AI_GATEWAY_URL;
process.env.REGISTRY_ADMINS = "boss@example.com"; delete process.env.CHAT_GUEST_KEY; delete process.env.CHAT_GUEST;
const app = require("../app");
const User = require("../models/schema");
const ChatSettings = require("../models/chatSettings");
const ChatAnswerStat = require("../models/chatAnswerStat");
const chat = require("../router/chat");
const AiLearningExample = require("../models/aiLearningExample");
const { unseal } = require("../models/EncDecManager");

const KEY = "sk-stashr_" + "a".repeat(39) + "WXYZ";       // the gateway's format: sk-stashr_ + 43 characters
const GATEWAY = "https://ai.130-210-11-74.sslip.io/v1";

describe("Stashr Chat (own Stashr AI key)", () => {
    let mongo, calls, described;
    const realFetch = chat.fetch, realDescribe = chat.describePhoto;
    beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
    const realTeacher = chat.teacher;
    let groqAsked, searched, webHits, groqUp;
    const HITS = [{ source: "news", title: "Panchayat Season 5 streaming now", url: "https://example.com/p5", host: "GQ India", snippet: "Season 5 arrived on 2 December", date: "2026-12-02" }];
    afterAll(async () => { chat.fetch = realFetch; chat.describePhoto = realDescribe; chat.teacher = realTeacher; await mongoose.disconnect(); await mongo.stop(); });
    beforeEach(async () => {
        for (const M of [User, ChatSettings, ChatAnswerStat]) await M.deleteMany({});
        calls = []; described = []; groqAsked = []; searched = []; webHits = []; groqUp = false;   // Groq on only where a test says so
        await AiLearningExample.deleteMany({});
        // Groq is "set up" and answers in the user's own style; everything else is the real teacher
        // the web answers with webHits (none unless a test sets them)
        chat.teacher = { ...realTeacher, groqReady: () => groqUp,
            // Groq streams its answer in two pieces
            streamGroq: async (messages, opts = {}) => {
                groqAsked.push({ messages, hits: opts.hits || [], task: opts.task, custom: opts.custom });
                const text = "Panchayat Season 5 is out; Season 6 is not announced yet.";
                opts.onText(text.slice(0, 20)); opts.onText(text.slice(20));
                return { text, model: "openai/gpt-oss-120b" };
            },
            liveSearch: async (messages) => { searched.push(messages); return webHits; } };
        chat.describePhoto = async (url, question) => { described.push(question); return "a teal card with the word TEST"; };
        // a fake gateway: models and a two-chunk streamed answer
        chat.fetch = async (url, opts = {}) => {
            calls.push({ url, opts });
            const auth = (opts.headers || {}).Authorization;
            if (auth !== "Bearer " + KEY) return new Response(JSON.stringify({ error: { message: "Invalid or missing API key." } }), { status: 401 });
            if (url.endsWith("/models")) return Response.json({ data: [{ id: "qwen3.5:9b" }, { id: "llama3.2:3b" }] });
            if (url.endsWith("/chat/completions")) {
                const asked = JSON.parse(opts.body).messages.at(-1).content;
                if (String(asked).includes("boom")) return new Response(JSON.stringify({ error: { message: "Ollama is down" } }), { status: 503 });
                if (/season|mural/.test(String(asked))) return new Response('data: {"model":"qwen3.5:9b","choices":[{"delta":{"content":"I don\'t have real-time information on TV shows."}}]}\n\ndata: [DONE]\n\n', { status: 200 });
                const sse = 'data: {"model":"llama3.2:1b","choices":[{"delta":{"content":"Na"}}]}\n\ndata: {"model":"llama3.2:1b","choices":[{"delta":{"content":"maste"}}]}\n\ndata: [DONE]\n\n';
                return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
            }
            return new Response("nope", { status: 404 });
        };
    });

    const signUp = async (email = "ana@example.com") => {
        await request(app).post("/register").send({ name: "Ana", email, password: "master-pass", cpassword: "master-pass" });
        const r = await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" });
        return { Authorization: `Bearer ${r.body.token}` };
    };
    const saveKey = (auth, extra = {}) => request(app).put("/api/chat/settings").set(auth).send({ apiKey: KEY, ...extra });

    test("settings need sign-in; the chat itself is open", async () => {
        expect((await request(app).put("/api/chat/settings").send({ apiKey: KEY })).status).toBe(401);
        expect((await request(app).delete("/api/chat/settings/key")).status).toBe(401);
        expect((await request(app).post("/api/chat/settings/test")).status).toBe(401);
        const s = await request(app).get("/api/chat/settings");
        expect(s.status).toBe(200);
        expect(s.body).toMatchObject({ guest: true, hasKey: false });                   // no admin key yet
        const r = await request(app).post("/api/chat/completions").send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.status).toBe(503);
        expect(r.body.error).toContain("not set up");
    });

    test("a visitor chats on the admin's key, without the admin's instructions, and teaches the admin's model", async () => {
        const boss = await signUp("boss@example.com");
        await saveKey(boss, { systemPrompt: "Call me Boss." });
        chat._guestHits.clear();
        const s = await request(app).get("/api/chat/settings");
        expect(s.body).toMatchObject({ guest: true, hasKey: true, systemPrompt: "" });
        expect(s.text).not.toContain("WXYZ");
        const r = await request(app).post("/api/chat/completions").send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.status).toBe(200);
        expect(r.text).toContain("maste");
        const sent = calls.find((c) => c.url.endsWith("/chat/completions"));
        expect(sent.opts.headers.Authorization).toBe("Bearer " + KEY);
        expect(JSON.parse(sent.opts.body).messages[0].content).not.toContain("Call me Boss");
        // a stale token is not an error: it chats as a visitor too
        expect((await request(app).post("/api/chat/completions").set({ Authorization: "Bearer stale.token.here" }).send({ messages: [{ role: "user", content: "hi" }] })).status).toBe(200);
        // Groq's answer to a visitor is a lesson for the admin's account
        groqUp = true;
        await request(app).post("/api/chat/completions").send({ messages: [{ role: "user", content: "kya panchayat ka agla season aaega" }] });
        const taught = await AiLearningExample.find({}).lean();
        expect(taught.length).toBe(1);
        expect(taught[0].submittedByEmail).toBe("boss@example.com");
        expect((await request(app).get("/api/chat/models")).body.models).toContain("qwen3.5:9b");
    });

    test("visitors: CHAT_GUEST_KEY, CHAT_GUEST=off, and the hourly limit", async () => {
        chat._guestHits.clear();
        process.env.CHAT_GUEST_KEY = KEY;
        try {
            expect((await request(app).post("/api/chat/completions").send({ messages: [{ role: "user", content: "hi" }] })).status).toBe(200);
            process.env.CHAT_GUEST_PER_HOUR = "2";
            expect((await request(app).post("/api/chat/completions").send({ messages: [{ role: "user", content: "hi" }] })).status).toBe(200);
            const r = await request(app).post("/api/chat/completions").send({ messages: [{ role: "user", content: "hi" }] });
            expect(r.status).toBe(429);
            expect(r.body.error).toContain("2 messages an hour");
            // a signed-in account is not held to the visitors' limit
            const auth = await signUp();
            await saveKey(auth);
            expect((await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] })).status).toBe(200);
            process.env.CHAT_GUEST = "off";
            expect((await request(app).get("/api/chat/settings")).status).toBe(401);
        } finally { delete process.env.CHAT_GUEST_KEY; delete process.env.CHAT_GUEST_PER_HOUR; delete process.env.CHAT_GUEST; chat._guestHits.clear(); }
    });

    test("only a Stashr AI key is taken; it is saved sealed and only its last four characters come back", async () => {
        const auth = await signUp();
        expect((await request(app).get("/api/chat/settings").set(auth)).body).toMatchObject({ provider: "stashr", hasKey: false, defaultModel: "auto" });
        for (const apiKey of ["sk-proj-abcdefghijklmnopqrstuvwxyz123456", "sk-stashr_short", "gsk_abcdefghijklmnopqrstuvwxyz"]) {
            const r = await request(app).put("/api/chat/settings").set(auth).send({ apiKey });
            expect(r.status).toBe(400);
            expect(r.body.error).toContain("sk-stashr_");
        }
        const r = await saveKey(auth, { defaultModel: "qwen3.5:9b" });
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ provider: "stashr", hasKey: true, keyHint: "WXYZ", defaultModel: "qwen3.5:9b" });
        expect(JSON.stringify(r.body)).not.toContain(KEY);
        const row = await ChatSettings.findOne({}).lean();
        expect(row.keySealed.startsWith("gcm:")).toBe(true);
        expect(unseal(row.keySealed)).toBe(KEY);
        // other settings keep the key; an empty apiKey does not erase it; old provider fields are ignored
        const again = await request(app).put("/api/chat/settings").set(auth).send({ apiKey: "", systemPrompt: "Be short.", provider: "openai", baseUrl: "https://evil.example/v1" });
        expect(again.body).toMatchObject({ provider: "stashr", hasKey: true, systemPrompt: "Be short." });
        expect((await request(app).delete("/api/chat/settings/key").set(auth)).body.hasKey).toBe(false);
    });

    test("a key saved earlier for another provider is refused before any call", async () => {
        const auth = await signUp();
        const owner = (await User.findOne({}))._id;
        await ChatSettings.create({ owner, provider: "openai", keySealed: require("../models/EncDecManager").seal("sk-proj-old-openai-key-123456"), keyHint: "3456" });
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.status).toBe(400);
        expect(r.body.error).toContain("not a Stashr AI key");
        expect(calls.length).toBe(0);
    });

    test("one account never uses another account's key", async () => {
        await saveKey(await signUp());
        const bob = await signUp("bob@example.com");
        const r = await request(app).post("/api/chat/completions").set(bob).send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.status).toBe(400);
        expect(r.body.error).toContain("Stashr AI key");
        expect(calls.length).toBe(0);
    });

    test("an answer streams through from the Stashr AI gateway with the saved key, model auto by default", async () => {
        const auth = await signUp();
        await saveKey(auth);
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.status).toBe(200);
        expect(r.headers["content-type"]).toContain("text/event-stream");
        expect(r.text).toContain('"Na"');
        expect(r.text).toContain("[DONE]");
        expect(calls[0].url).toBe(GATEWAY + "/chat/completions");
        const sent = JSON.parse(calls[0].opts.body);
        expect(sent).toMatchObject({ model: "auto", stream: true });
        expect(sent.messages[0].role).toBe("system");
        expect(sent.messages[1]).toEqual({ role: "user", content: "hi" });
    });

    test("the gateway address follows AI_GATEWAY_URL", async () => {
        process.env.AI_GATEWAY_URL = "https://ai.example.test/";
        try { expect(await chat.gatewayUrl()).toBe("https://ai.example.test/v1"); }
        finally { delete process.env.AI_GATEWAY_URL;
process.env.REGISTRY_ADMINS = "boss@example.com"; delete process.env.CHAT_GUEST_KEY; delete process.env.CHAT_GUEST; }
        expect(await chat.gatewayUrl()).toBe(GATEWAY);
    });

    test("a photo is described first and the gateway gets text only", async () => {
        const auth = await signUp();
        await saveKey(auth);
        groqUp = false;
        const img = "data:image/jpeg;base64," + Buffer.from("fakejpeg").toString("base64");
        const old = { role: "user", content: [{ type: "text", text: "earlier one" }, { type: "image_url", image_url: { url: img } }] };
        const ok = await request(app).post("/api/chat/completions").set(auth).send({ messages: [old, { role: "assistant", content: "ok" }, { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: img } }] }] });
        expect(ok.status).toBe(200);
        const sent = JSON.parse(calls[0].opts.body);
        expect(described).toEqual(["what is this?"]);                     // only the newest photo is read
        expect(sent.messages.every((m) => typeof m.content === "string")).toBe(true);
        expect(sent.messages[1].content).toBe("[Photo 1 attached earlier]\n\nearlier one");
        expect(sent.messages[3].content).toBe("[Photo 1: a teal card with the word TEST]\n\nwhat is this?");
        expect(JSON.stringify(sent)).not.toContain("base64");
    });

    test("a photo that cannot be read still gets an answer, and says so", async () => {
        const auth = await signUp();
        await saveKey(auth);
        groqUp = false;
        chat.describePhoto = async () => null;
        const img = "data:image/png;base64," + Buffer.from("fakepng").toString("base64");
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: img } }] }] });
        expect(JSON.parse(calls[0].opts.body).messages[1].content).toBe("[Photo 1: attached, but it could not be read]");
    });

    test("non-photos, bad roles and odd model names are refused before the gateway", async () => {
        const auth = await signUp();
        await saveKey(auth);
        expect((await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:application/pdf;base64,AAAA" } }] }] })).status).toBe(400);
        expect((await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "tool", content: "x" }] })).status).toBe(400);
        expect((await request(app).post("/api/chat/completions").set(auth).send({ model: "bad model!", messages: [{ role: "user", content: "x" }] })).status).toBe(400);
        expect(calls.length).toBe(0);
    });

    test("a refused key is reported without echoing it", async () => {
        const auth = await signUp();
        const other = "sk-stashr_" + "b".repeat(43);
        await request(app).put("/api/chat/settings").set(auth).send({ apiKey: other });
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        // the stream is open at once ("Thinking…"), so the error comes as an event the chat shows
        expect(r.status).toBe(200);
        const err = r.text.split("\n\n").map((e) => e.replace(/^data: /, "")).filter((e) => e.startsWith("{")).map((e) => JSON.parse(e)).find((j) => j.error);
        expect(err.error.message).toContain("refused the key");
        expect(r.text).not.toContain(other);
        expect(groqAsked.length).toBe(0);                                      // the user's key problem is not Groq's to answer
    });

    test("auto: the task is named from the question alone, so \"hi\" is not sent to the biggest model", async () => {
        const auth = await signUp();
        await saveKey(auth);
        groqUp = false;
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        expect(JSON.parse(calls.at(-1).opts.body).task).toBe("quick");
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi kya haal hai bhai" }] });
        expect(JSON.parse(calls.at(-1).opts.body).task).toBe("hindi");
        await request(app).post("/api/chat/completions").set(auth).send({ model: "llama3.2:3b", messages: [{ role: "user", content: "hi" }] });
        expect(JSON.parse(calls.at(-1).opts.body).task).toBe(undefined);    // a model picked by hand is used as it is
    });

    test("a local model that says nothing for too long: Groq answers instead", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        process.env.CHAT_LOCAL_WAIT_MS = "1000";
        const realFetchNow = chat.fetch;
        // a gateway that holds the answer back (a cold model) until it is aborted
        chat.fetch = async (url, opts = {}) => {
            if (!url.endsWith("/chat/completions")) return realFetchNow(url, opts);
            calls.push({ url, opts });
            return new Promise((resolve, reject) => opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
        };
        try {
            const t0 = Date.now();
            const r = await request(app).post("/api/chat/completions").set(auth).send({ model: "qwen3.5:9b", messages: [{ role: "user", content: "what is a CPU" }] });
            expect(Date.now() - t0 < 5000).toBe(true);
            expect(r.text).toContain('"status":"Thinking…"');
            expect(r.text).toContain("Checking a backup answer…");
            expect(r.text).not.toContain("Groq");
            expect(r.text).toContain("Season 6");                              // the fake Groq's answer
            expect(r.text.trim().endsWith("data: [DONE]")).toBe(true);
            // without Groq it just waits for the local model (here: the user stops it)
        } finally { delete process.env.CHAT_LOCAL_WAIT_MS; chat.fetch = realFetchNow; }
    });

    test("models list (with auto) and the key test use the gateway", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        expect((await request(app).get("/api/chat/models").set(auth)).body.models).toEqual(["auto", "groq", "qwen3.5:9b", "llama3.2:3b"]);
        expect((await request(app).post("/api/chat/settings/test").set(auth)).body).toEqual({ ok: true, models: 2 });
        expect(calls[0].url).toBe(GATEWAY + "/models");
    });

    test("the old speech routes are gone (voice runs in the browser)", async () => {
        const auth = await signUp();
        expect((await request(app).post("/api/chat/transcribe").set(auth).send({})).status).not.toBe(200);
        expect((await request(app).post("/api/chat/speech").set(auth).send({})).status).not.toBe(200);
    });

    test("photos larger than the 1 MB API default are accepted on the chat route", async () => {
        const auth = await signUp();
        await saveKey(auth);
        const big = "data:image/jpeg;base64," + "A".repeat(3 * 1024 * 1024);
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: big } }] }] });
        expect(r.status).toBe(200);
    });

    test("when the local model does not know, Groq answers, the browser is told to replace it, and the local model is taught", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        // a model picked by hand: the local model answers first
        const r = await request(app).post("/api/chat/completions").set(auth).send({ model: "qwen3.5:9b", messages: [{ role: "user", content: "who painted the mural in the old fort" }] });
        expect(r.status).toBe(200);
        const events = r.text.split("\n\n").filter(Boolean).map((e) => e.replace(/^data: /, "")).filter((e) => !e.includes('"status"') || e.includes("replace"));
        expect(events[0]).toContain("real-time");                              // the local answer streamed first
        expect(JSON.parse(events[1]).stashr.replace).toBe(true);              // then: clear it
        expect(JSON.parse(events[2]).choices[0].delta.content).toContain("Season 6 is not announced");
        expect(events.at(-1)).toBe("[DONE]");
        expect(events.filter((e) => e === "[DONE]").length).toBe(1);          // the gateway's own [DONE] was held back
        const taught = await AiLearningExample.find({}).lean();
        expect(taught.length).toBe(1);
        expect(taught[0]).toMatchObject({ scope: "general", source: "groq-teacher", provider: "groq", status: "pending", prompt: "who painted the mural in the old fort" });
        // The previously taught Groq answer is now passed to the local model as a lesson, not replayed without inference.
        calls = []; groqAsked = [];
        const again = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "who painted the mural in the old fort" }] });
        expect(again.text).toContain("Season 6 is not announced yet");       // local declined again; Groq remains the backup
        expect(calls.some((c) => c.url.endsWith("/chat/completions"))).toBe(true);
        expect(groqAsked.length).toBe(1);
        expect(again.text).not.toContain("Stashr memory");
        expect(again.text).not.toContain('"label":"Groq"');
        // a picked local model gets the lesson in its instructions instead ("learned")
        await request(app).post("/api/chat/completions").set(auth).send({ model: "qwen3.5:9b", messages: [{ role: "user", content: "who painted the mural in the old fort" }] });
        expect(JSON.parse(calls[0].opts.body).messages[0].content).toContain("Season 6 is not announced yet");
        // a follow-up is never from memory (it depends on the chat before it)
        calls = []; groqAsked = [];
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: "who painted the mural in the old fort" }] });
        expect(groqAsked.length).toBe(1);
        expect(await AiLearningExample.countDocuments({})).toBe(1);             // taught once only
    });

    test("a normal answer is left alone: no Groq, nothing taught", async () => {
        const auth = await signUp();
        await saveKey(auth);
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.text).not.toContain("replace");
        expect(groqAsked.length).toBe(0);
        expect(await AiLearningExample.countDocuments({})).toBe(0);
        const counts = await ChatAnswerStat.findOne({ key: "global" }).lean();
        expect(counts.modelAnswers).toBe(1);
        expect(counts.groqAnswers).toBe(0);
    });

    test("the gateway down: Groq answers instead", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "boom what is a CPU" }] });
        expect(r.status).toBe(200);
        expect(r.text).toContain("Season 6");
        expect(groqAsked.length).toBe(1);
        const counts = await ChatAnswerStat.findOne({ key: "global" }).lean();
        expect(counts.modelAnswers).toBe(0);
        expect(counts.groqAnswers).toBe(1);
    });

    test("a message with a secret or personal data never goes to Groq and is never kept", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "season help, my password: hunter2hunter2 and mail me at ana@example.com" }] });
        expect(r.status).toBe(200);
        expect(r.text).not.toContain("replace");
        expect(groqAsked.length).toBe(0);
        expect(await AiLearningExample.countDocuments({})).toBe(0);
    });

    test("Hinglish gets Hinglish: the instructions say so", async () => {
        const auth = await signUp();
        await saveKey(auth);
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "kya haal hai bhai" }] });
        expect(JSON.parse(calls[0].opts.body).messages[0].content).toContain("reply in Hinglish written ONLY in English (Latin) letters");
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        expect(JSON.parse(calls.at(-1).opts.body).messages[0].content).toContain("The user wrote in English: reply in English.");
    });

    const events = (r) => r.text.split("\n\n").filter(Boolean).map((e) => e.replace(/^data: /, ""));

    test("a question about today is searched on the web first, and Groq answers from the results with sources", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        webHits = HITS;
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "panchayat ka naya season aa gaya kya" }] });
        expect(r.status).toBe(200);
        const ev = events(r);
        expect(JSON.parse(ev[0]).stashr.status).toBe("Searching the web…");
        expect(searched.length).toBe(1);
        expect(groqAsked[0].hits).toEqual(HITS);                                 // Groq read today's results
        const parsed = ev.map((e) => { try { return JSON.parse(e); } catch (x) { return {}; } });
        const said = parsed.filter((j) => j.choices).map((j) => j.choices[0].delta.content).join("");
        expect(said).toContain("Season 6 is not announced");                    // streamed in pieces
        expect(said).toContain("**Sources:** [GQ India](https://example.com/p5)");
        expect(calls.filter((c) => c.url.endsWith("/chat/completions")).length).toBe(1);   // local model tried first and declined; Groq was backup
        expect(ev.at(-1)).toBe("[DONE]");
        expect(await AiLearningExample.countDocuments({})).toBe(1);
    });

    test("without Groq, the local model gets today's results in its instructions", async () => {
        const auth = await signUp();
        await saveKey(auth);
        webHits = HITS; groqUp = false;
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "what is the latest news on panchayat" }] });
        expect(r.status).toBe(200);
        const sys = JSON.parse(calls.find((c) => c.url.endsWith("/chat/completions")).opts.body).messages[0].content;
        expect(sys).toContain("Web search results (fetched");
        expect(sys).toContain("Panchayat Season 5 streaming now (GQ India, 2026-12-02)");
        expect(r.text).toContain(" · web");
        expect(groqAsked.length).toBe(0);
    });

    test("ordinary questions are not searched; secrets are never searched", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        webHits = HITS;
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "write a haiku about rain" }] });
        expect(searched.length).toBe(0);
        expect(groqAsked.length).toBe(0);                                      // the local model answered the haiku
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "latest news? my password: hunter2hunter2" }] });
        expect(searched.length).toBe(0);
        expect(groqAsked.length).toBe(1);                                      // the secret did not go to Groq
    });

    test("when the local model did not know an ordinary question, the web is searched for Groq too", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        webHits = HITS;
        // "mural" makes the fake local model say it does not know; the question is not about today
        expect(realTeacher.needsFresh("who painted the mural in the old fort")).toBe(false);
        await request(app).post("/api/chat/completions").set(auth).send({ model: "qwen3.5:9b", messages: [{ role: "user", content: "who painted the mural in the old fort" }] });
        expect(searched.length).toBe(1);
        expect(groqAsked[0].hits).toEqual(HITS);
    });

    test("the local model is told today's date", async () => {
        const auth = await signUp();
        await saveKey(auth);
        await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        expect(JSON.parse(calls[0].opts.body).messages[0].content).toMatch(/Today is \d{1,2} \w+ 20\d\d\./);
    });

    test("auto starts with Stashr models; Groq is the backup", async () => {
        groqUp = true;
        const auth = await signUp();
        await saveKey(auth);
        const ask = async (content, extra = {}) => { calls = []; groqAsked = []; const r = await request(app).post("/api/chat/completions").set(auth).send({ ...extra, messages: [{ role: "user", content }] }); return { r, local: calls.some((c) => c.url.endsWith("/chat/completions")), groq: groqAsked.length > 0 }; };
        for (const q of ["hi", "thanks bhai", "explain how a mutual fund works", "refactor this javascript function to use async await"]) {
            const a = await ask(q);
            expect([q, a.local, a.groq]).toEqual([q, true, false]);
            expect(a.r.text).not.toContain('"label":"Groq"');
            expect(a.r.text).not.toContain("llama3.2:1b");
        }
        for (const q of ["extract the dates as json: met on 3 May", "my password: hunter2hunter2, keep it safe"]) {
            const a = await ask(q);
            expect([q, a.local, a.groq]).toEqual([q, true, false]);
        }
        const own = await ask("write a poem about the sea", { model: "llama3.2:3b" });
        expect([own.local, own.groq]).toEqual([true, false]);                     // a local model picked by hand
        expect(own.r.text).not.toContain("llama3.2:1b");                          // chat does not expose model names
        process.env.CHAT_LOCAL_SMALLTALK = "on";
        try { expect((await ask("hi")).local).toBe(true); } finally { delete process.env.CHAT_LOCAL_SMALLTALK; }
        groqUp = false;
        expect((await ask("write a poem about the moon")).local).toBe(true);     // no Groq: all local
    });
});

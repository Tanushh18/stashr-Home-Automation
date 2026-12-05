const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret"; process.env.CRYPTO_SECRET_KEY = "test-crypto-secret"; process.env.RATE_LIMIT_MAX = "1000"; process.env.ALLOW_SIGNUP = "true"; process.env.HOME_ROUTING = "off";
const app = require("../app");
const User = require("../models/schema");
const ChatSettings = require("../models/chatSettings");
const chat = require("../router/chat");
const { unseal } = require("../models/EncDecManager");

const KEY = "sk-test-1234567890abcdWXYZ";

describe("Stashr Chat (own API key)", () => {
    let mongo, calls;
    const realFetch = chat.fetch;
    beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
    afterAll(async () => { chat.fetch = realFetch; await mongoose.disconnect(); await mongo.stop(); });
    beforeEach(async () => {
        for (const M of [User, ChatSettings]) await M.deleteMany({});
        calls = [];
        // a fake provider: models, a two-chunk streamed answer, Whisper and TTS
        chat.fetch = async (url, opts = {}) => {
            calls.push({ url, opts });
            const auth = (opts.headers || {}).Authorization;
            if (auth !== "Bearer " + KEY) return new Response(JSON.stringify({ error: { message: "Incorrect API key provided: " + String(auth).slice(7) } }), { status: 401 });
            if (url.endsWith("/models")) return Response.json({ data: [{ id: "gpt-4o-mini" }, { id: "whisper-1" }, { id: "gpt-4o" }] });
            if (url.endsWith("/chat/completions")) {
                const sse = 'data: {"choices":[{"delta":{"content":"Na"}}]}\n\ndata: {"choices":[{"delta":{"content":"maste"}}]}\n\ndata: [DONE]\n\n';
                return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
            }
            if (url.endsWith("/audio/transcriptions")) return Response.json({ text: " hello there " });
            if (url.endsWith("/audio/speech")) return new Response(Buffer.from("ID3fakeaudio"), { status: 200 });
            return new Response("nope", { status: 404 });
        };
    });

    const signUp = async (email = "ana@example.com") => {
        await request(app).post("/register").send({ name: "Ana", email, password: "master-pass", cpassword: "master-pass" });
        const r = await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" });
        return { Authorization: `Bearer ${r.body.token}` };
    };
    const saveKey = (auth, extra = {}) => request(app).put("/api/chat/settings").set(auth).send({ provider: "openai", apiKey: KEY, ...extra });

    test("needs sign-in", async () => {
        expect((await request(app).get("/api/chat/settings")).status).toBe(401);
        expect((await request(app).post("/api/chat/completions").send({ messages: [{ role: "user", content: "hi" }] })).status).toBe(401);
    });

    test("the key is saved sealed and only its last four characters ever come back", async () => {
        const auth = await signUp();
        const empty = await request(app).get("/api/chat/settings").set(auth);
        expect(empty.body.hasKey).toBe(false);
        expect(empty.body.providers.map((p) => p.id)).toContain("groq");
        const r = await saveKey(auth, { defaultModel: "gpt-4o", voice: "provider" });
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ provider: "openai", hasKey: true, keyHint: "WXYZ", defaultModel: "gpt-4o", voice: "provider" });
        expect(JSON.stringify(r.body)).not.toContain(KEY);
        const row = await ChatSettings.findOne({}).lean();
        expect(row.keySealed.startsWith("gcm:")).toBe(true);
        expect(row.keySealed).not.toContain(KEY);
        expect(unseal(row.keySealed)).toBe(KEY);
        // saving other settings keeps the key; an empty apiKey does not erase it
        const again = await request(app).put("/api/chat/settings").set(auth).send({ apiKey: "", systemPrompt: "Be short." });
        expect(again.body).toMatchObject({ hasKey: true, systemPrompt: "Be short." });
        const gone = await request(app).delete("/api/chat/settings/key").set(auth);
        expect(gone.body.hasKey).toBe(false);
    });

    test("bad input is refused: unknown provider, odd key, private or plain-http addresses", async () => {
        const auth = await signUp();
        expect((await request(app).put("/api/chat/settings").set(auth).send({ provider: "nope" })).status).toBe(400);
        expect((await request(app).put("/api/chat/settings").set(auth).send({ apiKey: "has space in it" })).status).toBe(400);
        for (const baseUrl of ["http://api.example.com/v1", "https://127.0.0.1/v1", "https://localhost/v1", "https://10.0.0.5/v1", "https://[::1]/v1", "https://169.254.169.254/latest"]) {
            const r = await request(app).put("/api/chat/settings").set(auth).send({ provider: "custom", baseUrl, apiKey: KEY });
            expect(r.status).toBe(400);
        }
        expect((await request(app).put("/api/chat/settings").set(auth).send({ provider: "custom", apiKey: KEY })).status).toBe(400);   // no address
    });

    test("one account never uses another account's key", async () => {
        const ana = await signUp();
        await saveKey(ana);
        const bob = await signUp("bob@example.com");
        const r = await request(app).post("/api/chat/completions").set(bob).send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.status).toBe(400);
        expect(r.body.error).toContain("API key");
        expect(calls.length).toBe(0);
    });

    test("an answer streams through from the provider with the saved key and a system prompt", async () => {
        const auth = await signUp();
        await saveKey(auth);
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.status).toBe(200);
        expect(r.headers["content-type"]).toContain("text/event-stream");
        expect(r.text).toContain('"Na"');
        expect(r.text).toContain("[DONE]");
        const sent = JSON.parse(calls[0].opts.body);
        expect(calls[0].url).toBe("https://api.openai.com/v1/chat/completions");
        expect(sent).toMatchObject({ model: "gpt-4o-mini", stream: true });
        expect(sent.messages[0].role).toBe("system");
        expect(sent.messages[1]).toEqual({ role: "user", content: "hi" });
    });

    test("a photo goes to the vision model; non-images and bad roles are refused before the provider", async () => {
        const auth = await signUp();
        await saveKey(auth, { defaultModel: "gpt-4o-mini", visionModel: "gpt-4o" });
        const img = "data:image/png;base64," + Buffer.from("fakepng").toString("base64");
        const ok = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: img } }] }] });
        expect(ok.status).toBe(200);
        const sent = JSON.parse(calls[0].opts.body);
        expect(sent.model).toBe("gpt-4o");
        expect(sent.messages[1].content[1].image_url.url).toBe(img);
        calls = [];
        const pdf = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:application/pdf;base64,AAAA" } }] }] });
        expect(pdf.status).toBe(400);
        const role = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "tool", content: "x" }] });
        expect(role.status).toBe(400);
        const model = await request(app).post("/api/chat/completions").set(auth).send({ model: "bad model name!", messages: [{ role: "user", content: "x" }] });
        expect(model.status).toBe(400);
        expect(calls.length).toBe(0);
    });

    test("a refused key is reported without echoing it", async () => {
        const auth = await signUp();
        await request(app).put("/api/chat/settings").set(auth).send({ provider: "openai", apiKey: "sk-wrong-key-000000" });
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: "hi" }] });
        expect(r.status).toBe(400);
        expect(r.body.error).toContain("refused the API key");
        expect(r.body.error).not.toContain("sk-wrong-key-000000");
    });

    test("models list, key test, speech to text and text to speech use the provider", async () => {
        const auth = await signUp();
        await saveKey(auth);
        const m = await request(app).get("/api/chat/models").set(auth);
        expect(m.body.models).toEqual(["gpt-4o", "gpt-4o-mini"]);   // whisper is not a chat model
        expect((await request(app).post("/api/chat/settings/test").set(auth)).body).toEqual({ ok: true, models: 2 });
        const t = await request(app).post("/api/chat/transcribe").set(auth).send({ audio: Buffer.from("webmdata").toString("base64"), mime: "audio/webm;codecs=opus" });
        expect(t.body).toEqual({ text: "hello there" });
        expect(calls.at(-1).opts.body instanceof FormData).toBe(true);
        expect((await request(app).post("/api/chat/transcribe").set(auth).send({ audio: "AAAA", mime: "video/mp4" })).status).toBe(400);
        const s = await request(app).post("/api/chat/speech").set(auth).send({ text: "Namaste" });
        expect(s.status).toBe(200);
        expect(s.headers["content-type"]).toContain("audio/mpeg");
    });

    test("a provider without speech-to-text says so instead of failing upstream", async () => {
        const auth = await signUp();
        await request(app).put("/api/chat/settings").set(auth).send({ provider: "openrouter", apiKey: KEY });
        const r = await request(app).post("/api/chat/transcribe").set(auth).send({ audio: "AAAA", mime: "audio/webm" });
        expect(r.status).toBe(400);
        expect(calls.length).toBe(0);
    });

    test("photos larger than the 1 MB API default are accepted on the chat route", async () => {
        const auth = await signUp();
        await saveKey(auth);
        const big = "data:image/jpeg;base64," + "A".repeat(3 * 1024 * 1024);
        const r = await request(app).post("/api/chat/completions").set(auth).send({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: big } }] }] });
        expect(r.status).toBe(200);
    });
});

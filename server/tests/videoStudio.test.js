const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { createStudio, loadConfig, wants } = require("../utils/videoStudio");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = "123456:TEST_TOKEN_not_real_000000000000000";
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const skip = haveFfmpeg ? false : "FFmpeg is not installed here";

/** A stand-in for api.telegram.org: records what the bot says, serves the files a "user" sends, keeps uploaded videos. */
async function fakeTelegram(dir) {
    const t = { messages: [], videos: [], files: {}, failVideo: 0, nextId: 1 };
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            const body = Buffer.concat(chunks);
            const reply = (result) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true, result })); };
            const fileMatch = /^\/file\/bot[^/]+\/(.+)$/.exec(req.url);
            if (fileMatch) return res.end(fs.readFileSync(t.files[fileMatch[1]]));
            const method = req.url.split("/").pop();
            if (method === "sendVideo" && /multipart/.test(req.headers["content-type"])) {
                if (t.failVideo > 0) { t.failVideo--; res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error_code: 400, description: "upload refused" })); }
                const text = body.toString("latin1");
                const boundary = "--" + /boundary=(.+)$/.exec(req.headers["content-type"])[1];
                const part = text.split(boundary).find((p) => p.includes('name="video"'));
                const data = Buffer.from(part.slice(part.indexOf("\r\n\r\n") + 4, -2), "latin1");
                const chat = /name="chat_id"\r\n\r\n(\d+)/.exec(text)[1], caption = /name="caption"\r\n\r\n([\s\S]*?)\r\n--/.exec(text);
                const file = path.join(dir, `sent-${t.videos.length}.mp4`);
                fs.writeFileSync(file, data);
                t.videos.push({ chat: Number(chat), file, caption: caption ? Buffer.from(caption[1], "latin1").toString().replace(/\r\n/g, "\n") : "" });
                return reply({ message_id: t.nextId++, video: { file_id: "vid" + t.videos.length } });
            }
            const json = body.length ? JSON.parse(body) : {};
            if (method === "getFile") return reply({ file_path: json.file_id, file_size: fs.statSync(t.files[json.file_id]).size });
            if (method === "sendMessage" || method === "editMessageText") t.messages.push({ method, chat: Number(json.chat_id), text: json.text, markup: json.reply_markup, id: json.message_id });
            if (method === "sendVideo") t.videos.push({ chat: Number(json.chat_id), again: json.video });
            return reply(method === "sendMessage" ? { message_id: t.nextId++ } : true);
        });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.url = `http://127.0.0.1:${server.address().port}`;
    t.close = () => { server.closeAllConnections(); server.close(); };
    return t;
}

/** Real media made with FFmpeg's own test sources. */
function makeMedia(dir) {
    const run = (...a) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
    const image = (name, size) => { run("-f", "lavfi", "-i", `testsrc2=size=${size}:rate=1`, "-frames:v", "1", path.join(dir, name)); return path.join(dir, name); };
    const tone = (name, secs, extra = []) => { run("-f", "lavfi", "-i", `sine=frequency=440:duration=${secs}`, ...extra, path.join(dir, name)); return path.join(dir, name); };
    const corrupt = path.join(dir, "broken.jpg");
    fs.writeFileSync(corrupt, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]));
    const notAudio = path.join(dir, "fake.mp3");
    fs.writeFileSync(notAudio, "this is only text, not a song at all");
    return {
        portrait: image("portrait.jpg", "720x1280"), landscape: image("landscape.png", "1280x720"), square: image("square.jpg", "800x800"),
        huge: image("huge.jpg", "4000x3000"), small: image("small.png", "160x120"), webp: (() => { try { return image("pic.webp", "640x480"); } catch { return image("pic-nowebp.png", "640x480"); } })(),   // Homebrew FFmpeg cannot write WEBP; the server's can
        mp3: tone("a.mp3", 12), wav: tone("a.wav", 12), m4a: tone("a.m4a", 12, ["-c:a", "aac"]), aac: tone("a.aac", 12, ["-c:a", "aac"]), flac: tone("a.flac", 12), ogg: tone("a.ogg", 12, ["-c:a", "libopus"]),
        short: tone("short.mp3", 2), corrupt, notAudio
    };
}

/** The studio wired to a stand-in Telegram, driven the way the webhook drives it: only claimed updates reach it. */
async function makeApp(extraEnv = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tvs-"));
    const tele = await fakeTelegram(dir);
    const config = loadConfig({ TELEGRAM_API_BASE: tele.url, VIDEO_DATA_DIR: path.join(dir, "data"), VIDEO_MIN_FREE_MB: "10", ...extraEnv });
    const overrides = { albumDelay: 60, fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ title: "A Song" }) }) };
    const app = createStudio({ config, tokenOf: async () => TOKEN, overrides });
    let messageId = 100, updateId = 1;
    const from = (id) => ({ id, is_bot: false });
    const deliver = async (userId, update) => {
        const session = app.store.state.users[userId] && app.store.state.users[userId].session;
        if (wants(update, { session })) await app.handle("owner1", TOKEN, update);
    };
    const send = (userId, extra) => deliver(userId, { update_id: updateId++, message: { message_id: messageId++, from: from(userId), chat: { id: userId, type: "private" }, ...extra } });
    const file = (p) => { const id = "f" + Math.random().toString(36).slice(2); tele.files[id] = p; return { file_id: id, file_unique_id: path.basename(p), file_size: fs.statSync(p).size }; };
    const user = (id) => ({
        // the old command names, typed the way the Stashr bot takes them
        text: (text) => send(id, { text: text.replace(/^\/(start|help)$/, "/video").replace(/^\/(new|status|cancel|history|settings)$/, "/video $1") }),
        photo: (p) => send(id, { photo: [file(p)] }),
        imageFile: (p) => send(id, { document: { ...file(p), mime_type: "image/png", file_name: path.basename(p) } }),
        audio: (p) => send(id, { audio: { ...file(p), file_name: path.basename(p) } }),
        press: (data, mid = 1) => deliver(id, { update_id: updateId++, callback_query: { id: "c" + updateId, from: from(id), data: "vid:" + data, message: { message_id: mid, chat: { id, type: "private" } } } }),
        said: () => tele.messages.filter((m) => m.chat === id).map((m) => m.text)
    });
    const until = async (what, ms = 120000) => { const end = Date.now() + ms; while (!what()) { if (Date.now() > end) throw new Error("timed out; last messages: " + tele.messages.slice(-4).map((m) => m.text).join(" | ")); await sleep(50); } };
    const close = async () => { app.queue.stop(); tele.close(); await sleep(100); fs.rmSync(dir, { recursive: true, force: true }); };
    return { app, tele, config, dir, user, until, close, overrides };
}

const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "tvs-media-"));
let m;
before(() => { if (haveFfmpeg) m = makeMedia(mediaDir); });
after(() => fs.rmSync(mediaDir, { recursive: true, force: true }));

const probe = (file) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file]));
function check(file, { width, height, fps, duration }) {
    const info = probe(file);
    const v = info.streams.find((s) => s.codec_type === "video"), a = info.streams.find((s) => s.codec_type === "audio");
    assert.equal(v.codec_name, "h264"); assert.equal(a.codec_name, "aac"); assert.equal(v.pix_fmt, "yuv420p");
    assert.deepEqual([v.width, v.height], [width, height]);
    assert.equal(v.r_frame_rate, `${fps}/1`);
    assert.ok(Math.abs(Number(info.format.duration) - duration) < 0.15, `duration ${info.format.duration} want ${duration}`);
    assert.ok(Math.abs(Number(v.duration) - Number(a.duration)) < 0.15, `audio ${a.duration} and video ${v.duration} differ`);
    execFileSync("ffmpeg", ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"]);   // every frame decodes
}
/** Longest stretch of black, in seconds. */
function black(file) {
    const { spawnSync } = require("child_process");
    const out = spawnSync("ffmpeg", ["-i", file, "-vf", "blackdetect=d=0.05:pix_th=0.05", "-an", "-f", "null", "-"], { encoding: "utf8" }).stderr;
    return [...out.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((x) => [Number(x[1]), Number(x[2])]);
}

describe("the video maker against a stand-in Telegram, with real renders", { skip }, () => {
    let t;
    before(async () => { t = await makeApp({ VIDEO_JOBS_PER_HOUR: "100" }); });
    after(() => t.close());

    test("/video explains itself", async () => {
        await t.user(1).text("/video");
        assert.match(t.user(1).said().at(-1), /Video maker/);
    });

    test("image, audio, three answers, generate -> a real MP4 comes back", async () => {
        const u = t.user(1);
        await u.photo(m.portrait);
        await t.until(() => u.said().some((s) => /Image received/.test(s)));
        await u.audio(m.mp3);
        await u.press("s:set:aspect:9:16"); await u.press("s:set:animation:zoom_in"); await u.press("s:set:duration:15");
        await u.press("s:set:resolution:720"); await u.press("s:set:quality:fast");
        assert.match(u.said().join("\n"), /All set/);
        await u.press("s:generate");
        await t.until(() => t.tele.videos.length === 1);
        check(t.tele.videos[0].file, { width: 720, height: 1280, fps: 30, duration: 15 });
        assert.match(t.tele.videos[0].caption, /ready!\nDuration: 15 s\nResolution: 720×1280.*\nSize: /);
        await t.until(() => Object.values(t.app.store.state.jobs).every((j) => j.status === "COMPLETED"));
        await t.until(() => fs.readdirSync(t.app.dirs.uploads).length === 0 && fs.readdirSync(t.app.dirs.renders).length === 0);
    });

    test("YouTube link first: asks for the audio, remembers it for that link", async () => {
        const u = t.user(1), link = "https://youtu.be/dQw4w9WgXcQ";
        await u.text("/new"); await u.text(link);
        assert.match(u.said().join("\n"), /can't download audio from YouTube/);
        await u.photo(m.square); await u.audio(m.m4a);
        await u.text("/new"); await u.text(link);
        assert.match(u.said().slice(-3).join("\n"), /Using the audio file you sent for this link/);
        await u.text("/new");
    });

    test("bad inputs get a clear message and leave nothing behind", async () => {
        const u = t.user(2);
        const last = () => u.said().at(-1);
        await u.photo(m.corrupt); assert.match(last(), /⚠️.*(damaged|could not be read|readable)/i);
        await u.audio(m.notAudio); assert.match(last(), /not an MP3/);
        await u.text("https://example.com/song"); assert.match(last(), /not an MP3/);   // other links stay with Stashr
        await u.text("/status"); assert.match(last(), /Nothing is rendering/);
        await u.audio(m.mp3); assert.match(last(), /send one or more images/);
        await u.press("s:generate"); assert.match(last(), /send one or more images/);
        assert.equal(Object.values(t.app.store.state.jobs).filter((j) => j.userId === 2).length, 0);
        await u.text("/new");
    });

    test("several images, two users at once, order and seconds per image, no black frames between", async () => {
        const a = t.user(1), b = t.user(2), had = t.tele.videos.length;
        await Promise.all([a.text("/new"), b.text("/new")]);
        await a.photo(m.landscape); await a.imageFile(m.small); await a.photo(m.huge);
        await b.photo(m.webp);
        await a.audio(m.short);                                  // shorter than the video: loops
        await b.audio(m.flac);
        for (const u of [a, b]) { await u.press("s:set:aspect:16:9"); await u.press("s:set:animation:ken_burns"); await u.press("s:set:duration:15"); await u.press("s:set:resolution:720"); await u.press("s:set:quality:fast"); await u.press("s:toggle:fadeIn"); await u.press("s:toggle:fadeOut"); }
        await a.press("s:ask:order"); await a.text("3 2 1");
        await a.press("s:ask:durations"); await a.text("3 5 4");
        await a.press("s:generate"); await b.press("s:generate");
        await t.until(() => t.tele.videos.length === had + 2);
        const mine = t.tele.videos.slice(had);
        check(mine.find((v) => v.chat === 1).file, { width: 1280, height: 720, fps: 30, duration: 12 });
        check(mine.find((v) => v.chat === 2).file, { width: 1280, height: 720, fps: 30, duration: 15 });
        assert.deepEqual(black(mine.find((v) => v.chat === 1).file), []);
    });

    test("every animation, shape, frame rate and audio format renders", async () => {
        const { render } = require("../utils/videoStudio/video");
        const out = path.join(mediaDir, "v.mp4");
        const cases = [
            ["zoom_in", "9:16", 24, m.mp3, [720, 1280]], ["zoom_out", "1:1", 30, m.wav, [720, 720]], ["ken_burns", "4:5", 60, m.m4a, [720, 900]],
            ["pan_h", "16:9", 30, m.aac, [1280, 720]], ["pan_v", "9:16", 30, m.ogg, [720, 1280]], ["none", "1:1", 30, m.flac, [720, 720]]
        ];
        for (const [animation, aspect, fps, audio, [width, height]] of cases) {
            const settings = { animation, aspect, fps, resolution: 720, quality: "fast", duration: "full", start: 2, end: 5, volume: 120, normalize: true, loop: true, fadeIn: false, fadeOut: false, grade: true, vignette: true };
            await render({ images: [m.portrait], audio, audioDuration: 12, settings }, out, t.config);
            check(out, { width, height, fps, duration: 3 });
            assert.deepEqual(black(out), [], animation);
        }
    });

    test("cancel stops a render and cleans up; the same job twice is refused", async () => {
        const u = t.user(1), had = t.tele.videos.length;
        await u.text("/new"); await u.photo(m.huge); await u.audio(m.mp3); await u.press("s:confirm");
        await u.press("s:set:duration:60"); await u.press("s:set:quality:high");
        const kept = fs.readdirSync(t.app.dirs.uploads);
        assert.equal(kept.length, 1);
        await u.press("s:generate");
        await u.text("/status"); assert.ok(u.said().slice(-3).some((x) => /Job \w+: (PROCESSING|RENDERING|QUEUED)/.test(x)), u.said().slice(-3).join(" | "));
        await u.text("/cancel");
        await t.until(() => u.said().some((s) => /cancelled/.test(s)));
        await sleep(200);
        assert.equal(t.tele.videos.length, had);
        assert.deepEqual(fs.readdirSync(t.app.dirs.uploads), []);
        for (let i = 0; i < 2; i++) { await u.text("/new"); await u.photo(m.huge); await u.audio(m.mp3); await u.press("s:confirm"); await u.press("s:generate"); }
        assert.match(u.said().join("\n"), /already being made/);
        await u.text("/cancel");
        await t.until(() => !t.app.queue.active(1).length);
        await u.text("/new");
    });

    test("an upload Telegram refuses is reported as a failure, never as success; history resends a good one", async () => {
        const u = t.user(2), had = u.said().length;
        t.tele.failVideo = 1;
        await u.text("/new"); await u.photo(m.square); await u.audio(m.short); await u.press("s:confirm"); await u.press("s:set:resolution:720"); await u.press("s:set:duration:custom"); await u.text("3"); await u.press("s:generate");
        await t.until(() => u.said().slice(had).some((s) => /failed: .*did not accept/.test(s)));
        assert.ok(!u.said().slice(had).some((s) => /✅ Done/.test(s)));
        await u.text("/history"); assert.match(u.said().at(-1), /Recent videos/);
        const recent = t.app.store.user(2).recent[0];
        await u.press(`h:${recent.id}`);
        assert.equal(t.tele.videos.at(-1).again, recent.fileId);
        assert.ok(!JSON.stringify(t.app.store.state).includes(TOKEN));
    });

    test("low disk space is refused up front", async () => {
        const low = await makeApp({ VIDEO_MIN_FREE_MB: "999999999" });
        await low.user(1).photo(m.square);
        assert.match(low.user(1).said().at(-1), /low on disk/);
        await low.close();
    });
});

test("a render interrupted by a restart is done again afterwards", { skip }, async () => {
    const t = await makeApp();
    const u = t.user(1);
    await u.photo(m.square); await u.audio(m.mp3); await u.press("s:confirm"); await u.press("s:set:resolution:720"); await u.press("s:set:duration:60"); await u.press("s:generate");
    await t.until(() => Object.values(t.app.store.state.jobs)[0].status === "RENDERING");
    t.app.queue.stop(); t.app.store.save();
    const again = createStudio({ config: t.config, tokenOf: async () => TOKEN });
    await again.start();                                     // cleanup must keep the unfinished job's files, then redo it
    await t.until(() => t.tele.videos.length === 1);
    await t.until(() => Object.values(again.store.state.jobs)[0].status === "COMPLETED");
    again.queue.stop(); await t.close();
});

test("FFmpeg failing is retried once, then reported, never called a success", { skip }, async () => {
    const t = await makeApp();
    const u = t.user(1);
    await u.photo(m.square); await u.audio(m.short); await u.press("s:confirm");
    t.config.ffmpeg = "/usr/bin/false";
    await u.press("s:generate");
    await t.until(() => u.said().some((s) => /failed: Rendering failed/.test(s)));
    assert.equal(Object.values(t.app.store.state.jobs)[0].attempts, 2);
    assert.equal(t.tele.videos.length, 0);
    await t.close();
});

test("only pictures, audio, song links, /video and the maker's own buttons are taken from Stashr's bot", () => {
    const msg = (extra) => ({ message: { message_id: 5, chat: { id: 1 }, ...extra } });
    for (const yes of [msg({ photo: [{}] }), msg({ audio: {} }), msg({ document: { mime_type: "image/png" } }), msg({ text: "/video status" }), msg({ text: "https://youtu.be/dQw4w9WgXcQ" }), { callback_query: { data: "vid:s:generate" } }]) assert.equal(wants(yes), true, JSON.stringify(yes));
    for (const no of [msg({ text: "/status" }), msg({ text: "/cancel" }), msg({ text: "45" }), msg({ text: "play https://youtu.be/dQw4w9WgXcQ on tv" }), msg({ document: { mime_type: "application/pdf", file_name: "a.pdf" } }), { callback_query: { data: "li:abc:1" } }]) assert.equal(wants(no), false, JSON.stringify(no));
    const session = { awaiting: "custom", promptId: 9 };
    assert.equal(wants(msg({ text: "45" }), { session }), true);
    assert.equal(wants(msg({ text: "4321" }), { session, pinPending: true }), false);
    assert.equal(wants(msg({ text: "hello" }), { session }), false);
    assert.equal(wants(msg({ text: "Noida", reply_to_message: { message_id: 3 } }), { session }), false);
});

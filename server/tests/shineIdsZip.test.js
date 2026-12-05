const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.HOME_ROUTING = "off";
delete process.env.GOOGLE_DRIVE_API_KEY;

const app = require("../app");
const User = require("../models/schema");
const ShineIdConfig = require("../models/ShineIdConfig");
const { crc32 } = require("../utils/zipStream");

const ADMIN = "tanushchawla16@gmail.com";
const entry = (id, name, folder = false) => `<div class="flip-entry" id="entry-${id}" tabindex="0" role="link"><div class="flip-entry-info"><a href="https://drive.google.com/${folder ? "drive/folders/" + id : "file/d/" + id + "/view"}" target="_blank"><div class="flip-entry-title">${name}</div></a></div><div class="flip-entry-last-modified"><div>Apr 28</div></div></div>`;
const FOLDER_HTML = `<div class="flip-entries">${entry("1AAAAAAAAAAAAAAAAAAAA", "Ravi aadhaar.pdf")}${entry("1BBBBBBBBBBBBBBBBBBBB", "Ravi pan.jpg")}${entry("1CCCCCCCCCCCCCCCCCCCC", "Old", true)}${entry("1DDDDDDDDDDDDDDDDDDDD", "Sheet")}</div>`;
const FILES = { "1AAAAAAAAAAAAAAAAAAAA": "PDF-BYTES-1", "1BBBBBBBBBBBBBBBBBBBB": "JPG-BYTES-22" };

/** The names and contents in a ZIP made of stored entries, checking every CRC. */
function readZip(buf) {
    const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const count = buf.readUInt16LE(end + 10), cd = buf.readUInt32LE(end + 16);
    const out = {};
    for (let i = 0, p = cd; i < count; i++) {
        const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 24), nlen = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
        const name = buf.slice(p + 46, p + 46 + nlen).toString("utf8");
        const data = buf.slice(off + 30 + buf.readUInt16LE(off + 26), off + 30 + buf.readUInt16LE(off + 26) + size);
        if (crc32(data) !== crc) throw new Error("bad crc for " + name);
        out[name] = data.toString("utf8");
        p += 46 + nlen;
    }
    return out;
}

let mongo, realFetch, fetched;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); realFetch = global.fetch; });
afterAll(async () => { global.fetch = realFetch; await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
    for (const M of [User, ShineIdConfig]) await M.deleteMany({});
    await ShineIdConfig.create({ key: "shineone-ids", folderId: "FOLDER123", folderUrl: "https://drive.google.com/drive/folders/FOLDER123" });
    fetched = [];
    global.fetch = async (url) => {
        const u = String(url); fetched.push(u);
        if (u.includes("embeddedfolderview")) return new Response(FOLDER_HTML, { status: 200, headers: { "content-type": "text/html" } });
        const id = new URL(u).searchParams.get("id");
        if (FILES[id]) return new Response(FILES[id], { status: 200, headers: { "content-type": "application/octet-stream" } });
        return new Response("<html>Google Docs</html>", { status: 200, headers: { "content-type": "text/html" } });
    };
});

const signIn = async (email) => {
    await request(app).post("/register").send({ name: "A", email, password: "master-pass", cpassword: "master-pass" });
    return { Authorization: `Bearer ${(await request(app).post("/login").send({ email, password: "master-pass", client: "mobile" })).body.token}` };
};
const download = (auth, ids) => request(app).post("/shine/crm/ids/download").set(auth).send({ ids }).buffer(true).parse((res, cb) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });

describe("IDs: download selected files as one ZIP", () => {
    test("only the admin may download", async () => {
        expect((await download(await signIn("ana@example.com"), ["1AAAAAAAAAAAAAAAAAAAA"])).status).toBe(403);
    });

    test("the chosen files of the folder, folders and Google Docs listed as not downloaded", async () => {
        const res = await download(await signIn(ADMIN), ["1AAAAAAAAAAAAAAAAAAAA", "1BBBBBBBBBBBBBBBBBBBB", "1CCCCCCCCCCCCCCCCCCCC", "1DDDDDDDDDDDDDDDDDDDD"]);
        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toBe("application/zip");
        const files = readZip(res.body);
        expect(files["Ravi aadhaar.pdf"]).toBe("PDF-BYTES-1");
        expect(files["Ravi pan.jpg"]).toBe("JPG-BYTES-22");
        expect(files["_not-downloaded.txt"]).toContain("Old: a folder");
        expect(files["_not-downloaded.txt"]).toContain("Sheet: Drive did not give a file");
    });

    test("a file outside the folder is never fetched", async () => {
        const res = await download(await signIn(ADMIN), ["1ZZZZZZZZZZZZZZZZZZZZ"]);
        expect(res.status).toBe(404);
        expect(fetched.some((u) => u.includes("1ZZZZZZZZZZZZZZZZZZZZ"))).toBe(false);
    });

    test("nothing selected, or too many", async () => {
        const auth = await signIn(ADMIN);
        expect((await download(auth, [])).status).toBe(400);
        expect((await download(auth, Array.from({ length: 101 }, (_, i) => "1" + String(i).padStart(20, "X")))).status).toBe(400);
    });
});

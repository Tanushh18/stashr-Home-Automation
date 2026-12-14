const { describe, test, before: beforeAll, after: afterAll, beforeEach } = require("node:test");
const expect = require("./expect");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");
const request = require("supertest");
const jwt = require("jsonwebtoken");

process.env.SECRET_KEY = "test-secret";
process.env.CRYPTO_SECRET_KEY = "test-crypto-secret";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_SIGNUP = "true";
process.env.HOME_ROUTING = "off";
process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";

const app = require("../app");
const User = require("../models/schema");
const LiJob = require("../models/liJob");
const LiQuestion = require("../models/liQuestion");
const LiGmailLink = require("../models/liGmailLink");
const LiEmailEvent = require("../models/liEmailEvent");
const router = require("../router/linkedinGmail");
const gmail = require("../utils/gmailStatements");

const NOW = Date.parse("2026-12-01T10:00:00+05:30");
const REFRESH = "job-gmail-refresh-token";
const b64url = (text) => Buffer.from(text).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function fakeGoogle() {
    const calls = [];
    const messages = {
        "assessment-1": {
            subject: "Acme Labs - Online assessment invitation",
            from: "Acme Labs Recruiting <jobs@acmelabs.example>",
            body: "Please complete the online assessment for the Software Engineer role within 48 hours."
        },
        "rejection-1": {
            subject: "Acme Labs application update",
            from: "Acme Labs Recruiting <jobs@acmelabs.example>",
            body: "We regret to inform you that we will not be moving forward with your application."
        },
        "rejection-2": {
            subject: "Acme Labs follow-up",
            from: "Acme Labs Recruiting <jobs@acmelabs.example>",
            body: "After careful review, we have decided not to move forward with your application."
        },
        "confirmation-1": {
            subject: "Application received - Acme Labs",
            from: "Acme Labs Recruiting <jobs@acmelabs.example>",
            body: "We received your application and will contact you if there is an update."
        }
    };
    const fetchFn = async (url, options = {}) => {
        const u = String(url);
        calls.push({ url: u, options });
        const json = (data, ok = true, status = 200) => ({ ok, status, json: async () => data });
        if (u.startsWith("https://oauth2.googleapis.com/token")) {
            const body = String(options.body || "");
            if (body.includes("grant_type=authorization_code")) return json({ access_token: "access-token", refresh_token: REFRESH, scope: "openid email " + gmail.SCOPE });
            return json({ access_token: "access-token" });
        }
        if (u.includes("openidconnect.googleapis.com/v1/userinfo")) return json({ email: "tanush@example.com" });
        if (u.includes("/messages?")) {
            const page = new URL(u).searchParams.get("pageToken") || "";
            const nextPageToken = page === "page-2" ? "page-3" : page === "page-3" ? "page-4" : page === "page-4" ? "" : "page-2";
            return json({ messages: Object.keys(messages).map((id) => ({ id })), ...(nextPageToken ? { nextPageToken } : {}) });
        }
        const match = u.match(/\/messages\/([^/?]+)\?format=full/);
        if (match) {
            const item = messages[decodeURIComponent(match[1])];
            if (!item) return json({}, false, 404);
            return json({
                id: decodeURIComponent(match[1]),
                internalDate: String(match[1] === "assessment-1" ? NOW - 365 * 24 * 60 * 60 * 1000 : NOW + 60 * 1000),
                snippet: item.body,
                payload: {
                    mimeType: "multipart/alternative",
                    headers: [
                        { name: "Subject", value: item.subject },
                        { name: "From", value: item.from },
                        { name: "Date", value: new Date(match[1] === "assessment-1" ? NOW - 365 * 24 * 60 * 60 * 1000 : NOW + 60 * 1000).toUTCString() }
                    ],
                    parts: [{ mimeType: "text/plain", body: { data: b64url(item.body) } }]
                }
            });
        }
        return json({}, false, 404);
    };
    fetchFn.calls = calls;
    return fetchFn;
}

let mongo;
beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
});
beforeEach(async () => {
    for (const Model of [User, LiJob, LiQuestion, LiGmailLink, LiEmailEvent]) await Model.deleteMany({});
    router._deps.now = () => NOW;
});

const signUp = async () => {
    await request(app).post("/register").send({ name: "Tanush", email: "tanush@example.com", password: "master-pass", cpassword: "master-pass" });
    const response = await request(app).post("/login").send({ email: "tanush@example.com", password: "master-pass", client: "mobile" });
    return { Authorization: "Bearer " + response.body.token };
};

async function connect(auth, fetchFn = fakeGoogle()) {
    router._deps.fetch = fetchFn;
    const user = await User.findOne({ email: "tanush@example.com" });
    const state = jwt.sign({ uid: String(user._id), kind: "linkedin_gmail", returnTo: "/linkedin" }, process.env.SECRET_KEY, { expiresIn: "10m" });
    const response = await request(app).get("/photo-cloud/google/callback").query({ code: "auth-code", state });
    return { response, fetchFn };
}

async function appliedJob() {
    const user = await User.findOne({ email: "tanush@example.com" });
    return LiJob.create({
        owner: user._id,
        platform: "linkedin",
        key: "software engineer acme labs",
        title: "Software Engineer",
        company: "Acme Labs",
        status: "applied",
        appliedAt: new Date(NOW),
        day: "2026-12-01"
    });
}

describe("Job Apply Gmail monitor", () => {
    test("overview returns counts without loading job or question rows", async () => {
        const auth = await signUp();
        const user = await User.findOne({ email: "tanush@example.com" });
        await LiQuestion.create([
            { owner: user._id, text: "Pending question", norm: "pending question", status: "pending", source: "telegram" },
            { owner: user._id, text: "AI answer", norm: "ai answer", status: "answered", source: "llm" },
            { owner: user._id, text: "Human answer", norm: "human answer", status: "answered", source: "telegram" },
            { owner: user._id, text: "Ignored question", norm: "ignored question", status: "ignored", source: "profile" }
        ]);
        const response = await request(app).get("/linkedin?jobs=0&questions=0").set(auth);
        expect(response.status).toBe(200);
        expect(response.body.jobs).toHaveLength(0);
        expect(response.body.questions).toHaveLength(0);
        expect(response.body.questionStats).toMatchObject({
            pending: 1,
            totalAnswered: 2,
            aiAnswered: 1,
            ignored: 1
        });
    });

    test("requires sign-in and asks Google for Gmail read-only access only", async () => {
        expect((await request(app).get("/linkedin/gmail")).status).toBe(401);
        const auth = await signUp();
        const started = await request(app).post("/linkedin/gmail/start").set(auth);
        expect(started.status).toBe(200);
        expect(started.body.url).toContain("gmail.readonly");
        expect(started.body.url).toContain("access_type=offline");
        expect(started.body.url).not.toContain("gmail.modify");
        expect(started.body.url).not.toContain("send");
    });

    test("connects a dedicated Gmail link and stores only a sealed refresh token", async () => {
        const auth = await signUp();
        const { response } = await connect(auth);
        expect(response.status).toBe(302);
        expect(response.headers.location).toContain("gmail_connected");
        const view = (await request(app).get("/linkedin/gmail").set(auth)).body;
        expect(view).toMatchObject({ configured: true, connected: true, email: "tanush@example.com", enabled: true });
        const stored = JSON.stringify(await LiGmailLink.findOne({}).lean());
        expect(stored).not.toContain(REFRESH);
        expect(stored).not.toContain("application update");
    });

    test("Gmail status remains available when token decryption is unavailable", async () => {
        const auth = await signUp();
        await connect(auth);
        const originalOpen = gmail.open;
        gmail.open = () => { throw new Error("token decryption should not run for status"); };
        try {
            const response = await request(app).get("/linkedin/gmail").set(auth);
            expect(response.status).toBe(200);
            expect(response.body).toMatchObject({ configured: true, connected: true, email: "tanush@example.com" });
        } finally {
            gmail.open = originalOpen;
        }
    });

    test("shows assessment as an important alert and counts rejection without saving its content", async () => {
        const auth = await signUp();
        const { fetchFn } = await connect(auth);
        await appliedJob();

        const scan = await request(app).post("/linkedin/gmail/scan").set(auth);
        expect(scan.status).toBe(200);
        expect(scan.body.result).toMatchObject({ scanned: 4, importantAdded: 1, rejectedAdded: 1 });
        expect(scan.body.gmail.counts).toMatchObject({ assessment: 1, interview: 0, action: 0, offer: 0, important: 1 });
        expect(scan.body.gmail.rejectedCount).toBe(1);
        expect(scan.body.gmail.events).toHaveLength(1);
        expect(scan.body.gmail.events[0]).toMatchObject({
            eventType: "assessment",
            company: "Acme Labs",
            jobTitle: "Software Engineer",
            subject: "Acme Labs - Online assessment invitation"
        });
        expect(JSON.stringify(scan.body.gmail)).not.toContain("We regret to inform");
        expect(JSON.stringify(await LiEmailEvent.find({}).lean())).not.toContain("We regret to inform");
        const link = await LiGmailLink.findOne({}).lean();
        expect(link.rejectedCount).toBe(1);
        expect(JSON.stringify(link)).not.toContain("application update");
        expect(fetchFn.calls.some((c) => c.url.includes("gmail.readonly"))).toBe(false);
        // Repeating the scan cannot duplicate the same alert or rejection count.
        const second = await request(app).post("/linkedin/gmail/scan").set(auth);
        expect(second.status).toBe(200);
        expect(second.body.gmail.counts.important).toBe(1);
        expect(second.body.gmail.rejectedCount).toBe(1);
    });

    test("historical backfill finds old emails for manually tracked jobs and carries Gmail pagination forward", async () => {
        const auth = await signUp();
        const { fetchFn } = await connect(auth);
        const user = await User.findOne({ email: "tanush@example.com" });
        await LiJob.create({
            owner: user._id,
            platform: "linkedin",
            key: "software engineer acme labs historical",
            title: "Software Engineer",
            company: "Acme Labs",
            status: "found",
            appliedAt: null
        });
        // Simulate old code having already marked this older assessment as seen.
        await LiGmailLink.updateOne({}, { $set: { seenMessageIds: ["assessment-1", "rejection-1"], historyPageToken: "stale-cursor" } });

        const scan = await request(app).post("/linkedin/gmail/scan").set(auth);
        expect(scan.status).toBe(200);
        expect(scan.body.result.importantAdded).toBe(1);
        expect(scan.body.gmail.events[0]).toMatchObject({ eventType: "assessment", company: "Acme Labs" });
        const link = await LiGmailLink.findOne({}).lean();
        expect(link.historyPageToken).toBe("page-4");
        expect(link.historyBackfillVersion).toBe(1);
        const listCalls = fetchFn.calls.filter((call) => call.url.includes("/messages?"));
        expect(listCalls[0].url).not.toContain("after:");
        expect(listCalls).toHaveLength(3);
    });

    test("pause stops manual scans; resolving an alert clears it without deleting history", async () => {
        const auth = await signUp();
        await connect(auth);
        await appliedJob();
        await request(app).post("/linkedin/gmail/scan").set(auth);
        const alerts = { eventType: { $nin: ["confirmation", "rejected"] } };
        const event = await LiEmailEvent.findOne(alerts);
        const resolved = await request(app).post("/linkedin/gmail/events/" + event._id + "/resolve").set(auth);
        expect(resolved.status).toBe(200);
        expect(resolved.body.events).toHaveLength(0);
        expect(await LiEmailEvent.countDocuments(alerts)).toBe(1);

        const paused = await request(app).put("/linkedin/gmail/monitor").set(auth).send({ enabled: false });
        expect(paused.status).toBe(200);
        expect(paused.body.enabled).toBe(false);
        const scan = await request(app).post("/linkedin/gmail/scan").set(auth);
        expect(scan.status).toBe(200);
        expect(scan.body.result.message).toContain("paused");
    });

    test("disconnect removes the token but preserves the rejection count and important alerts", async () => {
        const auth = await signUp();
        await connect(auth);
        await appliedJob();
        await request(app).post("/linkedin/gmail/scan").set(auth);
        const disconnected = await request(app).delete("/linkedin/gmail").set(auth);
        expect(disconnected.status).toBe(200);
        expect(disconnected.body).toMatchObject({ connected: false, enabled: false, rejectedCount: 1 });
        expect(disconnected.body.events).toHaveLength(1);
        expect((await LiGmailLink.findOne({}).lean()).enc).toBe("");
    });
});

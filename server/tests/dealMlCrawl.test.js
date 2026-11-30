const { describe, test } = require("node:test");
const expect = require("./expect");
const fs = require("fs");
const path = require("path");
const { parsePreview, fetchPage } = require("../utils/dealml/telegramCrawl");

const fixture = (n) => fs.readFileSync(path.join(__dirname, "fixtures", n), "utf8");
const respond = (status, body = "", headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] }, text: async () => body });

describe("telegram web preview reader", () =>
{
    test("reads posts from a real preview page: id, time, text, photo flag", () =>
    {
        const posts = parsePreview(fixture("dealml-preview.html"));
        expect(posts.length).toBe(3);
        expect(posts.every((p) => p.id > 0 && p.ts > 1.7e9 && p.text.length > 5)).toBe(true);
        expect(posts[0].id < posts[1].id).toBe(true);
    });

    test("keeps line breaks, struck-through prices as ~old~, hidden links and button links; decodes entities", () =>
    {
        const posts = parsePreview(fixture("dealml-preview-extra.html"));
        const a = posts.find((p) => p.id === 501);
        expect(a.text).toContain("Redmi Note 13 5G (6GB/128GB)\n₹15,999 ~₹20,999~");
        expect(a.text).toContain("AT & T ₹5");
        expect(a.text).toContain("https://amzn.to/abc");             // the "Buy Now" text link
        expect(a.text).toContain("https://fkrt.cc/zzz");             // the inline button
        expect(a.ts).toBe(Date.parse("2026-11-30T10:18:21+00:00") / 1000);
        const b = posts.find((p) => p.id === 500);
        expect(b.photo).toBe(true);
        expect(b.text.includes("t.me/")).toBe(false);                // channel links are not buy links
    });

    test("fetchPage: ok page, older page via ?before=, no-preview redirect, retry after 429", async () =>
    {
        const urls = [];
        const html = fixture("dealml-preview-extra.html");
        let calls = 0;
        const fetchImpl = async (url) => { urls.push(url); calls++; return respond(200, html); };
        const first = await fetchPage("deals", 0, { fetchImpl });
        expect(first.status).toBe("ok");
        expect(first.oldestId).toBe(500);
        await fetchPage("deals", 500, { fetchImpl });
        expect(urls[0]).toBe("https://t.me/s/deals");
        expect(urls[1]).toBe("https://t.me/s/deals?before=500");

        const redirect = await fetchPage("private_one", 0, { fetchImpl: async () => respond(302) });
        expect(redirect.status).toBe("no_preview");

        let n = 0;
        const flaky = await fetchPage("deals", 0, { retries: 2, fast: true, fetchImpl: async () => (++n === 1 ? respond(429, "", {}) : respond(200, html)), timeoutMs: 1000 });
        expect(n).toBe(2);
        expect(flaky.status).toBe("ok");
    });
});

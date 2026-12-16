const test = require("node:test");
const assert = require("node:assert");
const g = require("../utils/liGuest");

const card = (id, title, company) => `<li><div class="base-card" data-entity-urn="urn:li:jobPosting:${id}">
<h3 class="base-search-card__title">
   ${title}
</h3><h4 class="base-search-card__subtitle"><a class="x" href="https://in.linkedin.com/company/a">
   ${company}
</a></h4><span class="job-search-card__location">Pune, India</span><time datetime="2026-12-16">5 hours ago</time></div></li>`;

test("each card keeps its own link, title and company", () => {
    const jobs = g.parse(card("4501866413", "Python Developer", "Talentgigs") + card("4501862820", "AI &amp; ML Engineer", "R&#38;D Labs"));
    assert.deepStrictEqual(jobs.map((j) => [j.url, j.title, j.company]), [
        ["https://www.linkedin.com/jobs/view/4501866413/", "Python Developer", "Talentgigs"],
        ["https://www.linkedin.com/jobs/view/4501862820/", "AI & ML Engineer", "R&D Labs"]]);
    assert.strictEqual(jobs[0].posted, "5 hours ago");
    assert.strictEqual(jobs[0].location, "Pune, India");
});

test("requests are spaced, and a refusal is reported", async () => {
    g._reset();
    let calls = 0;
    const fetchImpl = async () => { calls++; return { status: 429, ok: false }; };
    assert.deepStrictEqual(await g.search({ keywords: "x" }, { fetchImpl, now: 1e9 }), { blocked: 429 });
    assert.deepStrictEqual(await g.search({ keywords: "x" }, { fetchImpl, now: 1e9 + 1000 }), { wait: true });
    assert.strictEqual(calls, 1);
    assert.deepStrictEqual([0, 30, 60, 240].map(g.nextBackoff), [30, 60, 120, 360]);
});

test("the Easy Apply filter is in the request only when asked", () => {
    assert.match(g.searchUrl({ keywords: "python developer", easy: true }), /f_AL=true/);
    assert.doesNotMatch(g.searchUrl({ keywords: "python developer", easy: false }), /f_AL/);
});

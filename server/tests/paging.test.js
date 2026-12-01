const test = require("node:test");
const assert = require("node:assert/strict");
const { pageParams, windowOf, newestWindow, cutNewest } = require("../utils/paging");

test("pageParams: defaults, page size from pageSize or limit, and the limits", () => {
    assert.deepEqual(pageParams({}), { page: 1, pageSize: 25 });
    assert.deepEqual(pageParams({ page: "3", pageSize: "50" }), { page: 3, pageSize: 50 });
    assert.deepEqual(pageParams({ limit: "10" }), { page: 1, pageSize: 10 });
    assert.deepEqual(pageParams({ pageSize: "10", limit: "99" }), { page: 1, pageSize: 10 });          // pageSize wins over limit
    assert.deepEqual(pageParams({ pageSize: "100000" }, { max: 100 }), { page: 1, pageSize: 100 });    // never more than max
    assert.deepEqual(pageParams({ page: "0", pageSize: "-5" }), { page: 1, pageSize: 25 });            // nonsense falls back
    assert.deepEqual(pageParams({ page: "abc", pageSize: "x" }, { size: 40 }), { page: 1, pageSize: 40 });
    assert.deepEqual(pageParams({ page: "2.9" }), { page: 2, pageSize: 25 });
});

test("windowOf: pages, skip, and a page past the end gives the last page", () => {
    assert.deepEqual(windowOf(0, { page: 1, pageSize: 25 }), { total: 0, page: 1, pages: 1, pageSize: 25, skip: 0 });
    assert.deepEqual(windowOf(100, { page: 2, pageSize: 25 }), { total: 100, page: 2, pages: 4, pageSize: 25, skip: 25 });
    assert.deepEqual(windowOf(101, { page: 5, pageSize: 25 }), { total: 101, page: 5, pages: 5, pageSize: 25, skip: 100 });
    assert.deepEqual(windowOf(30, { page: 9, pageSize: 25 }), { total: 30, page: 2, pages: 2, pageSize: 25, skip: 25 });
    assert.deepEqual(windowOf(undefined, { page: 1, pageSize: 25 }).total, 0);
});

test("newestWindow + cutNewest: a page is cut from 'the newest N rows'", () => {
    const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
    // Page 2 of 25: ask for 50 rows, give rows 26-50. We Three had 50 or more, so the total is not known and there may be more.
    let w = newestWindow({ page: 2, pageSize: 25 }, 200);
    assert.equal(w.want, 50);
    let c = cutNewest(rows(50), w);
    assert.deepEqual(c.rows.map((r) => r.id), Array.from({ length: 25 }, (_, i) => i + 26));
    assert.equal(c.total, null); assert.equal(c.hasMore, true);
    // We Three had only 30 rows: that is the whole list, page 2 holds 26-30, and there is no next page.
    c = cutNewest(rows(30), w);
    assert.deepEqual(c.rows.map((r) => r.id), [26, 27, 28, 29, 30]);
    assert.equal(c.total, 30); assert.equal(c.hasMore, false); assert.equal(c.page, 2);
    // A page past the end of a short list gives the last page.
    w = newestWindow({ page: 9, pageSize: 25 }, 200);
    c = cutNewest(rows(30), w);
    assert.equal(c.page, 2); assert.equal(c.rows.length, 5);
    // The depth: page 8 of 25 is the last that fits in 200 rows; later pages are held at it.
    w = newestWindow({ page: 99, pageSize: 25 }, 200);
    assert.equal(w.page, 8); assert.equal(w.want, 200);
    c = cutNewest(rows(200), w);
    assert.equal(c.hasMore, false); assert.equal(c.rows.length, 25);
    // An empty or malformed answer is an empty page, not an error.
    assert.deepEqual(cutNewest(undefined, newestWindow({ page: 1, pageSize: 25 })).rows, []);
});

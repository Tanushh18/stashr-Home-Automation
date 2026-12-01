/**
 * Paging for list endpoints: ?page=2&pageSize=25 (?limit= is read as the page size too). Pure, so it is tested without a database.
 *   const q = pageParams(req.query, { size: 25, max: 100 });          // what was asked for, kept inside sane limits
 *   const w = windowOf(total, q);                                     // the page the list really has, and how many to skip
 */
function pageParams(query = {}, { size = 25, max = 100 } = {}) {
    const raw = query.pageSize !== undefined && query.pageSize !== "" ? query.pageSize : query.limit;
    const n = Math.floor(Number(raw));
    const pageSize = Number.isFinite(n) && n >= 1 ? Math.min(max, n) : Math.min(max, size);
    const p = Math.floor(Number(query.page));
    const page = Number.isFinite(p) && p >= 1 ? p : 1;
    return { page, pageSize };
}

/** A page past the end gives the last page (a list that shrank under a reader), never an empty one. */
function windowOf(total, { page, pageSize }) {
    const count = Math.max(0, Math.floor(Number(total)) || 0);
    const pages = Math.max(1, Math.ceil(count / pageSize));
    const cur = Math.min(Math.max(1, page), pages);
    return { total: count, page: cur, pages, pageSize, skip: (cur - 1) * pageSize };
}

/**
 * A list that only comes as "the newest N rows" (We Three's SMS log answers ?limit= up to 200): the page is cut from that.
 *   const w = newestWindow(pageParams(query), 200);     // ask We Three for w.want rows, then
 *   cutNewest(answer.rows, w);                           // -> { rows, page, pageSize, total, hasMore }
 * total is the exact count when We Three gave fewer rows than asked (that is all there is), else null (there may be more, up to the depth).
 */
function newestWindow({ page, pageSize }, depth = 200) {
    const maxPage = Math.max(1, Math.ceil(depth / pageSize));
    const cur = Math.min(Math.max(1, page), maxPage);
    return { page: cur, pageSize, want: Math.min(depth, cur * pageSize), maxPage };
}
function cutNewest(rows, w) {
    const list = Array.isArray(rows) ? rows : [];
    const complete = list.length < w.want;
    const page = complete ? Math.min(w.page, Math.max(1, Math.ceil(list.length / w.pageSize))) : w.page;
    const start = (page - 1) * w.pageSize;
    return { rows: list.slice(start, start + w.pageSize), page, pageSize: w.pageSize, total: complete ? list.length : null, hasMore: !complete && page < w.maxPage };
}

module.exports = { pageParams, windowOf, newestWindow, cutNewest };

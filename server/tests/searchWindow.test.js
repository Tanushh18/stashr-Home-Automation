const { test } = require("node:test");
const assert = require("node:assert/strict");
const { windowFor } = require("../utils/linkedin");

const key = (x) => Buffer.from(`${x.keywords.toLowerCase()}|${x.location.toLowerCase()}`).toString("base64url");
const search = { keywords: "AI engineer", location: "Gurugram" };
const withStat = (st) => ({ searchStats: { [key(search)]: st } });

test("a new search looks at the last 24 hours", () => {
    assert.equal(windowFor({}, search), "day");
});
test("a 24-hour run with nothing new moves that search to the past week", () => {
    assert.equal(windowFor(withStat({ window: "day", last: 0 }), search), "week");
});
test("a 24-hour run that found jobs stays on 24 hours", () => {
    assert.equal(windowFor(withStat({ window: "day", last: 4 }), search), "day");   // MIN_FRUITFUL_RESULTS is 4
});
test("after a week run the search goes back to the last 24 hours", () => {
    assert.equal(windowFor(withStat({ window: "week", last: 0 }), search), "day");
    assert.equal(windowFor(withStat({ window: "week", last: 5 }), search), "day");
});

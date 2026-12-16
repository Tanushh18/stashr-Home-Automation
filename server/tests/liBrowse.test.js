const test = require("node:test");
const assert = require("node:assert");
const li = require("../utils/linkedin");
const home = require("../utils/home");

test("the years a description asks for are read only next to 'experience'", () => {
    assert.strictEqual(li.jdYears("We have 20 years in business. 3+ years of relevant experience needed."), 3);
    assert.strictEqual(li.jdYears("2-4 yrs experience"), 2);
    assert.strictEqual(li.jdYears("Founded 12 years ago."), null);
});

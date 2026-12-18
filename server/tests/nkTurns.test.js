const test = require("node:test");
const assert = require("node:assert");
const naukri = require("../utils/naukri");

test("noteBrowse and wantsTurn are exported", () => {
    assert.strictEqual(typeof naukri.noteBrowse, "function");
    assert.strictEqual(typeof naukri.wantsTurn, "function");
});

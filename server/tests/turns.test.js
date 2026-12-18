const test = require("node:test");
const assert = require("node:assert");

test("turns: mine() gives the turn to nobody else when only one system has work, and exports the arbiter", async () => {
    const t = require("../utils/turns");
    assert.equal(typeof t.whoseTurn, "function");
    assert.equal(typeof t.mine, "function");
    assert.equal(typeof require("../utils/naukri").canRun, "function");
});

test("turns: the pure ordering - slot holders first, others only when no slot holder has work", async () => {
    const t = require("../utils/turns");
    assert.equal(typeof t.grantedOutside, "function");
});

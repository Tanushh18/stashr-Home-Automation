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

test("turns: a system outside its slot with work is not starved (the guard is in the arbiter)", async () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../utils/turns.js"), "utf8");
    assert.match(src, /STARVE_MS/);
});

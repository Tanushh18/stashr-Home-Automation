const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const { converging } = require("../utils/homeAutomation");

const pt = (min, d, a = 20) => ({ t: min * 60000, d, a });

describe("is the person really getting nearer home?", () => {
    test("a steady drive back counts", () => {
        assert.equal(converging([pt(0, 5000), pt(2, 4000), pt(4, 3000)]), true);
        assert.equal(converging([pt(0, 1500), pt(5, 1100)]), true);                    // a walk home: 400 m in 5 minutes
    });

    test("one fix that lands closer does not count", () => {
        assert.equal(converging([pt(0, 2400)]), false);
        assert.equal(converging([pt(0, 2400), pt(0.2, 2200)]), false);                 // seconds apart
        assert.equal(converging([pt(0, 2400), pt(3, 2330)]), false);                   // only 70 m closer in three minutes
    });

    test("blurry fixes are left out: a +-100 m fix that looks 300 m closer is noise", () => {
        assert.equal(converging([pt(0, 2900), pt(2, 2800), pt(4, 2500, 110)]), false);
        assert.equal(converging([pt(0, 2900, 110), pt(4, 2500, 110)]), false);
    });

    test("driving away is never converging", () => {
        assert.equal(converging([pt(0, 2000), pt(2, 3000), pt(4, 4200)]), false);
        assert.equal(converging([]), false);
        assert.equal(converging(undefined), false);
    });
});

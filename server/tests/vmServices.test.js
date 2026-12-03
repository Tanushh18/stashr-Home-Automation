const test = require("node:test");
const assert = require("node:assert/strict");
const { parseUnitList, parseProperties, trackedUnit } = require("../utils/vmServices");

test("VM service inventory parses systemd service rows with descriptions", () => {
    const rows = parseUnitList([
        "stashr.service loaded active running Stashr API",
        "deal-radar.service loaded active running Deal Radar API and Background Workers",
        "caddy.service loaded active running Caddy",
        "  "
    ].join("\n"));
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[1], {
        unit: "deal-radar.service",
        load: "loaded",
        active: "active",
        sub: "running",
        description: "Deal Radar API and Background Workers"
    });
});

test("VM service inventory parses systemd show key/value output", () => {
    assert.deepEqual(parseProperties("Id=stashr.service\nActiveState=active\nDescription=Stashr API\n"), {
        Id: "stashr.service",
        ActiveState: "active",
        Description: "Stashr API"
    });
});

test("only known application and infrastructure service families are tracked", () => {
    assert.equal(trackedUnit("stashr.service"), true);
    assert.equal(trackedUnit("stashr-deploy.service"), true);
    assert.equal(trackedUnit("deal-radar.service"), true);
    assert.equal(trackedUnit("caddy.service"), true);
    assert.equal(trackedUnit("ssh.service"), false);
    assert.equal(trackedUnit("systemd-journald.service"), false);
});

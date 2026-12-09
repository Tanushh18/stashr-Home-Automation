const { test } = require("node:test");
const assert = require("node:assert/strict");
const { leadSourceType } = require("../utils/leadSourceType");
const { storedLeads } = require("../utils/reminders");

test("lead sheet labels are converted to clear service names", () => {
    assert.equal(leadSourceType("Sale_Leads"), "Sale of flat");
    assert.equal(leadSourceType("sale leads sheet"), "Sale of flat");
    assert.equal(leadSourceType("Construction"), "Construction form");
    assert.equal(leadSourceType("Construction Leads Sheet"), "Construction form");
    assert.equal(leadSourceType("Calling Data"), "");
});

test("linked reminder leads retain their source type", () => {
    assert.deepEqual(storedLeads({ leads: [{ id: "abc", name: "A", phone: "9876543210", sourceType: "Sale of flat" }] }), [
        { _id: "abc", name: "A", phone: "9876543210", sourceType: "Sale of flat" }
    ]);
});

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { leadSourceType } = require("../utils/leadSourceType");
const { storedLeads } = require("../utils/reminders");
const { reminderTypeOf } = require("../utils/reminderKind");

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

test("lead follow-ups and ordinary reminders have separate categories", () => {
    assert.equal(reminderTypeOf({ purpose: "lead-follow-up" }), "follow-up");
    assert.equal(reminderTypeOf({ via: "leads-app", contact: "shineone", digestMonth: "2026-12" }), "follow-up");
    assert.equal(reminderTypeOf({ via: "leads-app", contact: "shineone", kind: "task", leadId: "abc", title: "Follow up: A" }), "follow-up");
    assert.equal(reminderTypeOf({ via: "leads-app", contact: "custom", kind: "reminder", leadId: "abc", title: "Call A" }), "reminder");
    assert.equal(reminderTypeOf({ via: "web", contact: "shineone", kind: "task", leadId: "abc", title: "Task A" }), "reminder");
});

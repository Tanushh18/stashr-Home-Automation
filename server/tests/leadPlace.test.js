const test = require("node:test");
const assert = require("node:assert/strict");

test("a shared lead says which project it asked about", () => {
    const { leadText } = require("../utils/leadWhatsApp");
    assert.match(leadText({ name: "A", phone: "1" }, "", "Pyramid-86"), /\*Lead\*\nProject: Pyramid-86\nName: A/);
    assert.doesNotMatch(leadText({ name: "A", phone: "1" }), /Project:/);
});

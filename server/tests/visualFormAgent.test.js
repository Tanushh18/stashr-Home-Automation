const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const visual = require("../utils/visualFormAgent");

const el = (patch = {}) => ({
    index: 0, text: "", label: "", hint: "", contentDescription: "", viewId: "",
    editable: false, clickable: false, checkable: false, checked: false, scrollable: false, ...patch
});

describe("visual form agent safety", () => {
    test("fills only known demo values into a matching editable field", () => {
        const elements = [el({ index: 0, hint: "Email address", editable: true })];
        const p = visual.parsePlan(JSON.stringify({ type: "fill", targetIndex: 0, valueKey: "email", confidence: 0.99, reason: "Email field is visible." }), elements);
        assert.equal(p.value, "demo.candidate@example.test");
        assert.equal(p.valueKey, "email");
    });
    test("refuses mismatched or invented personal answers", () => {
        const elements = [el({ index: 0, hint: "Email address", editable: true })];
        assert.throws(() => visual.parsePlan(JSON.stringify({ type: "fill", targetIndex: 0, valueKey: "phone", confidence: 0.99 }), elements));
        assert.throws(() => visual.parsePlan(JSON.stringify({ type: "fill", targetIndex: 0, value: "real person value", confidence: 0.99 }), elements));
    });
    test("only allows whitelisted demo buttons and options", () => {
        assert.throws(() => visual.parsePlan(JSON.stringify({ type: "click", targetIndex: 0, confidence: 0.99 }), [el({ index: 0, text: "Apply to LinkedIn job", clickable: true })]));
        assert.throws(() => visual.parsePlan(JSON.stringify({ type: "toggle", targetIndex: 0, confidence: 0.99 }), [el({ index: 0, text: "I accept all terms", checkable: true })]));
        assert.equal(visual.parsePlan(JSON.stringify({ type: "click", targetIndex: 0, confidence: 0.99 }), [el({ index: 0, text: "Continue", clickable: true })]).type, "click");
    });
    test("does not accept completion until the success text is present", () => {
        assert.throws(() => visual.parsePlan(JSON.stringify({ type: "complete", confidence: 0.99 }), [el({ index: 0, text: "Review application" })]));
        assert.equal(visual.parsePlan(JSON.stringify({ type: "complete", confidence: 0.99 }), [el({ index: 0, text: "Demo application submitted successfully" })]).type, "complete");
    });
    test("low confidence pauses instead of acting", () => {
        const p = visual.parsePlan(JSON.stringify({ type: "click", targetIndex: 0, confidence: 0.2, reason: "not sure" }), [el({ index: 0, text: "Continue", clickable: true })]);
        assert.equal(p.type, "wait");
    });
    test("sanitizes and caps Accessibility elements", () => {
        const rows = visual.sanitizeElements(Array.from({ length: 150 }, (_, index) => ({ index, text: "x".repeat(300), editable: true })));
        assert.equal(rows.length, 120);
        assert.equal(rows[0].text.length, 180);
    });
});

describe("visual form Hub command", () => {
    test("only accepts a demo run id on a Hub device", () => {
        const home = require("../utils/home");
        const runId = "a".repeat(24);
        assert.deepEqual(home.cleanCommand("hub", "visual_form_test", { runId, mode: "demo" }), {
            type: "visual_form_test", args: { runId, mode: "demo" }
        });
        assert.equal(home.cleanCommand("tv", "visual_form_test", { runId, mode: "demo" }), null);
        assert.equal(home.cleanCommand("hub", "visual_form_test", { runId, mode: "linkedin" }), null);
        assert.equal(home.cleanCommand("hub", "visual_form_test", { runId: "bad", mode: "demo" }), null);
    });
});

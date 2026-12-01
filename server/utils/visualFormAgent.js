const DEMO_ANSWERS = Object.freeze({
    fullName: "Demo Candidate",
    email: "demo.candidate@example.test",
    phone: "9999900000",
    experience: "2",
    location: "Gurugram"
});
const ACTIONS = new Set(["fill", "click", "toggle", "scroll", "wait", "complete", "unknown"]);
const BUTTONS = new Set(["continue", "next", "review application", "submit test application", "start over"]);
const TOGGLES = new Set(["kotlin", "node.js", "remote", "hybrid", "on-site"]);
const cleanText = (v) => String(v || "").replace(/\s+/g, " ").trim().slice(0, 180);

function fieldText(e) {
    return [e.label, e.hint, e.contentDescription, e.text, e.viewId].map(cleanText).filter(Boolean).join(" ").toLowerCase();
}
function keyFits(key, element) {
    const t = fieldText(element);
    if (key === "fullName") return /\b(full name|your name|candidate name|name)\b/.test(t);
    if (key === "email") return /\b(email|e-mail)\b/.test(t);
    if (key === "phone") return /\b(phone|mobile|telephone)\b/.test(t);
    if (key === "experience") return /\b(years? of experience|experience years|total experience)\b/.test(t);
    if (key === "location") return /\b(city|location|current city)\b/.test(t);
    return false;
}
function rawObject(text) {
    const s = String(text || "").trim();
    const match = s.match(/\{[\s\S]*\}/);
    if (!match) throw Object.assign(new Error("The vision model did not return JSON."), { status: 502 });
    try { return JSON.parse(match[0]); }
    catch { throw Object.assign(new Error("The vision model returned invalid JSON."), { status: 502 }); }
}

/** Strictly validates model output against the owned demo form and current Accessibility tree. */
function parsePlan(text, elements) {
    const j = rawObject(text);
    const type = String(j.type || j.action || "unknown").toLowerCase();
    if (!ACTIONS.has(type)) throw Object.assign(new Error("Unsupported visual action."), { status: 422 });
    const confidence = Number(j.confidence);
    const reason = cleanText(j.reason || "The model did not explain this step.");
    if (!Number.isFinite(confidence) || confidence < 0.72) return { type: "wait", confidence: Number.isFinite(confidence) ? confidence : 0, reason: "Low confidence: " + reason };
    if (type === "wait" || type === "unknown") return { type, confidence, reason };
    if (type === "complete") {
        const success = elements.some((e) => /demo application submitted successfully/i.test(fieldText(e)));
        if (!success) throw Object.assign(new Error("The agent cannot mark completion until the demo success screen is visible."), { status: 409 });
        return { type: "complete", confidence, reason: "The demo success screen is visible." };
    }
    const index = Number(j.targetIndex);
    if (!Number.isInteger(index) || index < 0 || index >= elements.length) throw Object.assign(new Error("The model selected an invalid screen element."), { status: 422 });
    const e = elements[index] || {};
    if (type === "fill") {
        const key = String(j.valueKey || "");
        if (e.editable !== true || !Object.hasOwn(DEMO_ANSWERS, key) || !keyFits(key, e)) {
            throw Object.assign(new Error("A form field could not be matched safely to a demo answer."), { status: 422 });
        }
        return { type, targetIndex: index, valueKey: key, value: DEMO_ANSWERS[key], confidence, reason };
    }
    if (type === "click") {
        const label = fieldText(e);
        if (e.clickable !== true || ![...BUTTONS].some((b) => label.includes(b))) {
            throw Object.assign(new Error("The agent may only press a known button in the demo form."), { status: 422 });
        }
        return { type, targetIndex: index, confidence, reason };
    }
    if (type === "toggle") {
        const label = fieldText(e);
        if (e.checkable !== true || ![...TOGGLES].some((b) => label.includes(b))) {
            throw Object.assign(new Error("The agent may only change a known demo option."), { status: 422 });
        }
        return { type, targetIndex: index, confidence, reason };
    }
    if (type === "scroll") {
        if (e.scrollable !== true) throw Object.assign(new Error("The selected area is not scrollable."), { status: 422 });
        return { type, targetIndex: index, confidence, reason };
    }
    throw Object.assign(new Error("This visual action is not permitted."), { status: 422 });
}

function promptFor(elements, step) {
    return [
        "You operate ONLY the owned Stashr Hub demo application, never a third-party app or website.",
        "Return one JSON object with type, targetIndex, valueKey, confidence (0..1), and reason.",
        "Allowed types: fill, click, toggle, scroll, wait, complete, unknown.",
        "For fill, choose valueKey from fullName, email, phone, experience, location only. Never invent another value.",
        "For click, target only Continue, Next, Review application, Submit test application, or Start over.",
        "For toggle, target only Kotlin, Node.js, Remote, Hybrid, or On-site. Never choose destructive or external actions.",
        "Use the provided Accessibility element indexes exactly. If the next step is unclear, use wait or unknown.",
        "Use complete only after the visible success message 'Demo application submitted successfully'.",
        "Do not infer or invent personal data. This is a deterministic demo, not a real job application.",
        "Current step: " + String(step || 0),
        "Visible elements JSON: " + JSON.stringify(elements)
    ].join("\n");
}

async function plan({ imageBase64, mimeType, elements, step = 0, completeVision } = {}) {
    if (typeof completeVision !== "function") throw new Error("A vision completion provider is required.");
    const system = "You are a cautious Android visual UI assistant. Observe the screenshot and Accessibility tree, choose exactly one safe next action, and output strict JSON only.";
    const response = await completeVision(system, promptFor(elements, step), { imageBase64, mimeType, consumer: "linkedin" });
    if (!response || !response.text) throw Object.assign(new Error("No vision model is configured. Configure a supported vision model and API key."), { status: 503 });
    return { ...parsePlan(response.text, elements), provider: response.provider, model: response.model };
}

function sanitizeElements(raw) {
    return (Array.isArray(raw) ? raw : []).slice(0, 120).map((e) => ({
        index: Number(e.index), text: cleanText(e.text), label: cleanText(e.label),
        hint: cleanText(e.hint), contentDescription: cleanText(e.contentDescription),
        viewId: cleanText(e.viewId), className: cleanText(e.className),
        editable: e.editable === true, clickable: e.clickable === true,
        checkable: e.checkable === true, checked: e.checked === true, scrollable: e.scrollable === true
    })).filter((e) => Number.isInteger(e.index) && e.index >= 0);
}

module.exports = {
    DEMO_ANSWERS, ACTIONS, parsePlan, keyFits, promptFor, plan,
    sanitizeElements, visionStatus: () => require("./aiAssistant").visionProviders("linkedin")
};

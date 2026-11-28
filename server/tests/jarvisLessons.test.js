const { describe, test } = require("node:test");
const expect = require("./expect");
const { build, forQwen } = require("../ml/jarvis/buildData");

const TOOLS = [{ type: "function", function: { name: "weather", description: "w", parameters: { type: "object", properties: {} } } }];
const convo = (q) => [{ role: "system", content: "You are Jarvis. Time: " + Math.random() }, { role: "user", content: q }];

describe("jarvis lessons for the in-house model", () => {
    test("only Groq's answers, the newest wins, some first answers held out", () => {
        const rows = [];
        for (let i = 0; i < 40; i++) rows.push({ provider: "groq", withTools: true, messages: convo(`question ${i}`), toolCalls: [{ name: "weather", args: {} }], content: "" });
        rows.push({ provider: "groq", withTools: true, messages: convo("question 0"), content: "older answer", toolCalls: [] });      // older duplicate
        rows.push({ provider: "local", withTools: true, messages: convo("local one"), content: "x", toolCalls: [] });               // not a lesson
        rows.push({ provider: "groq", withTools: true, messages: convo("empty"), content: "", toolCalls: [] });                     // nothing said
        rows.push({ provider: "groq", withTools: false, messages: convo("kaise ho"), content: "Badhiya!", toolCalls: [] });
        const { train, test } = build(rows, TOOLS);
        expect(train.length + test.length).toBe(41);
        expect(test.length > 0).toBe(true);
        expect(test.every((t) => t.expect === "weather" && t.tools === TOOLS)).toBe(true);
        const q0 = [...train, ...test].filter((t) => t.messages[1].content === "question 0");
        expect(q0.length).toBe(1);
        const call = train.find((t) => t.tools && t.messages[2].tool_calls);
        expect(call.messages[2].tool_calls[0].function).toEqual({ name: "weather", arguments: {} });
        const talk = train.find((t) => t.messages[1].content === "kaise ho");
        expect(talk.tools).toBeUndefined();
        expect(talk.messages[2]).toEqual({ role: "assistant", content: "Badhiya!" });
    });

    test("OpenAI tool-call arguments become objects for Qwen's template", () => {
        const m = forQwen([{ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "weather", arguments: "{\"day\":\"kal\"}" } }] }, { role: "tool", tool_call_id: "c1", name: "weather", content: "Clear" }]);
        expect(m[0].tool_calls[0].function.arguments).toEqual({ day: "kal" });
        expect(m[1]).toEqual({ role: "tool", content: "Clear", name: "weather" });
    });
});

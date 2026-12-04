const { describe, test } = require("node:test");
const expect = require("./expect");
const agent = require("../utils/screenAgent");
const actions = require("../utils/jarvisActions");
const jarvis = require("../utils/jarvis");

const nodes = [{ k: "edit", id: "search", t: "", h: "Search", e: true, c: true }, { k: "text", t: "Mukta", c: true }, { k: "button", id: "send", t: "Send", c: true }];

/** A fake model: returns `answer` and records what it was asked. */
function fakeChat(answer) {
    const calls = [];
    const chat = async (owner, messages, privateOnly) => { calls.push({ owner, messages, privateOnly }); return answer; };
    return { chat, calls };
}

describe("screen agent", () => {
    test("jsonOf finds the first JSON object (fences, words and braces in strings are ignored)", () => {
        expect(agent.jsonOf("```json\n{\"a\":1}\n```")).toEqual({ a: 1 });
        expect(agent.jsonOf("Sure! {\"say\":\"ok }\",\"n\":{\"x\":2}} and more {\"b\":3}")).toEqual({ say: "ok }", n: { x: 2 } });
        expect(agent.jsonOf("{\"s\":\"a \\\" quote\"}")).toEqual({ s: "a \" quote" });
        expect(agent.jsonOf("no json here")).toBeNull();
        expect(agent.jsonOf("{\"a\":1")).toBeNull();
        expect(agent.jsonOf("{a:1}")).toBeNull();
        expect(agent.jsonOf(null)).toBeNull();
    });

    test("cleanTablet keeps known actions on real screen numbers only", () => {
        const out = agent.cleanTablet({ say: "Opening", done: false, actions: [
            { do: "tap", i: 2 },
            { do: "tap", i: 9 },                 // no such element
            { do: "rm", i: 0 },                  // unknown action
            { do: "type", i: 0, text: "Mukta" }
        ] }, nodes);
        expect(out).toEqual({ done: false, say: "Opening", actions: [{ do: "tap", i: 2 }, { do: "type", i: 0, text: "Mukta" }] });
        const more = agent.cleanTablet({ actions: [
            { do: "tap", i: -1 }, { do: "tap", i: 1.5 }, { do: "long_press" }, { do: "media", action: "pause" },
            { do: "media", action: "next" }                                    // a 5th action: never looked at
        ] }, nodes);
        expect(more.actions).toEqual([{ do: "media", action: "pause" }]);
        expect(agent.cleanTablet({ actions: [{ do: "type", i: 0, text: "" }, { do: "media", action: "format_disk" }, { do: "scroll", dir: "sideways" }, { do: "open_app", app: "" }] }, nodes).actions)
            .toEqual([{ do: "scroll", dir: "down" }]);
        expect(agent.cleanTablet({ actions: [{ do: "scroll", dir: "up" }, { do: "open_app", app: "WhatsApp" }, { do: "play", query: "bhajan" }, { do: "back" }] }, nodes).actions)
            .toEqual([{ do: "scroll", dir: "up" }, { do: "open_app", app: "WhatsApp" }, { do: "play", query: "bhajan" }, { do: "back" }]);
        expect(agent.cleanTablet({ jarvis: true, actions: [{ do: "back" }] }, nodes)).toEqual({ done: false, say: "", actions: [], jarvis: true });
        expect(agent.cleanTablet(null, nodes)).toEqual({ done: false, say: "", actions: [] });
        expect(agent.cleanTablet({ actions: [{ do: "tap", i: 0 }] })).toEqual({ done: false, say: "", actions: [] });   // no screen
    });

    test("cleanMac keeps safe steps only and always asks before sending", () => {
        const out = agent.cleanMac({ say: "ok", steps: [
            { do: "keys", keys: "cmd+rm -rf" },
            { do: "keys", keys: "Cmd + T" },
            { do: "keys", keys: "cmd+shift+;rm" },
            { do: "shell", cmd: "rm -rf /" },
            { do: "open_url", url: "http://example.com" },
            { do: "open_url", url: "javascript:alert(1)" },
            { do: "open_url", url: "https://example.com/a b" },
            { do: "open_url", url: "https://youtube.com/watch?v=1" },
            { do: "whatsapp_send", name: "Mukta", text: "hi" }
        ] });
        expect(out.steps).toEqual([{ do: "keys", keys: "cmd+t" }, { do: "open_url", url: "https://youtube.com/watch?v=1" }, { do: "whatsapp_send", name: "Mukta", text: "hi" }]);
        expect(out.confirm).toBe(true);
        expect(agent.cleanMac({ steps: [{ do: "whatsapp_send", name: "Mukta" }, { do: "whatsapp_chat", name: "" }] }).steps).toEqual([]);
        const plain = agent.cleanMac({ steps: [{ do: "search", text: "bhajan", site: "YouTube" }, { do: "wait", ms: 99999 }, { do: "media", action: "launch" }, { do: "menu", app: "Safari", menu: "File", item: "" }] });
        expect(plain).toEqual({ say: "", confirm: false, steps: [{ do: "search", text: "bhajan", site: "youtube" }, { do: "wait", ms: 5000 }, { do: "media", action: "play_pause" }] });
    });

    test("screenText numbers the screen for the model", () => {
        expect(agent.screenText(nodes).split("\n")).toEqual(["0: edit#search \"hint:Search\" [click,edit]", "1: text \"Mukta\" [click]", "2: button#send \"Send\" [click]"]);
        expect(agent.screenText(null)).toBe("");
    });

    test("planTablet asks the (fake) model and cleans its answer; chat apps stay private", async () => {
        const f = fakeChat("Here you go: {\"say\":\"Opening Mukta\",\"done\":false,\"actions\":[{\"do\":\"tap\",\"i\":1},{\"do\":\"tap\",\"i\":40}]}");
        const out = await agent.planTablet("o1", { command: "open mukta's chat", app: "com.whatsapp", label: "WhatsApp", nodes, history: ["typed Mukta"], step: 2 }, f);
        expect(out).toEqual({ done: false, say: "Opening Mukta", actions: [{ do: "tap", i: 1 }] });
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0].owner).toBe("o1");
        expect(f.calls[0].privateOnly).toBe(true);
        expect(f.calls[0].messages[1].content).toContain("Command: open mukta's chat");
        expect(f.calls[0].messages[1].content).toContain("Already done: typed Mukta");
        expect(f.calls[0].messages[1].content).toContain("1: text \"Mukta\" [click]");

        const yt = fakeChat("{\"jarvis\":true}");
        expect(await agent.planTablet("o1", { command: "where is papa", app: "com.google.android.youtube", nodes }, yt)).toEqual({ done: false, say: "", actions: [], jarvis: true });
        expect(yt.calls[0].privateOnly).toBe(false);

        expect((await agent.planTablet("o1", { command: "do it", nodes }, fakeChat("I don't know"))).jarvis).toBe(true);
        const none = fakeChat("{}");
        expect(await agent.planTablet("o1", { command: "  " }, none)).toEqual({ done: true, say: "What should I do?", actions: [] });
        expect(none.calls).toHaveLength(0);
    });

    test("planMac asks the (fake) model and cleans its answer", async () => {
        const f = fakeChat("{\"say\":\"Sending\",\"confirm\":false,\"steps\":[{\"do\":\"whatsapp_send\",\"name\":\"Mukta\",\"text\":\"hi\"},{\"do\":\"keys\",\"keys\":\"cmd+rm -rf\"}]}");
        const out = await agent.planMac("o1", { command: "send hi to mukta on whatsapp", front: "Safari" }, f);
        expect(out).toEqual({ say: "Sending", steps: [{ do: "whatsapp_send", name: "Mukta", text: "hi" }], confirm: true });
        expect(f.calls[0].privateOnly).toBe(true);
        expect(f.calls[0].messages[1].content).toContain("App in front on the Mac: Safari");

        const p = fakeChat("{\"say\":\"Playing\",\"steps\":[{\"do\":\"search\",\"text\":\"bhakti songs\",\"site\":\"youtube\"}]}");
        expect(await agent.planMac("o1", { command: "play bhakti songs on my mac" }, p)).toEqual({ say: "Playing", steps: [{ do: "search", text: "bhakti songs", site: "youtube" }], confirm: false });
        expect(p.calls[0].privateOnly).toBe(false);
        expect(await agent.planMac("o1", { command: "where is papa" }, fakeChat("{\"jarvis\":true}"))).toEqual({ jarvis: true, steps: [] });
        expect(await agent.planMac("o1", { command: "x" }, fakeChat("nope"))).toEqual({ say: "I couldn't work out how to do that on the Mac.", steps: [] });
    });
});

describe("tablet PIN and Mac steps in Jarvis", () => {
    test("pinModeOf", () => {
        expect(actions.pinModeOf("pin off karo")).toBe("off");
        expect(actions.pinModeOf("auto lock on")).toBe("auto");
        expect(actions.pinModeOf("lock the tablet")).toBe("lock");
        expect(actions.pinModeOf("turn on the pin")).toBe("on");
        expect(actions.pinModeOf("tablet ka pin hatao")).toBe("remove");
        expect(actions.pinModeOf("I forgot the pin")).toBe("remove");
        expect(actions.pinModeOf("hello")).toBe("");
        expect(actions.pinModeOf(undefined)).toBe("");
    });

    test("tablet_pin from the tablet is done there; removing a PIN is not", async () => {
        expect(await actions.ACTION.tablet_pin.run({ args: { value: "pin off karo" }, fromHub: true })).toEqual({ reply: "Tablet PIN is off.", local: { type: "pin", args: { action: "off" } } });
        expect((await actions.ACTION.tablet_pin.run({ args: { value: "lock the tablet" }, fromHub: true })).local.args.action).toBe("lock");
        expect(await actions.ACTION.tablet_pin.run({ args: { value: "remove the pin" }, fromHub: true })).toMatch(/website or Telegram/);
    });

    test("intentOf routes the new phrases", () => {
        const ctx = { phones: [] };
        const of = (t, c = ctx) => jarvis.intentOf(t, c);
        expect(of("pin off karo")).toEqual({ tool: "stashr_do", args: { action: "tablet_pin", value: "pin off karo" } });
        expect(of("auto lock on").args.action).toBe("tablet_pin");
        expect(of("lock the tablet").args.action).toBe("tablet_pin");
        expect(of("play bhakti songs on my mac")).toBeNull();   // songs on the Mac stay with the music tools (they find the video first)
        expect(of("open mukta's chat on whatsapp on my laptop").args.action).toBe("mac_do");
        expect(of("send hi to mukta on whatsapp from my mac").args.action).toBe("mac_send");
        expect(of("new tab in chrome on the laptop").args.action).toBe("mac_do");
    });

    test("regressions: nothing else is taken by the new rules", () => {
        const ctx = { phones: [] };
        const of = (t, c = ctx) => jarvis.intentOf(t, c);
        const pin = of("what is the pin code of delhi");
        expect(pin && pin.args && pin.args.action).not.toBe("tablet_pin");
        expect(of("open youtube").args.action).toBe("open_app");
        expect(of("is my laptop charging").args.action).toBe("mac_status");
        expect(of("lock my mac").args.action).toBe("mac_lock");
    });
});

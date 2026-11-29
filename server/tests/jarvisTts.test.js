const { describe, test } = require("node:test");
const expect = require("./expect");
const tts = require("../utils/jarvisTts");

describe("jarvis voice (natural speech made on the server)", () => {
    test("the Edge service's time token: same within 5 minutes, new after", () => {
        const t = Date.UTC(2026, 10, 29, 10, 0, 0);
        expect(tts.edgeGec(t)).toMatch(/^[0-9A-F]{64}$/);
        expect(tts.edgeGec(t + 60 * 1000)).toBe(tts.edgeGec(t));
        expect(tts.edgeGec(t + 5 * 60 * 1000)).not.toBe(tts.edgeGec(t));
    });

    test("the SSML is escaped; audio is taken out of a binary frame", () => {
        const m = tts.edgeSsml("Papa & Mukta <home>", "en-IN-NeerjaNeural", "r1", new Date(0));
        expect(m).toContain("Path:ssml");
        expect(m).toContain("<voice name='en-IN-NeerjaNeural'>");
        expect(m).toContain("Papa &amp; Mukta &lt;home&gt;");
        const head = Buffer.from("X-RequestId:r1\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n");
        const frame = Buffer.concat([Buffer.from([0, head.length]), head, Buffer.from("MP3DATA")]);
        expect(tts.edgeAudioOf(frame).toString()).toBe("MP3DATA");
        const other = Buffer.concat([Buffer.from([0, 9]), Buffer.from("Path:x\r\n\r"), Buffer.from("z")]);
        expect(tts.edgeAudioOf(other)).toBeNull();
    });

    test("symbols are said as words", () => {
        expect(tts.speakable("Battery 54% 🔋, “₹499” **due**")).toBe("Battery 54 percent , rupees 499 due");
    });

    test("the chosen voice speaks; Microsoft down -> Kokoro; private -> never Microsoft; device -> the device; repeats are cached", async () => {
        tts.cache.clear();
        const said = [];
        const deps = { edge: async (t, v) => { said.push("edge " + v); return Buffer.from("mp3"); }, kokoro: async (t, v) => { said.push("kokoro " + v); return Buffer.from("wav"); }, own: async () => null };
        expect(await tts.speak("o", "Hello", { voice: "edge:hi-IN-SwaraNeural", deps })).toMatchObject({ type: "audio/mpeg", voice: "edge:hi-IN-SwaraNeural" });
        expect(await tts.speak("o", "Hello", { voice: "edge:hi-IN-SwaraNeural", deps })).toMatchObject({ voice: "edge:hi-IN-SwaraNeural" });
        expect(said).toEqual(["edge hi-IN-SwaraNeural"]);                       // the second one came from the cache
        const down = { ...deps, edge: async () => { throw new Error("blocked"); } };
        expect(await tts.speak("o", "Bye", { voice: "edge:en-IN-NeerjaNeural", deps: down })).toMatchObject({ type: "audio/wav", voice: tts.PRIVATE_FALLBACK });
        said.length = 0;
        expect(await tts.speak("o", "2 mails from the bank", { voice: "edge:en-IN-NeerjaNeural", private: true, deps })).toMatchObject({ voice: tts.PRIVATE_FALLBACK });
        expect(said).toEqual(["kokoro af_heart"]);
        expect(await tts.speak("o", "Hi", { voice: "device", deps })).toBeNull();
        expect(await tts.speak("o", "Hi there", { voice: "own", deps })).toMatchObject({ voice: tts.DEFAULT_VOICE });   // no own voice yet
        tts.cache.clear();
    });
});

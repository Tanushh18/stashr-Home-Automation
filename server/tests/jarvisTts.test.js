const { describe, test } = require("node:test");
const expect = require("./expect");
const tts = require("../utils/jarvisTts");

describe("jarvis voice (natural speech made on the server)", () => {
    test("symbols are said as words", () => {
        expect(tts.speakable("Battery 54% 🔋, “₹499” **due**")).toBe("Battery 54 percent, 499 rupees due");
        // spoken like a person: no #, _, links or ISO dates read out character by character
        expect(tts.speakable("## Bills\n- Electricity due on 2026-12-05 (₹1,240)")).toBe("Bills Electricity due on 5 December 2026 (1,240 rupees)");
        expect(tts.speakable("Turned whatsapp_off at 2026-11-29T06:07:34Z → done & saved")).toBe("Turned whatsapp off at 29 November 2026 at 6:07 to done and saved");
        expect(tts.speakable("See https://stashr.example/x | `code` #tag")).toBe("See a link code tag");
        expect(tts.speakable("It is 12:00 PM, 7/7 servers answered 200 OK in 340ms. x + y = 3 x 4; due 29/11/2026")).toBe("It is 12 PM, 7 of 7 servers answered 200 OK in 340 milliseconds. x plus y equals 3 times 4; due 29 November 2026");
        expect(tts.speakable("Money in was ₹7,320, money out ₹33,147. LinkedIn — off")).toBe("Money in was 7,320 rupees, money out 33,147 rupees. LinkedIn, off");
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
        expect(said).toEqual(["kokoro bm_george"]);
        expect(await tts.speak("o", "Hi", { voice: "device", deps })).toBeNull();
        expect(await tts.speak("o", "Hi there", { voice: "own", deps })).toMatchObject({ voice: tts.DEFAULT_VOICE });   // no own voice yet
        tts.cache.clear();
    });
});

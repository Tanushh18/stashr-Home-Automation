const { describe, test } = require("node:test");
const expect = require("./expect");
const { projectHealth, servedElsewhere } = require("../utils/projectHealth");

describe("a project that runs on another server", () => {
    test("servedElsewhere: only a switched-on address that is not on Render counts", () => {
        expect(servedElsewhere([{ url: "https://api.130-210-11-74.sslip.io", enabled: true }])).toBe(true);
        expect(servedElsewhere([{ url: "https://stashr.tanush.qd.je" }])).toBe(true);                         // switched on by default
        expect(servedElsewhere([{ url: "https://api.130-210-11-74.sslip.io", enabled: false }])).toBe(false);
        expect(servedElsewhere([{ url: "https://app.onrender.com", enabled: true }])).toBe(false);
        expect(servedElsewhere([{ url: "not a url", enabled: true }, null, {}])).toBe(false);
        expect(servedElsewhere(undefined)).toBe(false);
    });

    test("parked adds a note and counts nothing; without it the same signals are penalised", () => {
        const penalised = projectHealth({ suspended: true, driftStatus: "ahead", behindBy: 26, branch: "main" });
        expect(penalised.score).toBe(55);
        const parked = projectHealth({ parked: true, suspended: false, ciState: "passing" });
        expect(parked.score).toBe(100);
        expect(parked.level).toBe("green");
        expect(parked.reasons.map((r) => r.text).join("|")).toContain("Runs on another server");
    });
});

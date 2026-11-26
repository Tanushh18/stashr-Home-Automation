const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// A message written as "…\\n…" in the source reaches Telegram as a backslash and an n, not a new line.
test("no Telegram message is built with a literal backslash-n", () => {
    for (const f of ["telegramBot.js", "telegramRead.js", "telegramText.js", "telegramMenu.js", "reminders.js"]) {
        const src = fs.readFileSync(path.join(__dirname, "..", "utils", f), "utf8");
        const hits = src.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => l.includes("\\\\n") && !/RegExp|replace\(|match\(|test\(|\/.*\\\\n.*\//.test(l));
        assert.deepEqual(hits.map(([n]) => `${f}:${n}`), [], "literal backslash-n in " + f);
    }
});

import test from "node:test";
import assert from "node:assert/strict";
import { parseBlocks, speakable, tokenize } from "../src/Pages/Chat/markdownParse.js";

test("chat markdown: blocks are found, an unclosed fence is code while streaming", () => {
  const b = parseBlocks("## Hi\n\nYou said: **bold** and *it*.\n\n- a\n- b\n\n```js\nx()\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |");
  assert.deepEqual(b.map((x) => x.type), ["h", "p", "ul", "code", "table"]);
  assert.equal(parseBlocks("text\n```py\nprint(1)").at(-1).type, "code");
});

test("chat voice text: code and marks are left out; an open code block cuts the text", () => {
  assert.equal(speakable("**Hello** `x` [site](https://a.b)").trim(), "Hello x site");
  assert.equal(speakable("Run this:\n```js\nfoo()").trim(), "Run this:");
  assert.match(speakable("A\n```\ncode\n```\nB"), /code on the screen/);
});

test("chat inline marks: nested bold/italic/links never loop", () => {
  const t = tokenize("You said: **Capital of *India* kya hai?** see [docs](https://x.y) and `code`.");
  assert.deepEqual(t.map((x) => x.type), ["text", "strong", "text", "link", "text", "code", "text"]);
  assert.equal(t[1].children[1].type, "em");
});

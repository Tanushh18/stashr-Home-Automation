"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { readOllamaStream } = require("../utils/jarvisLLM");

test("readOllamaStream emits text as NDJSON chunks arrive and collects tool calls", async () => {
  const chunks = [
    Buffer.from(JSON.stringify({ message: { role: "assistant", content: "Hello " }, done: false }) + "\n"),
    Buffer.from(JSON.stringify({ message: { role: "assistant", content: "there." }, done: false }) + "\n"),
    Buffer.from(JSON.stringify({
      message: {
        role: "assistant",
        tool_calls: [{ function: { name: "weather", arguments: { city: "Delhi", day: "today" } } }],
      },
      done: true,
    }) + "\n"),
  ];
  let spoken = "";
  const result = await readOllamaStream(Readable.from(chunks), (piece) => { spoken += piece; });

  assert.equal(spoken, "Hello there.");
  assert.equal(result.content, "Hello there.");
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].name, "weather");
  assert.deepEqual(result.toolCalls[0].args, { city: "Delhi", day: "today" });
});

test("readOllamaStream handles JSON split across transport chunks", async () => {
  const line = JSON.stringify({ message: { role: "assistant", content: "Fast." }, done: true }) + "\n";
  const split = Math.floor(line.length / 2);
  const chunks = [Buffer.from(line.slice(0, split)), Buffer.from(line.slice(split))];
  const result = await readOllamaStream(Readable.from(chunks), () => {});
  assert.equal(result.content, "Fast.");
});

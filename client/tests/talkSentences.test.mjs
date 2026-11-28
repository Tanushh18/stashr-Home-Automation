import { test } from "node:test";
import assert from "node:assert/strict";
import { makeSplitter } from "../src/lib/talkSentences.js";

const run = (pieces) => { const out = []; const s = makeSplitter((x) => out.push(x)); pieces.forEach((p) => s.push(p)); s.flush(); return out; };

test("sentences are spoken as soon as they end, even when they arrive in pieces", () => {
  assert.deepEqual(run(["Papa ghar ", "par hain. Unki batt", "ery 77% hai! Aur kuch?"]), ["Papa ghar par hain.", "Unki battery 77% hai!", "Aur kuch?"]);
});

test("numbers and short forms do not end a sentence", () => {
  assert.deepEqual(run(["Papa is 4.2 km away. Rs. 500 is due today."]), ["Papa is 4.2 km away.", "Rs. 500 is due today."]);
});

test("a long run without a full stop is cut at a comma so speaking can start", () => {
  const long = "Today you have a meeting at ten with the design team, then lunch with Mukta at one, then the bank visit at four in Gurgaon, and in the evening the cricket match on TV, and finally dinner";
  const out = run([long]);
  assert.ok(out.length >= 2);
  assert.equal(out.join(" "), long);
});

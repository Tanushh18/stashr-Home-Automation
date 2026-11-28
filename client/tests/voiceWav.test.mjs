import { test } from "node:test";
import assert from "node:assert/strict";
import { trimSilence, encodeWav, peakOf, VOICE_RATE } from "../src/lib/voiceWav.js";

test("silence around the speech is cut, with a little air left", () => {
  const s = new Float32Array(VOICE_RATE * 2);               // 2 s, speech from 0.5 s to 1.0 s
  for (let i = VOICE_RATE * 0.5; i < VOICE_RATE; i++) s[i] = 0.5;
  const t = trimSilence(s);
  assert.equal(Math.round((t.length / VOICE_RATE) * 100) / 100, 0.8);   // 0.5 s + 0.15 s on each side
  assert.equal(trimSilence(new Float32Array(100)).length, 0);
  assert.equal(peakOf(t), 0.5);
});

test("the WAV header is what the server checks", () => {
  const v = new DataView(encodeWav(new Float32Array([0, 1, -1])));
  const str = (o) => String.fromCharCode(...[0, 1, 2, 3].map((i) => v.getUint8(o + i)));
  assert.equal(str(0), "RIFF"); assert.equal(str(8), "WAVE"); assert.equal(str(36), "data");
  assert.equal(v.getUint16(22, true), 1); assert.equal(v.getUint32(24, true), 22050); assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getInt16(46, true), 32767); assert.equal(v.getInt16(48, true), -32768);
});

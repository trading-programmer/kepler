// What a spoken file is and how long it plays (assistant/audioFile.js), by its bytes: the F8 companion's player needs both
// before it can play it — an MP3 from OpenAI or ElevenLabs, a WAV from the offline voice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { playMs, extOf } from "../../assistant/audioFile.js";
import { wavFromPcm } from "../../assistant/sttLocal.js";

// A frame header of MPEG-2 layer III, 128 kbps at 24 kHz (OpenAI's), and bytes behind it.
const mp3 = (bytes, before = Buffer.alloc(0)) => Buffer.concat([before, Buffer.from([0xff, 0xf3, 0xc4, 0xc4]), Buffer.alloc(bytes - 4)]);

test("the offline voice's WAV: its length from its header, and its own name", () => {
  // 2026-12-22: read as an MP3 it had no length, the player gave up after 2 s, and no answer or notice was heard
  const wav = wavFromPcm(new Float32Array(22_050 * 3), 22_050);
  assert.equal(playMs(wav), 3000);
  assert.equal(extOf(wav), ".wav");
  const chunk = Buffer.concat([wav.subarray(0, 36), Buffer.from("LIST"), Buffer.from([4, 0, 0, 0]), Buffer.from("INFO"), wav.subarray(36)]);
  assert.equal(playMs(chunk), 3000, "another chunk before the sound");
  const streamed = Buffer.from(wav);
  streamed.writeUInt32LE(0xffffffff, 40);
  assert.equal(playMs(streamed), 3000, "a length left open: what is there");
});

test("an MP3 as before: its first frame's bit rate, past an ID3 tag", () => {
  assert.equal(playMs(mp3(16_000)), 1000);
  assert.equal(extOf(mp3(16_000)), ".mp3");
  const tag = Buffer.concat([Buffer.from("ID3"), Buffer.from([4, 0, 0, 0, 0, 0, 20]), Buffer.alloc(20)]);
  assert.equal(playMs(mp3(16_000, tag)), 1000);
  assert.equal(playMs(Buffer.from("no sound at all")), 0);
});
